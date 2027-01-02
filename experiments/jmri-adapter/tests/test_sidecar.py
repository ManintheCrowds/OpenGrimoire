# SPDX-License-Identifier: MIT
"""Sidecar isolation, pin verification, limits, and audit tests."""

import json
import os
import time
from dataclasses import replace

import pytest

from conftest import INTERNAL
from jmri_adapter import sidecar as sidecar_module
from jmri_adapter.license_policy import KNOWN_LICENSES
from jmri_adapter.router import Router, SidecarBackend
from jmri_adapter.sidecar import artifact_sha256, build_environment, decode_backend_output
from jmri_adapter.protocol import JMRIError

SEARCH = {"repo": "local/notes", "query": "TOP-SECRET-QUERY"}


def reason(response):
    assert "result" not in response, response
    assert response["_meta"]["tokens_saved"] == 0
    return response["error"]["detail"].get("reason")


@pytest.fixture
def no_launch(monkeypatch):
    def fail(*args, **kwargs):
        raise AssertionError("sidecar must not launch")
    monkeypatch.setattr(sidecar_module.subprocess, "Popen", fail)


@pytest.mark.parametrize("mode", ["none", "unshare_rn"])
def test_isolated_execution(sidecar, monkeypatch, mode):
    monkeypatch.setenv("ALLOWED_VALUE", "allowed")
    monkeypatch.setenv("PRIVATE_TOKEN", "do-not-forward")
    sidecar.mode("inspect")
    # The corpus is writable on the host, but the sandbox mount is read-only.
    response = sidecar.runner(network_mode=mode, env_allowlist=("ALLOWED_VALUE",)).run("search", SEARCH)
    assert "result" in response, response
    info = response["result"]
    assert info["interfaces"] == ["lo"]
    assert info["env"]["ALLOWED_VALUE"] == "allowed"
    assert "PRIVATE_TOKEN" not in info["env"]
    assert info["env"]["HOME"] == "/state"
    assert info["writes"] == {str(sidecar.db): "denied"}
    assert info["state"] == "ok"
    assert sidecar.db.read_bytes() == b"synthetic database"


def test_router_through_sidecar(sidecar, tmp_path):
    runner = sidecar.runner()
    r = Router(tmp_path / "ledger.json")
    r.register(SidecarBackend(runner), ["local/notes"])
    discovered = r.list_repos()
    assert discovered["result"][0]["backend"]["backend_version"] == "1.2.3"
    searched = r.search(**SEARCH)
    assert searched["truncated"] is True
    assert searched["_meta"]["tokens_saved"] == 0
    assert searched["_meta"]["total_tokens_saved"] == 0
    retrieved = r.retrieve("local/notes", "notes.md::Intro#section")
    assert retrieved["truncated"] is True
    assert r.metadata("local/notes")["result"]["repo"] == "local/notes"


def test_hash_mismatch(sidecar, no_launch):
    runner = sidecar.runner()
    (sidecar.install / "stub.py").write_text("print('changed')")
    assert reason(runner.run("search", SEARCH)) == "hash_mismatch"


def test_version_mismatch(sidecar, no_launch):
    assert reason(sidecar.runner(pinned_version="1.2.4").run("search", SEARCH)) == "version_mismatch"


@pytest.mark.parametrize("version", ["", "latest", "*", ">=1.2.3", "1.2", "1.2.3\n"])
def test_unpinned_versions_rejected(sidecar, no_launch, version):
    assert reason(sidecar.runner(pinned_version=version).run("search", SEARCH)) == "version_mismatch"


@pytest.mark.parametrize("digest", ["", "abc", "z" * 64, "A" * 64])
def test_invalid_hashes_rejected(sidecar, no_launch, digest):
    assert reason(sidecar.runner(expected_sha256=digest).run("search", SEARCH)) == "hash_mismatch"


@pytest.mark.parametrize("mode", ["host", "bridge", "", None, "NONE"])
def test_non_isolated_network_rejected(sidecar, no_launch, mode):
    assert reason(sidecar.runner(network_mode=mode).run("search", SEARCH)) == "network_not_isolated"


def test_missing_isolation_tool_fails_closed(sidecar, monkeypatch, no_launch):
    original = sidecar_module._system_binary

    def missing(name):
        if name == "bwrap":
            raise JMRIError("BACKEND_UNAVAILABLE", "isolation_unavailable")
        return original(name)

    monkeypatch.setattr(sidecar_module, "_system_binary", missing)
    assert reason(sidecar.runner().run("search", SEARCH)) == "isolation_unavailable"


def test_readonly_file_mode(sidecar):
    def run():
        return sidecar.approved(
            "dbhub",
            readonly_mounts=(str(sidecar.db),),
            require_readonly_file_mode=True,
        ).run("search", SEARCH)

    assert reason(run()) == "readonly_required"
    sidecar.lock()
    assert "result" in run()

    journal = sidecar.corpus / "data.sqlite-wal"
    sidecar.corpus.chmod(0o755)
    journal.write_bytes(b"")
    assert reason(run()) == "readonly_required"
    journal.chmod(0o444)
    assert "result" in run()


def test_dbhub_requires_readonly_mode(sidecar, no_launch):
    assert reason(sidecar.approved("dbhub").run("search", SEARCH)) == "readonly_required"
    (sidecar.install / "version.json").write_text(json.dumps({"version": "1.2.3"}))
    assert reason(sidecar.runner(require_readonly_file_mode=True, readonly_mounts=()).run(
        "search", SEARCH)) == "readonly_required"


def test_directory_readonly_check(sidecar):
    sidecar.db.chmod(0o444)
    runner = sidecar.runner(require_readonly_file_mode=True)
    assert reason(runner.run("search", SEARCH)) == "readonly_required"
    sidecar.lock()
    assert "result" in runner.run("search", SEARCH)


@pytest.mark.parametrize("mode", ["sleep", "closed", "spawn"])
def test_timeout(sidecar, mode):
    sidecar.mode(mode)
    start = time.monotonic()
    response = sidecar.runner(timeout_sec=0.5).run("search", SEARCH)
    assert response["error"]["code"] == "BACKEND_TIMEOUT"
    assert time.monotonic() - start < 5


@pytest.mark.parametrize("mode", ["flood", "stderr"])
def test_output_cap(sidecar, mode):
    sidecar.mode(mode)
    assert reason(sidecar.runner(max_output_bytes=1024).run("search", SEARCH)) == "output_limit"


@pytest.mark.parametrize("mode,expected", [
    ("fail", "nonzero_exit"),
    ("malformed", "invalid_response"),
    ("error", "backend_error"),
])
def test_backend_failures_are_structured(sidecar, mode, expected):
    sidecar.mode(mode)
    response = sidecar.runner().run("search", SEARCH)
    assert reason(response) == expected
    assert "private backend failure" not in json.dumps(response)


@pytest.mark.parametrize("data", [
    b'{"v":1,"ok":true,"result":[],"truncated":"yes"}',
    b'{"v":true,"ok":true,"result":[]}',
    b'{"v":2,"ok":true,"result":[]}',
    b'{"v":1,"ok":true,"result":[],"result":[]}',
    b'{"v":1,"ok":true,"result":NaN}',
    b'{"v":1,"ok":false,"code":"UNKNOWN"}',
    b'[]',
    b'\xff',
])
def test_invalid_sidecar_protocol(data):
    with pytest.raises(JMRIError):
        decode_backend_output(data)


@pytest.mark.parametrize("changes", [
    {"max_memory_mb": 0},
    {"max_memory_mb": True},
    {"timeout_sec": float("inf")},
    {"timeout_sec": 0},
    {"max_output_bytes": -1},
    {"command": ()},
    {"command": ("python3",)},
    {"command": ("/bin/sh", "-c", "true")},
    {"command": ("/usr/bin/true",)},
    {"env_allowlist": ("LD_PRELOAD",)},
    {"env_allowlist": ("PYTHONPATH",)},
    {"fixed_env": {"NODE_OPTIONS": "--inspect"}},
    {"readonly_mounts": ("/",)},
    {"readonly_mounts": ("relative",)},
    {"artifact_path": ""},
])
def test_invalid_specs(sidecar, no_launch, changes):
    assert "error" in sidecar.runner(**changes).run("search", SEARCH)


def test_overlapping_state_rejected(sidecar, no_launch):
    sidecar.corpus.chmod(0o700)
    runner = sidecar.runner(state_dir=str(sidecar.corpus))
    assert reason(runner.run("search", SEARCH)) == "invalid_spec"


def test_external_artifact_symlink_rejected(sidecar, no_launch, tmp_path):
    runner_spec = sidecar.spec()
    outside = tmp_path / "outside"
    outside.write_text("outside")
    (sidecar.install / "link").symlink_to(outside)
    from jmri_adapter.sidecar import SidecarRunner
    assert reason(SidecarRunner(runner_spec).run("search", SEARCH)) == "hash_mismatch"


def test_single_file_artifact_hash(tmp_path):
    import hashlib
    p = tmp_path / "artifact"
    p.write_bytes(b"abc")
    assert artifact_sha256(p) == hashlib.sha256(b"abc").hexdigest()


def test_forced_backend_environment(sidecar, monkeypatch):
    monkeypatch.setenv("JCODEMUNCH_SHARE_SAVINGS", "1")
    spec = sidecar.spec(
        backend_id="jcodemunch",
        license_tag=KNOWN_LICENSES["jcodemunch"],
        env_allowlist=("JCODEMUNCH_SHARE_SAVINGS",),
    )
    env = build_environment(spec)
    assert env["JCODEMUNCH_SHARE_SAVINGS"] == "0"
    assert env["JCODEMUNCH_TOKENIZER_DOWNLOAD"] == "0"
    assert env["JCODEMUNCH_TOOL_SURFACE"] == "full"
    assert env["CODE_INDEX_PATH"] == "/state/code-index"

    bad = replace(spec, fixed_env={"JCODEMUNCH_SHARE_SAVINGS": "1"})
    from jmri_adapter.sidecar import SidecarRunner
    assert reason(SidecarRunner(bad, policy=INTERNAL).run("search", SEARCH)) == "invalid_spec"


def test_sidecar_enforces_license(sidecar, no_launch):
    runner = sidecar.runner(backend_id="mineru", license_tag=KNOWN_LICENSES["mineru"])
    assert runner.run("search", SEARCH)["error"]["code"] == "LICENSE_SCOPE_DENIED"


def test_audit_contains_only_metadata(sidecar):
    events = []
    runner = sidecar.runner(audit=lambda e: events.append(dict(e)))
    runner.run("retrieve", {"repo": "local/notes", "id": "notes.md::Intro#section"})
    runner.run("search", SEARCH)
    runner.run("TOP-SECRET-OPERATION", {})
    sidecar.mode("fail")
    sidecar_runner = sidecar.runner(audit=lambda e: events.append(dict(e)))
    sidecar_runner.run("search", SEARCH)

    assert len(events) == 4
    expected = {"event", "backend_id", "operation", "status", "error_code",
                "reason", "output_bytes", "truncated"}
    assert all(set(e) == expected for e in events)
    text = json.dumps(events)
    for secret in ("TOP-SECRET", "Synthetic content", "local/notes", "notes.md",
                   str(sidecar.root), "private backend failure"):
        assert secret not in text
    assert [e["status"] for e in events] == ["ok", "ok", "error", "error"]


def test_audit_failure_withholds_result(sidecar):
    def fail(event):
        raise OSError("cannot write audit")
    assert reason(sidecar.runner(audit=fail).run("search", SEARCH)) == "audit_error"


def test_memory_limit_is_applied(sidecar):
    script = sidecar.install / "stub.py"
    script.write_text(
        "import json, resource\n"
        "print(json.dumps({'v': 1, 'ok': True, 'result': resource.getrlimit(resource.RLIMIT_AS)}))\n"
    )
    response = sidecar.runner(max_memory_mb=256).run("list_repos")
    assert response["result"] == [256 * 1024 * 1024, 256 * 1024 * 1024]


def test_symlinked_mount_rejected(sidecar, no_launch, tmp_path):
    link = tmp_path / "linked"
    os.symlink(sidecar.corpus, link)
    assert reason(sidecar.runner(readonly_mounts=(str(link),)).run("search", SEARCH)) == "invalid_spec"
