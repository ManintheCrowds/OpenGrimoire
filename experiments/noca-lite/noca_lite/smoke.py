"""Read-only smoke slice: terminal /status, browser page content, computer screenshot.

The slice declares its own three-route task allowlist and runs as a
deterministic transaction: START -> STATUS_READ -> PAGE_READ -> COMPLETED, one
route per state, at most three steps.
"""

from __future__ import annotations

from typing import Any

from .safety_gate import ControllerCall, DispatchResult, GuardedDispatcher, SafetyGate
from .task_allowlist import SMOKE_TASK_ALLOWLIST
from .workflow import TransactionRunner, Workflow

SMOKE_CALLS = (
    ControllerCall("terminal", "GET", "/status"),
    ControllerCall("browser", "POST", "/state/get_page_content"),
    ControllerCall("computer", "GET", "/screenshot/"),
)

SMOKE_WORKFLOW = Workflow.define(
    name="noca-lite-readonly-smoke",
    allowlist=SMOKE_TASK_ALLOWLIST,
    initial_state="START",
    state_routes={
        "START": {"terminal.server_status"},
        "STATUS_READ": {"browser.page_content"},
        "PAGE_READ": {"computer.screenshot"},
    },
    transitions=(
        ("START", "terminal.server_status", "STATUS_READ"),
        ("STATUS_READ", "browser.page_content", "PAGE_READ"),
        ("PAGE_READ", "computer.screenshot", "COMPLETED"),
    ),
    completion_states=(),
    max_steps=3,
    max_failures_per_state=1,
)


def smoke_calls(browser_body: dict[str, Any] | None = None) -> tuple[ControllerCall, ...]:
    calls = []
    for call in SMOKE_CALLS:
        if call.service == "browser" and browser_body is not None:
            call = ControllerCall(call.service, call.method, call.path, dict(browser_body))
        calls.append(call)
    return tuple(calls)


def smoke_runner(dispatcher: GuardedDispatcher) -> TransactionRunner:
    """Runner for the smoke transaction. The gate must enforce the smoke allowlist."""
    return TransactionRunner(SMOKE_WORKFLOW, dispatcher)


def run_smoke_transaction(transport: Any,
                          browser_body: dict[str, Any] | None = None) -> TransactionRunner:
    """Run the smoke slice through the task allowlist and the transaction gate."""
    gate = SafetyGate(task_allowlist=SMOKE_TASK_ALLOWLIST, require_task_allowlist=True)
    runner = smoke_runner(GuardedDispatcher(gate, transport))
    runner.run(smoke_calls(browser_body))
    return runner


def run_smoke(dispatcher: GuardedDispatcher,
              browser_body: dict[str, Any] | None = None) -> list[DispatchResult]:
    """Run the three smoke calls and return one dispatch result per call.

    When the dispatcher's gate enforces the smoke task allowlist, the calls run
    as the deterministic smoke transaction. A gate without a task allowlist
    keeps the original per-call slice behaviour.
    """
    calls = smoke_calls(browser_body)
    if dispatcher.gate.task_allowlist is None and not dispatcher.gate.require_task_allowlist:
        return [dispatcher.dispatch(call) for call in calls]
    runner = smoke_runner(dispatcher)
    outcomes = runner.run(calls)
    results = [o.result for o in outcomes if o.result is not None]
    for outcome in outcomes:
        if outcome.result is None:
            results.append(DispatchResult(False, outcome.decision, outcome.reason, ""))
    return results
