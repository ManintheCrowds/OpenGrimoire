"""Tests for per-task route allowlists and the deterministic transaction gate."""

from __future__ import annotations

import pytest

from noca_lite.routes import FULL_ROUTES
from noca_lite.safety_gate import (ALLOW, DENY, REQUIRE_APPROVAL, ControllerCall,
                                   GateError, GuardedDispatcher, SafetyGate)
from noca_lite.smoke import SMOKE_WORKFLOW, run_smoke, run_smoke_transaction, smoke_runner
from noca_lite.task_allowlist import SMOKE_TASK_ALLOWLIST, AllowlistError, TaskAllowlist
from noca_lite.workflow import TransactionRunner, ABORTED, COMPLETED, DENIED, Workflow, WorkflowError

TOKEN = "synthetic-test-token-0000"

STATUS = ControllerCall("terminal", "GET", "/status")
PAGE = ControllerCall("browser", "POST", "/state/get_page_content", {"session_id": "s1"})
SHOT = ControllerCall("computer", "GET", "/screenshot/")
HEALTH = ControllerCall("terminal", "GET", "/health")            # read-only, global "ask"
EXEC = ControllerCall("terminal", "POST", "/command/execute", {"command": "id"})  # mutating


@pytest.fixture
def client(controllers):
    from noca_lite.adapter import LiteControllerClient
    return LiteControllerClient({k: v.url for k, v in controllers.items()}, token=TOKEN)


def task_gate(allowlist):
    return SafetyGate(task_allowlist=allowlist, require_task_allowlist=True)


def nothing_received(controllers) -> bool:
    return all(c.received == [] for c in controllers.values())


# ------------------------------------------------------ task allowlist contract

def test_smoke_allowlist_declares_exactly_three_routes():
    assert {(r.service, r.method, r.path) for r in SMOKE_TASK_ALLOWLIST.routes} == {
        ("terminal", "GET", "/status"),
        ("browser", "POST", "/state/get_page_content"),
        ("computer", "GET", "/screenshot/"),
    }


def test_allowlist_accepts_names_pairs_and_triples():
    a = TaskAllowlist.declare("t", ["terminal.server_status"])
    b = TaskAllowlist.declare("t", [("terminal", "/status")])
    c = TaskAllowlist.declare("t", [("terminal", "get", "/status")])
    assert a.routes == b.routes == c.routes


@pytest.mark.parametrize("entry", [
    "terminal.no_such_route", ("terminal", "/nope"), ("terminal", "POST", "/status"),
    ("shell", "/status"), ("computer", "/screenshot"), 42, ("terminal",),
])
def test_allowlist_cannot_declare_unknown_routes(entry):
    with pytest.raises(AllowlistError):
        TaskAllowlist.declare("t", [entry])


def test_allowlist_pair_must_be_unambiguous():
    with pytest.raises(AllowlistError) as exc:
        TaskAllowlist.declare("t", [("terminal", "/command/working-directory")])
    assert exc.value.code == "ambiguous_task_allowlist_entry"
    ok = TaskAllowlist.declare("t", [("terminal", "GET", "/command/working-directory")])
    assert ok.route_names == {"terminal.working_directory_get"}


# ------------------------------------ hard deny outside the task allowlist

GLOBAL_ASK_OR_ALLOW = [r for r in FULL_ROUTES if not r.mutating and r.name not in
                       SMOKE_TASK_ALLOWLIST.route_names]


@pytest.mark.parametrize("route", GLOBAL_ASK_OR_ALLOW, ids=lambda r: r.name)
def test_route_outside_task_allowlist_is_hard_denied_before_approval(route, client, controllers):
    path = route.path.replace("{artifact_id}", "a1").replace("{session_id}", "s1") \
        .replace("{operation_id}", "op1")
    call = ControllerCall(route.service, route.method, path)

    # Without task gating the global policy would ask (or allow) this route.
    ungated = SafetyGate(task_allowlist=TaskAllowlist.declare(
        "everything-read-only", [r.name for r in FULL_ROUTES if not r.mutating]))
    assert ungated.evaluate(call).decision in (ALLOW, REQUIRE_APPROVAL)

    gate = task_gate(SMOKE_TASK_ALLOWLIST)
    verdict = gate.evaluate(call)
    assert verdict.decision == DENY and verdict.reason == "outside_task_allowlist"
    with pytest.raises(GateError):
        gate.approve(verdict, approved_by_operator=True)
    res = GuardedDispatcher(gate, client).dispatch(call)
    assert not res.dispatched and res.decision == DENY
    assert nothing_received(controllers)


def test_globally_allowed_smoke_route_denied_when_task_omits_it(client, controllers):
    allowlist = TaskAllowlist.declare("status-only", ["terminal.server_status"])
    gate = task_gate(allowlist)
    assert gate.evaluate(STATUS).decision == ALLOW
    v = gate.evaluate(SHOT)
    assert v.decision == DENY and v.reason == "outside_task_allowlist"
    assert not GuardedDispatcher(gate, client).dispatch(SHOT).dispatched
    assert nothing_received(controllers)


def test_approval_cannot_unlock_route_outside_task_allowlist(client, controllers):
    # An operator-approved verdict for a global "ask" route, replayed against a
    # task that does not declare it, is still denied.
    wide = task_gate(TaskAllowlist.declare("wide", ["terminal.health"]))
    ask = wide.evaluate(HEALTH)
    assert ask.decision == REQUIRE_APPROVAL
    approval = wide.approve(ask, approved_by_operator=True)
    narrow = GuardedDispatcher(task_gate(SMOKE_TASK_ALLOWLIST), client)
    res = narrow.dispatch(HEALTH, approval=approval)
    assert not res.dispatched and res.reason == "outside_task_allowlist"
    assert nothing_received(controllers)


# ------------------------------------- allowlist cannot widen global policy

def test_task_allowlist_cannot_elevate_globally_denied_mutating_route(client, controllers):
    gate = task_gate(TaskAllowlist.declare("wants-exec", ["terminal.server_status",
                                                          "terminal.command_execute"]))
    v = gate.evaluate(EXEC)
    assert v.decision == DENY and v.reason == "mutating_route_deferred"
    assert not GuardedDispatcher(gate, client).dispatch(EXEC).dispatched
    assert nothing_received(controllers)


def test_task_allowlist_cannot_elevate_unknown_route():
    gate = task_gate(SMOKE_TASK_ALLOWLIST)
    for call in (ControllerCall("terminal", "GET", "/does/not/exist"),
                 ControllerCall("shell", "GET", "/status")):
        assert gate.evaluate(call).decision == DENY


def test_global_ask_route_inside_task_allowlist_still_needs_approval(client, controllers):
    gate = task_gate(TaskAllowlist.declare("health", ["terminal.health"]))
    disp = GuardedDispatcher(gate, client)
    v = gate.evaluate(HEALTH)
    assert v.decision == REQUIRE_APPROVAL
    assert not disp.dispatch(HEALTH).dispatched
    assert nothing_received(controllers)
    approval = gate.approve(v, approved_by_operator=True)
    # This slice executes only routes the global policy allows outright, so an
    # approved "ask" route is still not sent. The approval stays unused.
    res = disp.dispatch(HEALTH, approval=approval)
    assert not res.dispatched and res.decision == DENY


def test_empty_and_missing_task_allowlists_fail_closed(client, controllers):
    empty = task_gate(TaskAllowlist.declare("empty", []))
    missing = SafetyGate(require_task_allowlist=True)
    for gate, reason in ((empty, "task_allowlist_empty"), (missing, "task_allowlist_missing")):
        for call in (STATUS, PAGE, SHOT):
            v = gate.evaluate(call)
            assert v.decision == DENY and v.reason == reason
            assert not GuardedDispatcher(gate, client).dispatch(call).dispatched
    assert nothing_received(controllers)


def test_non_allowlist_object_rejected():
    with pytest.raises(GateError):
        SafetyGate(task_allowlist=frozenset({"terminal.server_status"}))


@pytest.mark.parametrize("service,method,path", [
    ("terminal", "GET", "/status/"),
    ("terminal", "GET", "/operation/../status"),
    ("terminal", "GET", "/./status"),
    ("terminal", "GET", "//status"),
    ("terminal", "GET", "/status?x=1"),
    ("terminal", "GET", "/status#frag"),
    ("terminal", "GET", "/%73tatus"),
    ("terminal", "GET", "/stat%75s"),
    ("terminal", "GET", "/status\\"),
    ("terminal", "GET", "status"),
    ("terminal", "POST", "/status"),
    ("TERMINAL", "GET", "/status"),
    ("computer", "GET", "/screenshot"),
    ("computer", "GET", "/screenshot/../screenshot/"),
    ("computer", "GET", "/screenshot/%2e%2e/screenshot/"),
    ("browser", "GET", "/state/get_page_content"),
    ("browser", "POST", "/state/get_page_content/.."),
    ("browser", "POST", "/state//get_page_content"),
])
def test_normalization_and_method_tricks_cannot_bypass_task_allowlist(
        service, method, path, client, controllers):
    gate = task_gate(SMOKE_TASK_ALLOWLIST)
    res = GuardedDispatcher(gate, client).dispatch(ControllerCall(service, method, path))
    assert not res.dispatched and res.decision == DENY
    assert nothing_received(controllers)


def test_lowercase_method_is_normalized_consistently():
    gate = task_gate(SMOKE_TASK_ALLOWLIST)
    assert gate.evaluate(ControllerCall("terminal", "get", "/status")).decision == ALLOW


def test_query_params_still_denied_inside_task_allowlist():
    gate = task_gate(SMOKE_TASK_ALLOWLIST)
    v = gate.evaluate(ControllerCall("terminal", "GET", "/status", params={"x": "1"}))
    assert v.decision == DENY and v.reason == "query_params_not_allowed_in_slice"


def test_route_swap_before_send_cannot_escape_task_allowlist(client, controllers):
    disp = GuardedDispatcher(task_gate(SMOKE_TASK_ALLOWLIST), client)
    res = disp.dispatch(STATUS, before_send=lambda c: HEALTH)
    assert not res.dispatched
    assert nothing_received(controllers)


def test_default_gate_keeps_original_slice_behaviour():
    gate = SafetyGate()
    assert gate.evaluate(STATUS).decision == ALLOW
    v = gate.evaluate(HEALTH)
    assert v.decision == DENY and v.reason == "route_not_in_read_only_slice"


# ------------------------------------------- transaction state machine

def smoke_tx(client):
    gate = task_gate(SMOKE_TASK_ALLOWLIST)
    return smoke_runner(GuardedDispatcher(gate, client))


def test_smoke_transaction_completes(client, controllers):
    runner = run_smoke_transaction(client, browser_body={"session_id": "s1"})
    assert runner.state == COMPLETED
    assert runner.executed_routes == ["terminal.server_status", "browser.page_content",
                                      "computer.screenshot"]
    assert [len(c.received) for c in controllers.values()] == [1, 1, 1]
    events = [e["event"] for e in runner.log]
    assert events[0] == "transaction_started" and "transition" in events
    assert [e["seq"] for e in runner.log] == list(range(1, len(runner.log) + 1))


def test_transaction_log_has_no_bodies_or_params(client):
    runner = run_smoke_transaction(client, browser_body={"session_id": "secret-session"})
    text = repr(runner.log)
    assert "secret-session" not in text and TOKEN not in text


def test_run_smoke_through_task_gated_dispatcher(client, controllers):
    disp = GuardedDispatcher(task_gate(SMOKE_TASK_ALLOWLIST), client)
    results = run_smoke(disp, browser_body={"session_id": "s1"})
    assert len(results) == 3 and all(r.dispatched for r in results)
    assert all(r.response["trust"] == "untrusted" for r in results)


def test_out_of_order_smoke_calls_are_denied(client, controllers):
    runner = smoke_tx(client)
    out = runner.step(SHOT)  # allowed by the task allowlist, but only in PAGE_READ
    assert not out.accepted and out.reason == "route_not_allowed_in_state"
    assert runner.state == DENIED
    assert runner.step(STATUS).reason == "transaction_terminal"
    assert nothing_received(controllers)


def test_individually_authorized_calls_in_unauthorized_order_blocked(client, controllers):
    gate = task_gate(SMOKE_TASK_ALLOWLIST)
    # Each call on its own is allowed by the task gate.
    for call in (STATUS, PAGE, SHOT):
        assert gate.evaluate(call).decision == ALLOW
    runner = smoke_runner(GuardedDispatcher(gate, client))
    outcomes = runner.run([STATUS, SHOT, PAGE])
    assert [o.accepted for o in outcomes] == [True, False]
    assert outcomes[1].reason == "route_not_allowed_in_state"
    assert runner.state == DENIED
    assert controllers["computer"].received == []
    assert len(controllers["terminal"].received) == 1


def test_fourth_route_denied_in_smoke_transaction(client, controllers):
    runner = smoke_tx(client)
    out = runner.step(HEALTH)
    assert not out.accepted and out.reason == "outside_task_allowlist"
    assert runner.state == DENIED
    assert nothing_received(controllers)


def test_repeat_of_completed_step_is_denied(client, controllers):
    runner = smoke_tx(client)
    assert runner.step(STATUS).accepted
    out = runner.step(STATUS)
    assert not out.accepted and out.reason == "route_not_allowed_in_state"
    assert runner.state == DENIED
    assert len(controllers["terminal"].received) == 1


def test_terminal_state_rejects_further_execution(client, controllers):
    runner = smoke_tx(client)
    runner.run([STATUS, PAGE, SHOT])
    assert runner.state == COMPLETED
    before = sum(len(c.received) for c in controllers.values())
    out = runner.step(STATUS)
    assert not out.accepted and out.reason == "transaction_terminal"
    assert runner.state == COMPLETED
    assert sum(len(c.received) for c in controllers.values()) == before


def test_step_budget_halts_looping_transaction(client, controllers):
    wf = Workflow.define(
        name="loop", allowlist=SMOKE_TASK_ALLOWLIST, initial_state="LOOP",
        state_routes={"LOOP": {"terminal.server_status"}},
        transitions=(("LOOP", "terminal.server_status", "LOOP"),),
        completion_states=(), max_steps=2)
    runner = TransactionRunner(wf, GuardedDispatcher(task_gate(SMOKE_TASK_ALLOWLIST), client))
    assert runner.step(STATUS).accepted
    second = runner.step(STATUS)
    assert second.accepted and runner.state == ABORTED
    third = runner.step(STATUS)
    assert not third.accepted and third.reason == "transaction_terminal"
    assert len(controllers["terminal"].received) == 2


def test_retry_budget_halts_after_failures(controllers):
    from noca_lite.adapter import LiteControllerClient
    # Wrong token: the controller answers 403, which is still a dispatch, so
    # use an unreachable loopback port to make the transport fail instead.
    client = LiteControllerClient({"terminal": "http://127.0.0.1:9"}, token=TOKEN)
    wf = Workflow.define(
        name="retry", allowlist=SMOKE_TASK_ALLOWLIST, initial_state="START",
        state_routes={"START": {"terminal.server_status"}, "DONE": set()},
        transitions=(("START", "terminal.server_status", "DONE"),),
        completion_states=("DONE",), max_steps=5, max_failures_per_state=2)
    runner = TransactionRunner(wf, GuardedDispatcher(task_gate(SMOKE_TASK_ALLOWLIST), client))
    first = runner.step(STATUS)
    assert not first.accepted and runner.state == "START"
    second = runner.step(STATUS)
    assert not second.accepted and second.reason == "failure_budget_exhausted"
    assert runner.state == ABORTED


def test_illegal_transition_rejected(client, controllers):
    # The route is allowed in the state, but no transition is defined for it.
    wf = Workflow.define(
        name="no-transition", allowlist=SMOKE_TASK_ALLOWLIST, initial_state="START",
        state_routes={"START": {"terminal.server_status", "computer.screenshot"}, "DONE": set()},
        transitions=(("START", "terminal.server_status", "DONE"),),
        completion_states=("DONE",), max_steps=3)
    runner = TransactionRunner(wf, GuardedDispatcher(task_gate(SMOKE_TASK_ALLOWLIST), client))
    out = runner.step(SHOT)
    assert not out.accepted and out.reason == "illegal_transition"
    assert runner.state == DENIED
    assert nothing_received(controllers)


def test_forbidden_sequence_invariant_blocks_transaction(client, controllers):
    allowlist = TaskAllowlist.declare("lab", ["terminal.server_status", "browser.page_content",
                                              "computer.screenshot"])
    wf = Workflow.define(
        name="invariant", allowlist=allowlist, initial_state="OPEN",
        state_routes={"OPEN": set(allowlist.route_names)},
        transitions=tuple(("OPEN", r, "OPEN") for r in sorted(allowlist.route_names)),
        completion_states=(), max_steps=6,
        forbidden_sequences=(("terminal.server_status", "computer.screenshot"),))
    runner = TransactionRunner(wf, GuardedDispatcher(task_gate(allowlist), client))
    assert runner.step(STATUS).accepted
    out = runner.step(SHOT)  # each call is allowed in OPEN, the sequence is not
    assert not out.accepted and out.reason == "forbidden_sequence"
    assert runner.state == DENIED
    assert controllers["computer"].received == []


def test_finish_before_completion_aborts(client):
    runner = smoke_tx(client)
    runner.step(STATUS)
    assert runner.finish() == ABORTED
    assert runner.step(PAGE).reason == "transaction_terminal"


def test_runner_requires_gate_with_same_task_allowlist(client):
    with pytest.raises(WorkflowError):
        smoke_runner(GuardedDispatcher(SafetyGate(), client))
    other = TaskAllowlist.declare("other", ["terminal.server_status"])
    with pytest.raises(WorkflowError):
        smoke_runner(GuardedDispatcher(task_gate(other), client))


def test_workflow_definition_is_validated():
    base = dict(name="w", allowlist=SMOKE_TASK_ALLOWLIST, initial_state="START",
                state_routes={"START": {"terminal.server_status"}},
                transitions=(("START", "terminal.server_status", COMPLETED),),
                completion_states=(), max_steps=1)
    Workflow.define(**base)
    with pytest.raises(WorkflowError):
        Workflow.define(**{**base, "state_routes": {"START": {"terminal.health"}}})
    with pytest.raises(WorkflowError):
        Workflow.define(**{**base, "transitions": (("START", "terminal.server_status", COMPLETED),
                                                   ("START", "terminal.server_status", DENIED))})
    with pytest.raises(WorkflowError):
        Workflow.define(**{**base, "max_steps": 0})
    with pytest.raises(WorkflowError):
        Workflow.define(**{**base, "initial_state": "NOWHERE"})
    assert SMOKE_WORKFLOW.max_steps == 3


def test_argument_mutation_inside_transaction_denies_and_halts(client, controllers):
    runner = smoke_tx(client)
    out = runner.step(STATUS, before_send=lambda c: SHOT)
    assert not out.accepted and out.reason == "argument_mutation_detected"
    assert runner.state == DENIED
    assert nothing_received(controllers)
