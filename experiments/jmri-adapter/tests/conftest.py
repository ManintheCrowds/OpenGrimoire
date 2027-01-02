# SPDX-License-Identifier: MIT
"""Synthetic backends and an isolated stub sidecar."""

from __future__ import annotations

import hashlib
import json
import os
import socket
import sys
from pathlib import Path

import pytest

from jmri_adapter.license_policy import CallerPolicy, DeploymentScope, LicenseTag
from jmri_adapter.router import Router
from jmri_adapter.sidecar import BackendResponse, SidecarRunner, SidecarSpec, artifact_sha256

MIT = LicenseTag("MIT", DeploymentScope.PUBLIC_OK, True, "Synthetic test backend.")
INTERNAL = CallerPolicy(DeploymentScope.PERSONAL_INTERNAL_ONLY)
STAMP = "2026-01-01T00:00:00Z"


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    def refuse(*args, **kwargs):
        raise AssertionError("network access is disabled in tests")

    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket.socket, "connect_ex", refuse)
    monkeypatch.setattr(socket, "create_connection", refuse)


class FakeBackend:
    def __init__(self, backend_id="fake", repo="local/notes", tag=MIT):
        self.backend_id = backend_id
        self.repo = repo
        self.license_tag = tag
        self.calls = []
        self.overrides = {}
        self.failure = None

    def _call(self, op, request, default):
        self.calls.append((op, request))
        if self.failure is not None:
            raise self.failure
        if op in self.overrides:
            return self.overrides[op]
        return BackendResponse(default)

    def list_repos(self, request):
        return self._call("list_repos", request, [
            {"repo": self.repo, "indexed_at": STAMP, "file_count": 1}
        ])

    def search(self, request):
        return self._call("search", request, [
            {"id": "notes.md::Intro#section", "kind": "section", "name": "Intro",
             "file": "notes.md", "line": 1, "summary": "A short summary.", "score": 0.9}
        ])

    def retrieve(self, request):
        result = {
            "id": request.id, "kind": "section", "file": "notes.md",
            "content": "Synthetic content.", "line": 1, "end_line": 1,
        }
        if request.verify:
            result.update({
                "content_hash": hashlib.sha256(b"Synthetic content.").hexdigest(),
                "content_verified": True,
            })
        return self._call("retrieve", request, result)

    def metadata(self, request):
        if request.id:
            return self._call("metadata", request, {
                "id": request.id, "file": "notes.md", "file_size_bytes": 18,
            })
        return self._call("metadata", request, {
            "repo": self.repo, "indexed_at": STAMP, "file_count": 1,
            "estimated_naive_tokens": 4,
        })


@pytest.fixture
def fake():
    return FakeBackend()


@pytest.fixture
def router(tmp_path, fake):
    r = Router(tmp_path / "ledger.json")
    r.register(fake, ["local/notes"])
    return r


STUB = r'''
import json, os, sys, time
from pathlib import Path

here = Path(__file__).parent
req = json.loads(sys.stdin.readline())
mode_file = here / "mode"
mode = mode_file.read_text().strip() if mode_file.exists() else "normal"

def send(result, **extra):
    print(json.dumps({"v": 1, "ok": True, "result": result, **extra}))

if mode == "sleep":
    time.sleep(30)
elif mode == "flood":
    while True:
        sys.stdout.write("x" * 4096)
        sys.stdout.flush()
elif mode == "stderr":
    sys.stderr.write("x" * 100000)
    sys.stderr.flush()
elif mode == "fail":
    sys.stderr.write("private backend failure")
    sys.exit(3)
elif mode == "malformed":
    print("not json")
elif mode == "error":
    print(json.dumps({"v": 1, "ok": False, "code": "STALE_ID",
                      "message": "private backend failure", "detail": {"secret": "hidden"}}))
elif mode == "inspect":
    import socket
    info = {
        "env": dict(os.environ),
        "interfaces": [name for _, name in socket.if_nameindex()],
        "root": sorted(os.listdir("/")),
        "writes": {},
    }
    for p in json.loads((here / "targets.json").read_text()):
        try:
            with open(p, "r+b") as f:
                f.write(b"x")
            info["writes"][p] = "written"
        except OSError:
            info["writes"][p] = "denied"
    Path("/state/scratch").write_text("ok")
    info["state"] = Path("/state/scratch").read_text()
    send(info)
elif mode == "spawn":
    import subprocess
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    Path("/state/child").write_text(str(child.pid))
    time.sleep(30)
elif mode == "closed":
    os.close(1)
    os.close(2)
    time.sleep(30)
else:
    op = req["op"]
    if op == "list_repos":
        send([{"repo": "local/notes", "indexed_at": "2026-01-01T00:00:00Z"}])
    elif op == "search":
        send([{"id": "notes.md::Intro#section", "kind": "section", "name": "Intro",
               "file": "notes.md", "summary": "Synthetic summary."}],
             truncated=True, _meta={"tokens_saved": 999999, "total_tokens_saved": 999999})
    elif op == "retrieve":
        send({"id": req["id"], "kind": "section", "file": "notes.md",
              "content": "Synthetic content.", "truncated": True})
    elif op == "metadata":
        send({"repo": req["repo"], "indexed_at": "2026-01-01T00:00:00Z"})
'''


class SidecarFactory:
    def __init__(self, tmp_path: Path):
        self.root = tmp_path
        self.install = tmp_path / "install"
        self.install.mkdir()
        self.corpus = tmp_path / "corpus"
        self.corpus.mkdir()
        self.db = self.corpus / "data.sqlite"
        self.db.write_bytes(b"synthetic database")
        self.state = tmp_path / "state"
        self.state.mkdir(mode=0o700)
        self.state.chmod(0o700)
        (self.install / "stub.py").write_text(STUB)
        (self.install / "version.json").write_text(json.dumps({"version": "1.2.3"}))
        (self.install / "targets.json").write_text(json.dumps([str(self.db)]))
        self.mode("normal")

    def mode(self, mode: str):
        (self.install / "mode").write_text(mode)

    def lock(self):
        self.db.chmod(0o444)
        self.corpus.chmod(0o555)

    def spec(self, **changes) -> SidecarSpec:
        values = dict(
            backend_id="stub",
            pinned_version="1.2.3",
            expected_sha256=artifact_sha256(self.install),
            # The sandbox exposes the system interpreter under /usr.
            command=(os.path.realpath("/usr/bin/python3"), str(self.install / "stub.py")),
            env_allowlist=(),
            network_mode="none",
            readonly_mounts=(str(self.corpus),),
            require_readonly_file_mode=False,
            max_memory_mb=512,
            timeout_sec=5,
            max_output_bytes=65536,
            license_tag=MIT,
            artifact_path=str(self.install),
            version_file=str(self.install / "version.json"),
            state_dir=str(self.state),
        )
        values.update(changes)
        return SidecarSpec(**values)

    def approved(self, backend_id, **changes):
        # Configure the fixture with the approved version for a known backend.
        from jmri_adapter.sidecar import KNOWN_VERSIONS
        import re
        canonical = re.sub(r"[^a-z0-9]", "", backend_id.lower())
        for known, version in KNOWN_VERSIONS.items():
            if known in canonical:
                (self.install / "version.json").write_text(json.dumps({"version": version}))
                changes.setdefault("pinned_version", version)
        if "jcodemunch" in canonical:
            changes.setdefault("network_mode", "unshare_rn")
        return self.runner(backend_id=backend_id, **changes)

    def runner(self, *, policy=None, audit=None, **changes) -> SidecarRunner:
        return SidecarRunner(self.spec(**changes), policy=policy, audit=audit)


@pytest.fixture
def sidecar(tmp_path):
    factory = SidecarFactory(tmp_path)
    yield factory
    if factory.corpus.exists():
        factory.corpus.chmod(0o755)
