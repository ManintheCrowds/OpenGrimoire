"""Deterministic transaction state machine for NOCA Lite workflows (upgrade #1).

Gating single tool calls is not enough: each call in a run can be permitted on
its own while the combined transaction is not. `TransactionRunner` puts
deterministic Python code in charge of the loop. A model or worker can only
propose one bounded step at a time; the runner decides, in code, whether that
step may run in the current state, whether the transaction may move to the
next state, and when it must stop.

A `Workflow` declares, in code:

- explicit states, one initial state and terminal states
  (`COMPLETED`, `DENIED`, `ABORTED`),
- the routes allowed in each state (always a subset of the task allowlist),
- the allowed transitions (`from_state --route--> to_state`),
- stop conditions: a maximum number of steps, a maximum number of failures per
  state, and forbidden route sequences (transaction invariants).

Every proposal, gate verdict, outcome and transition is appended to a
transaction log that records route names, states and reasons only: no request
bodies, parameters, responses, tokens or credentials.

Any policy violation (terminal state, out-of-state route, illegal transition,
forbidden sequence, exhausted budget) hard-denies the step, sends nothing, and
moves the transaction to a terminal state. Nothing runs after that.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Mapping

from .safety_gate import (ALLOW, DENY, Approval, ControllerCall, DispatchResult,
                          GuardedDispatcher)
from .task_allowlist import TaskAllowlist

COMPLETED, DENIED, ABORTED = "COMPLETED", "DENIED", "ABORTED"
TERMINAL_STATES = frozenset({COMPLETED, DENIED, ABORTED})


class WorkflowError(Exception):
    def __init__(self, code: str, detail: str = ""):
        super().__init__(f"{code}: {detail}" if detail else code)
        self.code = code
        self.detail = detail


@dataclass(frozen=True)
class Transition:
    source: str
    route: str
    target: str


@dataclass(frozen=True)
class Workflow:
    name: str
    allowlist: TaskAllowlist
    initial_state: str
    states: frozenset[str]
    state_routes: Mapping[str, frozenset[str]]
    transitions: tuple[Transition, ...]
    completion_states: frozenset[str]
    max_steps: int
    max_failures_per_state: int = 1
    forbidden_sequences: tuple[tuple[str, ...], ...] = ()

    @classmethod
    def define(cls, *, name: str, allowlist: TaskAllowlist, initial_state: str,
               state_routes: Mapping[str, Iterable[str]],
               transitions: Iterable[tuple[str, str, str]],
               completion_states: Iterable[str], max_steps: int,
               max_failures_per_state: int = 1,
               forbidden_sequences: Iterable[Iterable[str]] = ()) -> "Workflow":
        if not isinstance(allowlist, TaskAllowlist):
            raise WorkflowError("invalid_task_allowlist")
        routes = {s: frozenset(r) for s, r in state_routes.items()}
        states = frozenset(routes) | TERMINAL_STATES
        if initial_state not in routes or initial_state in TERMINAL_STATES:
            raise WorkflowError("invalid_initial_state", initial_state)
        # Completion states are normal states that finish() may close as
        # COMPLETED. A workflow may instead transition straight into COMPLETED,
        # in which case completion_states can be empty.
        done = frozenset(completion_states)
        if not done <= frozenset(routes):
            raise WorkflowError("invalid_completion_states")
        declared = allowlist.route_names
        for state, allowed in routes.items():
            if state in TERMINAL_STATES:
                raise WorkflowError("terminal_state_declared_as_normal", state)
            extra = allowed - declared
            if extra:
                raise WorkflowError("state_route_outside_task_allowlist", ",".join(sorted(extra)))
        trans = tuple(Transition(*t) for t in transitions)
        seen: set[tuple[str, str]] = set()
        for t in trans:
            if t.source not in routes or t.target not in states:
                raise WorkflowError("invalid_transition_state", f"{t.source}->{t.target}")
            if t.route not in routes[t.source]:
                raise WorkflowError("transition_route_not_allowed_in_state", f"{t.source} {t.route}")
            if (t.source, t.route) in seen:
                raise WorkflowError("nondeterministic_transition", f"{t.source} {t.route}")
            seen.add((t.source, t.route))
        if not isinstance(max_steps, int) or max_steps < 1:
            raise WorkflowError("invalid_max_steps")
        if not isinstance(max_failures_per_state, int) or max_failures_per_state < 1:
            raise WorkflowError("invalid_max_failures_per_state")
        forbidden = tuple(tuple(seq) for seq in forbidden_sequences)
        for seq in forbidden:
            if not seq or any(r not in declared for r in seq):
                raise WorkflowError("invalid_forbidden_sequence")
        return cls(name, allowlist, initial_state, states, routes, trans, done, max_steps,
                   max_failures_per_state, forbidden)

    def next_state(self, state: str, route: str) -> str | None:
        for t in self.transitions:
            if t.source == state and t.route == route:
                return t.target
        return None


@dataclass(frozen=True)
class StepOutcome:
    accepted: bool
    decision: str
    reason: str
    state_before: str
    state_after: str
    route: str | None
    result: DispatchResult | None = None

    @property
    def dispatched(self) -> bool:
        return bool(self.result and self.result.dispatched)


@dataclass
class TransactionRunner:
    """Owns the loop for one transaction of one workflow."""

    workflow: Workflow
    dispatcher: GuardedDispatcher
    state: str = field(init=False)
    steps: int = field(init=False, default=0)
    log: list[dict[str, Any]] = field(init=False, default_factory=list)
    executed_routes: list[str] = field(init=False, default_factory=list)
    _failures: dict[str, int] = field(init=False, default_factory=dict)
    _seq: int = field(init=False, default=0)

    def __post_init__(self) -> None:
        gate_allowlist = self.dispatcher.gate.task_allowlist
        if gate_allowlist is None or gate_allowlist != self.workflow.allowlist:
            raise WorkflowError("gate_task_allowlist_mismatch",
                                "the dispatcher gate must enforce this workflow's task allowlist")
        self.state = self.workflow.initial_state
        self._record("transaction_started", state=self.state, workflow=self.workflow.name,
                     task=self.workflow.allowlist.task_id)

    @property
    def terminal(self) -> bool:
        return self.state in TERMINAL_STATES

    def _record(self, event: str, **kw: Any) -> None:
        self._seq += 1
        self.log.append({"seq": self._seq, "event": event, **kw})

    def _move(self, target: str, reason: str) -> None:
        before = self.state
        self.state = target
        self._record("transition", state_before=before, state_after=target, reason=reason)

    def _halt(self, target: str, reason: str, before: str, route: str | None,
              result: DispatchResult | None = None) -> StepOutcome:
        self._move(target, reason)
        self._record("step_denied", state=before, route=route, decision=DENY, reason=reason)
        return StepOutcome(False, DENY, reason, before, self.state, route, result)

    def _count_failure(self, before: str, reason: str, route: str | None,
                       result: DispatchResult | None) -> StepOutcome:
        count = self._failures.get(before, 0) + 1
        self._failures[before] = count
        if count >= self.workflow.max_failures_per_state:
            return self._halt(ABORTED, "failure_budget_exhausted", before, route, result)
        self._record("step_failed", state=before, route=route, reason=reason, failures=count)
        return StepOutcome(False, DENY, reason, before, self.state, route, result)

    def _violates_invariant(self, route: str) -> bool:
        history = tuple(self.executed_routes) + (route,)
        for seq in self.workflow.forbidden_sequences:
            n = len(seq)
            if any(history[i:i + n] == seq for i in range(len(history) - n + 1)):
                return True
        return False

    def step(self, call: ControllerCall, *, approval: Approval | None = None,
             before_send: Callable[[ControllerCall], ControllerCall] | None = None) -> StepOutcome:
        """Propose one bounded step. Deterministic code decides and transitions."""
        wf = self.workflow
        before = self.state
        if self.terminal:
            self._record("step_denied", state=before, route=None, decision=DENY,
                         reason="transaction_terminal")
            return StepOutcome(False, DENY, "transaction_terminal", before, before, None)
        if self.steps >= wf.max_steps:
            return self._halt(ABORTED, "step_budget_exhausted", before, None)

        # Per-state routes, checked before the gate. The route is identified
        # with the task allowlist's own matcher, so only declared routes can
        # ever be in a state.
        declared = wf.allowlist.match(call.service, call.method, call.path)
        route = declared.name if declared is not None else None
        self._record("step_proposed", state=before, route=route, step=self.steps + 1)
        if route is None:
            return self._halt(DENIED, "outside_task_allowlist", before, route)
        if route not in wf.state_routes.get(before, frozenset()):
            return self._halt(DENIED, "route_not_allowed_in_state", before, route)
        if self._violates_invariant(route):
            return self._halt(DENIED, "forbidden_sequence", before, route)
        target = wf.next_state(before, route)
        if target is None:
            return self._halt(DENIED, "illegal_transition", before, route)

        self.steps += 1
        try:
            result = self.dispatcher.dispatch(call, approval=approval, before_send=before_send)
        except Exception as exc:  # transport failure: count it, never leak details
            return self._count_failure(before, "dispatch_error:" + type(exc).__name__, route, None)
        self._record("gate_decision", state=before, route=route, decision=result.decision,
                     reason=result.reason, dispatched=result.dispatched, digest=result.call_digest)
        if not result.dispatched:
            if result.decision == DENY and result.reason in _POLICY_DENIALS:
                return self._halt(DENIED, result.reason, before, route, result)
            return self._count_failure(before, result.reason, route, result)

        self.executed_routes.append(route)
        self._move(target, "step_executed")
        if self.state in wf.completion_states:
            self._move(COMPLETED, "workflow_complete")
        elif self.state not in TERMINAL_STATES and self.steps >= wf.max_steps:
            self._move(ABORTED, "step_budget_exhausted")
        return StepOutcome(True, ALLOW, "executed", before, self.state, route, result)

    def finish(self) -> str:
        """End the transaction. Only a completion state may finish as COMPLETED."""
        if self.terminal:
            return self.state
        if self.state in self.workflow.completion_states:
            self._move(COMPLETED, "workflow_complete")
        else:
            self._move(ABORTED, "finished_before_completion")
        return self.state

    def run(self, calls: Iterable[ControllerCall]) -> list[StepOutcome]:
        """Drive a fixed sequence of proposed steps; stop at the first halt."""
        outcomes: list[StepOutcome] = []
        for call in calls:
            outcome = self.step(call)
            outcomes.append(outcome)
            if self.terminal and self.state != COMPLETED:
                break
        return outcomes


# Gate denials that are policy decisions rather than retryable failures.
_POLICY_DENIALS = frozenset({
    "outside_task_allowlist", "task_allowlist_missing", "task_allowlist_empty",
    "mutating_route_deferred", "route_not_in_read_only_slice", "unknown_route",
    "unknown_service", "invalid_path", "query_params_not_allowed_in_slice",
    "not_canonical_json", "argument_mutation_detected",
})
