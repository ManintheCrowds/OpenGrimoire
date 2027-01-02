# SPDX-License-Identifier: MIT
"""Regression tests for review findings on the retrieval adapter core."""

import json
import os

import pytest

from conftest import INTERNAL
from jmri_adapter.license_policy import KNOWN_LICENSES
from jmri_adapter.protocol import ErrorCode, JMRIError
from jmri_adapter.router import Router, SavingsLedger, SidecarBackend
from jmri_adapter.sidecar import BackendResponse, decode_backend_output, validate_spec

ID = "notes.md::Intro#section"
SEARCH = {"repo": "local/notes", "query": "x"}


def _reason(response):
    assert "result" not in response, response
    return response["error"]["detail"].get("reason")


@pytest.fixture
def no_launch(monkeypatch):
    def fail(*args, **kwargs):
        raise AssertionError("sidecar must not launch")
    monkeypatch.setattr("jmri_adapter.sidecar.subprocess.Popen", fail)


@pytest.mark.parametrize("suffix", [
    "/../../../usr/bin/python3",
    "/../../../state/example-bin",
    "/../install/stub.py",
    "//stub.py",
    "/./stub.py",
    "/stub.py/",
])
def test_non_normalized_executable_rejected(sidecar, no_launch, suffix):
    command = (str(sidecar.install) + suffix, "-c", "print(1)")
    assert _reason(sidecar.runner(command=command).run("search", SEARCH)) == "invalid_spec"


@pytest.mark.parametrize("target", ["state", "outside", "shell", "sandbox-state"])
def test_executable_symlink_outside_allowed_targets_rejected(sidecar, no_launch, tmp_path, target):
    from dataclasses import replace
    from jmri_adapter.sidecar import SidecarRunner

    outside = tmp_path / "outside-bin"
    outside.write_text("synthetic")
    outside.chmod(0o755)
    destination = {
        "state": str(sidecar.state / "example-bin"),
        "outside": str(outside),
        "shell": "/usr/bin/env",
        "sandbox-state": "/state/example-bin",
    }[target]
    link = sidecar.install / "runner"
    spec = sidecar.spec(command=(str(link),))
    link.symlink_to(destination)
    response = SidecarRunner(replace(spec)).run("search", SEARCH)
    assert _reason(response) == "invalid_spec"


def test_interpreter_script_symlink_outside_artifact_rejected(sidecar, no_launch):
    link = sidecar.install / "script.py"
    link.symlink_to("/usr/bin/true")
    response = sidecar.runner(command=("/usr/bin/python3", str(link))).run("search", SEARCH)
    assert _reason(response) == "invalid_spec"


def test_internal_and_system_executable_symlinks_allowed(sidecar):
    internal = sidecar.install / "internal.py"
    internal.symlink_to("stub.py")
    validate_spec(sidecar.spec(command=("/usr/bin/python3", str(internal))))

    python = sidecar.install / "python"
    python.symlink_to(os.path.realpath("/usr/bin/python3"))
    response = sidecar.runner(command=(str(python), str(sidecar.install / "stub.py"))).run("list_repos")
    assert "result" in response, response


@pytest.mark.parametrize("code", [
    "LICENSE_SCOPE_DENIED",
    "BACKEND_POLICY_VIOLATION",
    "REQUIRED_CALL_SKIPPED",
    "BACKEND_TIMEOUT",
    "BACKEND_UNAVAILABLE",
    "INVALID_REQUEST",
    "UNKNOWN",
    ["NOT_FOUND"],
])
def test_sidecar_cannot_spoof_adapter_errors(sidecar, tmp_path, code):
    payload = {"v": 1, "ok": False, "code": code}
    (sidecar.install / "stub.py").write_text("print(" + repr(json.dumps(payload)) + ")")
    events = []
    r = Router(tmp_path / "ledger.json", audit=events.append)
    r.register(SidecarBackend(sidecar.runner()), ["local/notes"])
    response = r.search(**SEARCH)
    assert response["error"]["code"] == "INDEX_ERROR"
    assert response["error"]["detail"] == {"reason": "invalid_response"}
    assert response["_meta"]["license_id"] == "MIT"
    assert response["_meta"]["deployment_scope"] == "public_ok"
    assert response["_meta"]["retrieval_engine"] == "jmri-adapter/stub"
    assert r.calls[-1].status == "error"
    assert events[-1]["status"] == "error"


@pytest.mark.parametrize("code", [
    "NOT_FOUND", "NOT_INDEXED", "STALE_ID", "INVALID_ID",
    "INVALID_REPO", "INDEX_ERROR", "INCOMPLETE_SOURCE",
])
def test_sidecar_allowed_errors_preserved(code):
    with pytest.raises(JMRIError) as exc:
        decode_backend_output(json.dumps({"v": 1, "ok": False, "code": code}).encode())
    assert exc.value.code == ErrorCode(code)
    assert exc.value.reason == "backend_error"


def test_in_process_plugin_cannot_spoof_adapter_errors(router, fake):
    fake.failure = JMRIError(ErrorCode.LICENSE_SCOPE_DENIED)
    response = router.search(**SEARCH)
    assert response["error"]["code"] == "INDEX_ERROR"
    assert response["_meta"]["license_id"] == "MIT"
    assert router.calls[-1].status == "error"


def test_audit_failure_does_not_change_savings(tmp_path, fake):
    corpus = tmp_path / "corpus.txt"
    corpus.write_bytes(b"a" * 4000)
    ledger_path = tmp_path / "ledger.json"
    ledger = SavingsLedger(ledger_path)
    ledger.add(7)
    before = ledger_path.read_bytes()

    def fail(event):
        if event["status"] == "ok":
            raise RuntimeError("audit unavailable")

    r = Router(ledger_path, audit=fail)
    r.register(fake, ["local/notes"], baseline_paths={"local/notes": [str(corpus)]})
    response = r.retrieve("local/notes", ID)
    assert response["error"]["detail"]["reason"] == "audit_error"
    assert response["_meta"]["tokens_saved"] == 0
    assert response["_meta"]["total_tokens_saved"] == 7
    assert ledger_path.read_bytes() == before


@pytest.mark.parametrize("amount", [-1, True, False, 1.5, "1", None])
def test_ledger_rejects_invalid_amounts(tmp_path, amount):
    path = tmp_path / "ledger.json"
    ledger = SavingsLedger(path)
    ledger.add(3)
    with pytest.raises(JMRIError):
        ledger.add(amount)
    assert ledger.read() == 3


@pytest.mark.parametrize("extra", [
    {},
    {"content_hash": "abc"},
    {"content_verified": True},
    {"content_hash": "abc", "content_verified": False},
    {"content_hash": "abc", "content_verified": True, "source_drift": True},
])
def test_verify_requires_verification_evidence(router, fake, extra):
    fake.overrides["retrieve"] = BackendResponse({
        "id": ID, "kind": "section", "file": "notes.md", "content": "x", **extra,
    })
    response = router.retrieve("local/notes", ID, verify=True)
    assert response["error"]["code"] == "INDEX_ERROR"
    assert response["error"]["detail"]["reason"] == "verification_missing"
    assert router.calls[-1].status == "error"


def test_verify_accepts_verified_or_drifted_content(router, fake):
    base = {"id": ID, "kind": "section", "file": "notes.md", "content": "x", "content_hash": "abc"}
    fake.overrides["retrieve"] = BackendResponse({**base, "content_verified": True})
    assert router.retrieve("local/notes", ID, verify=True)["result"]["content_verified"] is True
    fake.overrides["retrieve"] = BackendResponse({**base, "source_drift": True})
    assert router.retrieve("local/notes", ID, verify=True)["result"]["source_drift"] is True


@pytest.mark.parametrize("mode", ["none", "unshare_rn"])
@pytest.mark.parametrize("family", [2, 10])
def test_egress_attempt_fails_and_quarantines(sidecar, mode, family):
    (sidecar.install / "stub.py").write_text(
        "import json, socket\n"
        "try:\n"
        f"    socket.socket({family}, socket.SOCK_STREAM)\n"
        "except OSError:\n"
        "    pass\n"
        "print(json.dumps({'v': 1, 'ok': True, 'result': []}))\n"
    )
    runner = sidecar.runner(network_mode=mode)
    response = runner.run("list_repos")
    assert response["error"]["code"] == "BACKEND_POLICY_VIOLATION"
    assert _reason(response) == "egress_attempt"
    assert runner.quarantined is True
    assert _reason(runner.run("list_repos")) == "backend_quarantined"


def test_child_egress_attempt_is_detected(sidecar):
    (sidecar.install / "stub.py").write_text(
        "import json, subprocess, sys\n"
        "subprocess.run([sys.executable, '-c', "
        "'import socket\\ntry: socket.socket(socket.AF_INET, socket.SOCK_DGRAM)\\nexcept OSError: pass'])\n"
        "print(json.dumps({'v': 1, 'ok': True, 'result': []}))\n"
    )
    runner = sidecar.runner()
    assert _reason(runner.run("list_repos")) == "egress_attempt"
    assert runner.quarantined


def test_unix_sockets_remain_available(sidecar):
    (sidecar.install / "stub.py").write_text(
        "import json, socket\n"
        "a, b = socket.socketpair()\n"
        "a.close(); b.close()\n"
        "print(json.dumps({'v': 1, 'ok': True, 'result': []}))\n"
    )
    runner = sidecar.runner()
    assert runner.run("list_repos")["result"] == []
    assert not runner.quarantined


@pytest.mark.parametrize("backend_id", ["qmd", "context-mode", "mineru", "dbhub", "jcodemunch"])
def test_known_backends_require_approved_versions(sidecar, no_launch, backend_id):
    tag = KNOWN_LICENSES[backend_id]
    runner = sidecar.runner(backend_id=backend_id, license_tag=tag, policy=INTERNAL,
                            network_mode="unshare_rn")
    assert _reason(runner.run("list_repos")) == "version_mismatch"


def test_jcodemunch_requires_unshare_mode(sidecar):
    tag = KNOWN_LICENSES["jcodemunch"]
    good = sidecar.approved("jcodemunch", license_tag=tag, policy=INTERNAL)
    assert "result" in good.run("list_repos")
    bad = sidecar.approved("jcodemunch", license_tag=tag, policy=INTERNAL, network_mode="none")
    assert _reason(bad.run("list_repos")) == "network_not_isolated"


@pytest.mark.parametrize("mode", [0o755, 0o750, 0o701, 0o770])
def test_state_directory_must_be_private(sidecar, no_launch, mode):
    sidecar.state.chmod(mode)
    assert _reason(sidecar.runner().run("list_repos")) == "state_not_private"


@pytest.mark.parametrize("bad_id", [
    "/etc/passwd", "~/secret", "file:///etc/passwd", "C:/secret",
    "../secret::x#section", "dir/../../secret",
])
@pytest.mark.parametrize("operation", ["search", "retrieve", "metadata"])
def test_absolute_or_traversing_ids_rejected(router, fake, bad_id, operation):
    if operation == "search":
        fake.overrides["search"] = BackendResponse([
            {"id": bad_id, "kind": "section", "name": "x", "file": "notes.md"}
        ])
        response = router.search(**SEARCH)
    elif operation == "retrieve":
        response = router.retrieve("local/notes", bad_id)
    else:
        fake.overrides["metadata"] = BackendResponse({"id": bad_id, "file": "notes.md"})
        response = router.metadata("local/notes", id=ID)
    assert "error" in response
    assert bad_id not in json.dumps(response)


def test_discovery_and_errors_include_license_metadata(router, fake, tmp_path):
    from conftest import FakeBackend

    discovered = router.list_repos()
    assert discovered["_meta"]["license_id"] == "MIT"
    assert discovered["_meta"]["deployment_scope"] == "public_ok"

    fake.failure = JMRIError(ErrorCode.NOT_FOUND)
    error = router.search(**SEARCH)
    assert error["_meta"]["license_id"] == "MIT"

    fake.failure = None
    restricted = FakeBackend("mineru", "local/pdf", KNOWN_LICENSES["mineru"])
    internal = Router(tmp_path / "internal.json", policy=INTERNAL)
    internal.register(fake, ["local/notes"])
    internal.register(restricted, ["local/pdf"])
    mixed = internal.list_repos()["_meta"]
    assert mixed["license_id"] == "multiple"
    assert mixed["deployment_scope"] == "personal_internal_only"
    assert {entry["license_id"] for entry in mixed["licenses"]} == {
        "MIT", "LicenseRef-MinerU-Open-Source-License"
    }

    public = Router(tmp_path / "public.json")
    public.register(restricted, ["local/pdf"])
    denied = public.search("local/pdf", "x")
    assert denied["error"]["code"] == "LICENSE_SCOPE_DENIED"
    assert "license_id" not in denied["_meta"]


def test_direct_sidecar_response_propagates_nested_truncation(sidecar):
    response = sidecar.runner().run("retrieve", {"repo": "local/notes", "id": ID})
    assert response["result"]["truncated"] is True
    assert response["truncated"] is True
