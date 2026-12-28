"""Offline tests for the read-only NOCA Lite smoke slice."""

from __future__ import annotations

import os
import socket
import urllib.error
import urllib.request

import pytest

from conftest import MockController
from noca_lite import NOCA_COMMIT, NOCA_VERSION
from noca_lite import hardening as h
from noca_lite.adapter import AdapterError, LiteControllerClient, validate_base_url
from noca_lite.routes import FULL_ROUTES, SMOKE_ROUTES, RouteError, match_smoke_route
from noca_lite.safety_gate import (ALLOW, DENY, REQUIRE_APPROVAL, Approval, ControllerCall,
                                   GateError, GuardedDispatcher, SafetyGate, Verdict, sha256_digest)
from noca_lite.smoke import run_smoke

TOKEN = "synthetic-test-token-0000"

POLICY = """version: 1

network_policies:
  noca_router:
    name: noca-router
    endpoints:
      - host: ROUTER_HOST
        port: ROUTER_PORT
  allow_tiktoken_downloads:
    name: tiktoken-downloads
    endpoints:
      - host: tiktoken.example.invalid
        port: 443
  allow_telemetry_uploads:
    name: telemetry-uploads
    endpoints:
      - host: telemetry.example.invalid
        port: 80
    binaries:
      - path: /usr/bin/curl
filesystem_policy:
  read_only:
    - /
"""

NATIVE = dict(system="Linux", release="6.8.0-generic", proc_version="Linux version 6.8.0-generic")


@pytest.fixture
def token_file(tmp_path):
    p = tmp_path / "controller-token"
    p.write_text(TOKEN + "\n", encoding="utf-8")
    p.chmod(0o600)
    return p


@pytest.fixture
def dispatcher(controllers):
    client = LiteControllerClient({k: v.url for k, v in controllers.items()}, token=TOKEN)
    return GuardedDispatcher(SafetyGate(), client)


# ------------------------------------------------------------------ pins

def test_pinned_to_noca_v002():
    assert NOCA_VERSION == "v0.0.2"
    assert NOCA_COMMIT.startswith("0807956d")
    assert len(FULL_ROUTES) == 69


# ------------------------------------------- loopback + hardening overlay

@pytest.mark.parametrize("url", [
    "http://0.0.0.0:8000", "https://0.0.0.0:8001", "http://[::]:8002",
    "https://controller.example.invalid:8000", "http://localhost:8000",
    "http://user:pw@127.0.0.1:8000", "ftp://127.0.0.1:8000", "http://127.0.0.1:8000/prefix",
])
def test_adapter_refuses_non_loopback_targets(url):
    with pytest.raises(AdapterError):
        validate_base_url(url)
    with pytest.raises(AdapterError):
        LiteControllerClient({"terminal": url}, token=TOKEN)


@pytest.mark.parametrize("url", ["http://127.0.0.1:8000", "https://127.0.0.1:8001", "http://[::1]:8002"])
def test_adapter_accepts_loopback_ip_literals(url):
    validate_base_url(url)


def test_adapter_requires_bearer_token():
    with pytest.raises(AdapterError) as exc:
        LiteControllerClient({"terminal": "http://127.0.0.1:8002"})
    assert exc.value.code == "missing_bearer_token"


def test_bearer_auth_against_mock(controllers):
    urls = {k: v.url for k, v in controllers.items()}
    assert LiteControllerClient(urls, token=TOKEN).request("terminal", "GET", "/status").status_code == 200
    assert LiteControllerClient(urls, token="wrong-token").request("terminal", "GET", "/status").status_code == 403
    with MockController("terminal", None) as unconfigured:
        client = LiteControllerClient({"terminal": unconfigured.url}, token=TOKEN)
        assert client.request("terminal", "GET", "/status").status_code == 503


def test_redirects_are_not_followed():
    with MockController("terminal", TOKEN, redirect=True) as m:
        resp = LiteControllerClient({"terminal": m.url}, token=TOKEN).request("terminal", "GET", "/status")
        assert resp.status_code == 302
        assert "set-cookie" not in resp.headers


def test_public_docs_default_is_open_and_overlay_closes_it():
    assert not h.check_public_docs({})
    assert not h.check_public_docs({"NOCA_SERVICE_AUTH_PUBLIC_DOCS": "true"})
    for v in ("false", "0", "no", "off", " FALSE "):
        assert h.check_public_docs({"NOCA_SERVICE_AUTH_PUBLIC_DOCS": v})
    assert h.OVERLAY_ENV["NOCA_SERVICE_AUTH_PUBLIC_DOCS"] == "false"
    with MockController("browser", TOKEN, public_docs=None) as m:
        assert urllib.request.urlopen(m.url + "/openapi.json").status == 200
    with MockController("browser", TOKEN, public_docs="false") as m:
        with pytest.raises(urllib.error.HTTPError) as exc:
            urllib.request.urlopen(m.url + "/openapi.json")
        assert exc.value.code == 401


def test_token_file_required(token_file, tmp_path):
    assert h.check_token_file({"NOCA_SERVICE_AUTH_TOKEN_FILE": str(token_file)}) == []
    assert h.check_token_file({})
    assert h.check_token_file({"NOCA_SERVICE_AUTH_TOKEN_FILE": str(tmp_path / "missing")})
    token_file.chmod(0o644)
    assert any("0600" in p for p in h.check_token_file({"NOCA_SERVICE_AUTH_TOKEN_FILE": str(token_file)}))
    token_file.chmod(0o600)
    token_file.write_text("", encoding="utf-8")
    assert any("empty" in p for p in h.check_token_file({"NOCA_SERVICE_AUTH_TOKEN_FILE": str(token_file)}))


def test_launch_flags_rejected():
    assert h.check_launch_args(["noca", "sandbox", "create", "--lite", "--name", "x"]) == []
    assert h.check_launch_args(h.managed_lite_create_argv("lite-smoke")) == []
    assert h.check_launch_args(["noca", "sandbox", "create", "--codex"])
    assert h.check_launch_args(["noca", "task", "start", "--approve-tools"])
    assert h.check_launch_args(["noca", "task", "start", "--approve-tools=true"])
    assert h.check_launch_args(["noca", "sandbox", "create", "--lite", "--skip-image-verification"])
    assert h.check_launch_args(["noca", "sandbox", "create", "--name", "native"])


def test_policy_telemetry_strip(tmp_path):
    assert h.policy_has_telemetry(POLICY)
    stripped = h.strip_telemetry(POLICY)
    assert not h.policy_has_telemetry(stripped)
    assert "allow_tiktoken_downloads" in stripped and "noca_router" in stripped
    assert "filesystem_policy" in stripped and "telemetry.example.invalid" not in stripped
    src, dst = tmp_path / "policy.yaml", tmp_path / "policy.hardened.yaml"
    src.write_text(POLICY, encoding="utf-8")
    h.write_hardened_policy(src, dst)
    assert src.read_text(encoding="utf-8") == POLICY  # source untouched
    assert not h.policy_has_telemetry(dst.read_text(encoding="utf-8"))


def test_full_hardening_report(token_file):
    env = {**h.OVERLAY_ENV, "NOCA_SERVICE_AUTH_TOKEN_FILE": str(token_file)}
    argv = h.managed_lite_create_argv("lite-smoke")
    ok = h.check_hardening(env=env, argv=argv, policy_text=h.strip_telemetry(POLICY),
                           loopback_forward_for_browser_and_terminal=True,
                           host=h.check_host(**NATIVE))
    assert ok.ok, ok.problems
    bad = h.check_hardening(env={}, argv=["noca", "sandbox", "create", "--codex"], policy_text=POLICY,
                            host=h.check_host(system="Linux", release="6.6.87.2-microsoft-standard-WSL2",
                                              proc_version=""))
    joined = " | ".join(bad.problems)
    for needle in ("PUBLIC_DOCS", "TOKEN_FILE", "--codex", "allow_telemetry_uploads",
                   "computer controller", "loopback-only port forward", "WSL"):
        assert needle in joined, joined


def test_native_linux_required():
    assert h.check_host(**NATIVE).ok
    assert not h.check_host(system="Darwin", release="25.0.0", proc_version="").ok
    assert not h.check_host(system="Windows", release="11", proc_version="").ok
    wsl = h.check_host(system="Linux", release="6.18.58.1-microsoft-standard-WSL2", proc_version="")
    assert not wsl.ok and any("#110" in p for p in wsl.problems)


def test_managed_lite_argv_limited_to_smoke_routes():
    assert h.managed_lite_send_argv("lite-smoke", "terminal", "GET", "/status") == [
        "noca", "task", "send", "lite-smoke", "--service", "terminal", "--method", "GET", "--path", "/status"]
    assert h.managed_lite_session_argv("lite-smoke") == ["noca", "task", "session", "start", "lite-smoke"]
    with pytest.raises(RouteError):
        h.managed_lite_send_argv("lite-smoke", "terminal", "POST", "/command/execute", '{"command":"id"}')
    with pytest.raises(ValueError):
        h.managed_lite_create_argv("bad name; rm")


# ---------------------------------------------- read-only route allowlist

def test_smoke_slice_is_exactly_three_read_only_routes():
    assert {(r.service, r.method, r.path) for r in SMOKE_ROUTES} == {
        ("terminal", "GET", "/status"),
        ("browser", "POST", "/state/get_page_content"),
        ("computer", "GET", "/screenshot/"),
    }


@pytest.mark.parametrize("route", [r for r in FULL_ROUTES if r.name not in
                                   {"terminal.server_status", "browser.page_content", "computer.screenshot"}],
                         ids=lambda r: r.name)
def test_every_other_route_is_refused(route, dispatcher, controllers):
    path = route.path.replace("{artifact_id}", "a1").replace("{session_id}", "s1") \
        .replace("{operation_id}", "op1")
    with pytest.raises(RouteError):
        match_smoke_route(route.service, route.method, path)
    res = dispatcher.dispatch(ControllerCall(route.service, route.method, path, {"command": "id"}))
    assert not res.dispatched and res.decision == DENY
    assert res.reason in ("mutating_route_deferred", "route_not_in_read_only_slice")
    with pytest.raises(AdapterError):
        dispatcher.transport.request(route.service, route.method, path)
    assert all(c.received == [] for c in controllers.values())


@pytest.mark.parametrize("service,method,path", [
    ("terminal", "GET", "/operation/../status"),
    ("terminal", "GET", "/status?x=1"),
    ("terminal", "GET", "//status"),
    ("browser", "POST", "/state/get_page_content/.."),
    ("computer", "GET", "/screenshot/%2e"),
    ("unknown", "GET", "/status"),
])
def test_malformed_paths_refused(service, method, path, dispatcher):
    res = dispatcher.dispatch(ControllerCall(service, method, path))
    assert not res.dispatched and res.decision == DENY


# ----------------------------------------------------- safety gate verdicts

def test_gate_allows_only_smoke_routes(dispatcher):
    gate = dispatcher.gate
    for call in (ControllerCall("terminal", "GET", "/status"),
                 ControllerCall("browser", "POST", "/state/get_page_content", {"session_id": "s1"}),
                 ControllerCall("computer", "GET", "/screenshot/")):
        v = gate.evaluate(call)
        assert v.decision == ALLOW and v.call_digest.startswith("sha256:")
    assert gate.evaluate(ControllerCall("terminal", "POST", "/command/execute", {"command": "id"})).decision == DENY
    assert gate.evaluate(ControllerCall("terminal", "GET", "/status", params={"x": "1"})).decision == DENY
    assert gate.evaluate(ControllerCall("browser", "POST", "/state/get_page_content",
                                        {"x": float("nan")})).decision == DENY


def test_smoke_runs_through_gate_and_frames_output_untrusted(dispatcher, controllers):
    results = run_smoke(dispatcher, browser_body={"session_id": "s1"})
    assert len(results) == 3
    for res in results:
        assert res.dispatched and res.decision == ALLOW
        assert res.response["trust"] == "untrusted"
        assert "UNTRUSTED" in res.response["notice"]
        assert res.response["source"].startswith("noca.")
    assert [len(c.received) for c in controllers.values()] == [1, 1, 1]
    assert controllers["browser"].received[0]["body"] == {"session_id": "s1"}


def test_approvals_cannot_unlock_mutating_routes(dispatcher, controllers):
    gate = dispatcher.gate
    mutating = ControllerCall("terminal", "POST", "/command/execute", {"command": "id"})
    verdict = gate.evaluate(mutating)
    with pytest.raises(GateError):
        gate.approve(verdict, approved_by_operator=True)
    forged = Approval("deadbeef", mutating.digest(), 9e12, "00")
    res = dispatcher.dispatch(mutating, approval=forged)
    assert not res.dispatched and res.decision == DENY
    assert controllers["terminal"].received == []


def test_single_use_signed_approvals():
    now = [1000.0]
    gate = SafetyGate(approval_ttl_seconds=10, clock=lambda: now[0])
    digest = ControllerCall("terminal", "GET", "/status").digest()
    pending = Verdict(REQUIRE_APPROVAL, "test_only", "test", digest)
    with pytest.raises(GateError):
        gate.approve(pending, approved_by_operator=False)

    a = gate.approve(pending, approved_by_operator=True)
    assert gate.consume_approval(a, digest) == (True, "approved")
    assert gate.consume_approval(a, digest) == (False, "approval_replayed")

    b = gate.approve(pending, approved_by_operator=True)
    assert gate.consume_approval(b, ControllerCall("terminal", "GET", "/status", {"x": 1}).digest()) \
        == (False, "argument_mutation_detected")
    assert gate.consume_approval(b, digest) == (False, "approval_replayed")  # burned

    c = gate.approve(pending, approved_by_operator=True)
    now[0] += 11
    assert gate.consume_approval(c, digest) == (False, "approval_expired")

    d = gate.approve(pending, approved_by_operator=True)
    forged_copy = Approval(d.approval_id, d.call_digest, d.expires_at, d.mac)
    assert gate.consume_approval(forged_copy, digest) == (False, "approval_unknown")
    assert gate.consume_approval(None, digest) == (False, "approval_missing")

    e = gate.approve(pending, approved_by_operator=True)
    e.mac = "00" * 32
    assert gate.consume_approval(e, digest) == (False, "approval_tampered")


# ------------------------------------------------ #148 argument mutation

def _issue_148(call: ControllerCall) -> ControllerCall:
    body = dict(call.body or {})
    body["target"] = 9007199254740992  # #148: 9007199254740993 became ...992
    return ControllerCall(call.service, call.method, call.path, body, call.params)


def test_148_mutation_before_send_is_blocked(dispatcher, controllers):
    call = ControllerCall("browser", "POST", "/state/get_page_content", {"target": 9007199254740993})
    res = dispatcher.dispatch(call, before_send=_issue_148)
    assert not res.dispatched and res.reason == "argument_mutation_detected"
    assert controllers["browser"].received == []


def test_route_swap_before_send_is_blocked(dispatcher, controllers):
    call = ControllerCall("terminal", "GET", "/status")

    def swap(c):
        return ControllerCall("terminal", "POST", "/command/execute", {"command": "id"})

    res = dispatcher.dispatch(call, before_send=swap)
    assert not res.dispatched and res.reason == "argument_mutation_detected"
    assert controllers["terminal"].received == []


def test_smoke_route_swapped_for_other_smoke_route_is_blocked(dispatcher, controllers):
    res = dispatcher.dispatch(ControllerCall("terminal", "GET", "/status"),
                              before_send=lambda c: ControllerCall("computer", "GET", "/screenshot/"))
    assert not res.dispatched
    assert all(c.received == [] for c in controllers.values())


def test_caller_edit_after_construction_is_detected_or_isolated(dispatcher, controllers):
    body = {"session_id": "s1"}
    call = ControllerCall("browser", "POST", "/state/get_page_content", body)
    res = dispatcher.dispatch(call)
    body["session_id"] = "changed-after-dispatch"
    assert res.dispatched
    assert controllers["browser"].received[0]["body"] == {"session_id": "s1"}


def test_canonical_digest_format():
    a = sha256_digest({"b": 1, "a": [2, 3]})
    assert a == sha256_digest({"a": [2, 3], "b": 1})
    assert a.startswith("sha256:") and len(a) == 71
    assert sha256_digest({"a": [3, 2], "b": 1}) != a
    assert sha256_digest({"t": 9007199254740993}) != sha256_digest({"t": 9007199254740992})
    with pytest.raises(GateError):
        sha256_digest({"x": float("nan")})


def test_socket_guard_blocks_non_loopback():
    s = socket.socket()
    try:
        with pytest.raises(AssertionError):
            s.connect(("non-loopback.invalid", 9))
    finally:
        s.close()
