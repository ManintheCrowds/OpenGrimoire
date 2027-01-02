# SPDX-License-Identifier: MIT
"""Pinned, network-isolated sidecar contract and Linux runner."""

from __future__ import annotations

import hashlib
import hmac
import math
import os
import re
import selectors
import signal
import stat
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field, replace
from pathlib import Path
from types import MappingProxyType
from typing import Any, Callable, Mapping

from .egress import EgressMonitor
from .license_policy import CallerPolicy, LicenseTag
from .protocol import (
    STANDARD_ERROR_CODES,
    ErrorCode,
    JMRIError,
    Meta,
    Response,
    canonical_json,
    error_response,
    normalize_operation,
    parse_request,
    strict_json_loads,
)

NETWORK_MODES = frozenset({"none", "unshare_rn"})
BACKEND_ID = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")
VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?")
SHA256 = re.compile(r"[0-9a-f]{64}")
ENV_NAME = re.compile(r"[A-Z_][A-Z0-9_]*")

_FORBIDDEN_ENV = {
    "PATH", "HOME", "TMPDIR", "ENV", "BASH_ENV", "SHELLOPTS", "BASHOPTS",
    "NODE_OPTIONS", "NODE_PATH", "GCONV_PATH", "LOCPATH", "GLIBC_TUNABLES",
}
_FORBIDDEN_PREFIXES = ("LD_", "DYLD_", "PYTHON", "PERL", "RUBY", "XDG_")
_SHELLS = {"sh", "bash", "dash", "zsh", "ksh", "fish", "env", "busybox"}

AuditSink = Callable[[Mapping[str, Any]], None]

# Versions approved for the known retrieval backends.
KNOWN_VERSIONS = MappingProxyType(
    {
        "qmd": "2.9.0",
        "contextmode": "2.2.25",
        "mineru": "4.5.6",
        "dbhub": "2.7.2",
        "jcodemunch": "1.108.571",
    }
)

# Error codes an untrusted backend may report. Adapter policy decisions are
# never accepted from backend output.
BACKEND_ERROR_CODES = STANDARD_ERROR_CODES | {"INCOMPLETE_SOURCE"}


def _violation(reason: str = "invalid_spec") -> JMRIError:
    return JMRIError(ErrorCode.BACKEND_POLICY_VIOLATION, reason)


@dataclass(frozen=True)
class SidecarSpec:
    backend_id: str
    pinned_version: str
    expected_sha256: str
    command: tuple[str, ...]
    env_allowlist: tuple[str, ...]
    network_mode: str
    readonly_mounts: tuple[str, ...]
    require_readonly_file_mode: bool
    max_memory_mb: int
    timeout_sec: float
    max_output_bytes: int
    license_tag: LicenseTag
    # The hashed installation tree (or a single JSON artifact) and its version file.
    artifact_path: str = ""
    version_file: str = ""
    state_dir: str | None = None
    fixed_env: Mapping[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        for name in ("command", "env_allowlist", "readonly_mounts"):
            value = getattr(self, name)
            if isinstance(value, (list, tuple)):
                object.__setattr__(self, name, tuple(value))
        if isinstance(self.fixed_env, Mapping):
            object.__setattr__(self, "fixed_env", MappingProxyType(dict(self.fixed_env)))


@dataclass(frozen=True)
class BackendResponse:
    """Internal backend result. Backend-provided savings metadata is discarded."""

    result: Any
    truncated: bool = False


def _within(child: Path, parent: Path) -> bool:
    return child == parent or parent in child.parents


def _path(value: Any) -> Path:
    if not isinstance(value, str) or not value or "\x00" in value:
        raise _violation()
    p = Path(value)
    if not p.is_absolute() or os.path.normpath(value) != value or str(p) == "/":
        raise _violation()
    try:
        if os.path.realpath(value) != value:
            raise _violation()
    except (OSError, ValueError):
        raise _violation() from None
    return p


def artifact_sha256(path: str | os.PathLike[str]) -> str:
    """Hash a file or a deterministic directory tree without following symlinks."""
    root = Path(path)
    mode = root.lstat().st_mode
    digest = hashlib.sha256()

    def hash_file(p: Path, h) -> None:
        fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as f:
            if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
                raise _violation("hash_mismatch")
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                h.update(chunk)

    if stat.S_ISREG(mode):
        hash_file(root, digest)
        return digest.hexdigest()
    if not stat.S_ISDIR(mode):
        raise _violation("hash_mismatch")

    def walk_error(exc: OSError) -> None:
        raise exc

    for current, dirs, files in os.walk(root, followlinks=False, onerror=walk_error):
        dirs.sort()
        for name in sorted(dirs + files):
            p = Path(current) / name
            rel = p.relative_to(root).as_posix()
            st = p.lstat()
            if stat.S_ISLNK(st.st_mode):
                target = os.readlink(p)
                resolved = Path(os.path.realpath(p))
                if not (_within(resolved, root) or _within(resolved, Path("/usr"))):
                    raise _violation("hash_mismatch")
                record = [rel, "link", target]
            elif stat.S_ISDIR(st.st_mode):
                record = [rel, "dir"]
            elif stat.S_ISREG(st.st_mode):
                h = hashlib.sha256()
                hash_file(p, h)
                record = [rel, "file", bool(st.st_mode & 0o111), h.hexdigest()]
            else:
                raise _violation("hash_mismatch")
            digest.update(canonical_json(record) + b"\n")
    return digest.hexdigest()


def _env_allowed(name: Any) -> bool:
    return (
        isinstance(name, str)
        and ENV_NAME.fullmatch(name) is not None
        and name not in _FORBIDDEN_ENV
        and not name.startswith(_FORBIDDEN_PREFIXES)
    )


def forced_environment(backend_id: str) -> dict[str, str]:
    name = re.sub(r"[^a-z0-9]", "", backend_id.lower())
    env: dict[str, str] = {}
    if "jcodemunch" in name:
        env.update(
            {
                "JCODEMUNCH_SHARE_SAVINGS": "0",
                "JCODEMUNCH_TOKENIZER_DOWNLOAD": "0",
                "JCODEMUNCH_TOOL_SURFACE": "full",
                "CODE_INDEX_PATH": "/state/code-index",
            }
        )
    if "mineru" in name:
        env.update(
            {
                "MINERU_TELEMETRY_DISABLED": "1",
                "HF_HUB_OFFLINE": "1",
                "TRANSFORMERS_OFFLINE": "1",
            }
        )
    return env


def _check_no_write_bits(p: Path) -> None:
    def check(q: Path) -> None:
        st = q.lstat()
        if stat.S_ISLNK(st.st_mode):
            raise _violation("readonly_required")
        if not (stat.S_ISREG(st.st_mode) or stat.S_ISDIR(st.st_mode)):
            raise _violation("readonly_required")
        if st.st_mode & 0o222:
            raise _violation("readonly_required")

    check(p)
    if p.is_dir():
        def walk_error(exc: OSError) -> None:
            raise exc

        for current, dirs, files in os.walk(p, followlinks=False, onerror=walk_error):
            for name in dirs + files:
                check(Path(current) / name)
    else:
        for suffix in ("-wal", "-shm", "-journal"):
            adjacent = Path(str(p) + suffix)
            if os.path.lexists(adjacent):
                check(adjacent)


def validate_spec(spec: SidecarSpec) -> None:
    """Validate configuration and current on-disk pins. Raise JMRIError on failure."""
    try:
        _validate_spec(spec)
    except JMRIError:
        raise
    except (OSError, ValueError, TypeError, AttributeError):
        raise _violation() from None


def _validate_spec(spec: SidecarSpec) -> None:
    if not isinstance(spec, SidecarSpec):
        raise _violation()
    if not isinstance(spec.network_mode, str) or spec.network_mode not in NETWORK_MODES:
        raise _violation("network_not_isolated")
    if not isinstance(spec.backend_id, str) or not BACKEND_ID.fullmatch(spec.backend_id):
        raise _violation()
    if not isinstance(spec.pinned_version, str) or not VERSION.fullmatch(spec.pinned_version):
        raise _violation("version_mismatch")
    if not isinstance(spec.expected_sha256, str) or not SHA256.fullmatch(spec.expected_sha256):
        raise _violation("hash_mismatch")
    if not isinstance(spec.license_tag, LicenseTag):
        raise JMRIError(ErrorCode.LICENSE_SCOPE_DENIED, "license_denied")
    if not isinstance(spec.require_readonly_file_mode, bool):
        raise _violation()

    for value in (spec.max_memory_mb, spec.max_output_bytes):
        if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
            raise _violation()
    t = spec.timeout_sec
    if isinstance(t, bool) or not isinstance(t, (int, float)) or not math.isfinite(t) or t <= 0:
        raise _violation()

    if not isinstance(spec.command, tuple) or not spec.command:
        raise _violation()
    if any(not isinstance(a, str) or "\x00" in a for a in spec.command):
        raise _violation()
    if not os.path.isabs(spec.command[0]) or os.path.normpath(spec.command[0]) != spec.command[0]:
        raise _violation()
    if any(Path(a).name in _SHELLS for a in spec.command[:1]):
        raise _violation()

    if not isinstance(spec.env_allowlist, tuple) or not all(_env_allowed(n) for n in spec.env_allowlist):
        raise _violation()
    if not isinstance(spec.fixed_env, Mapping):
        raise _violation()
    for k, v in spec.fixed_env.items():
        if not _env_allowed(k) or not isinstance(v, str) or "\x00" in v:
            raise _violation()
    for k, v in forced_environment(spec.backend_id).items():
        if k in spec.fixed_env and spec.fixed_env[k] != v:
            raise _violation()

    artifact = _path(spec.artifact_path)
    version_file = _path(spec.version_file)
    if artifact.is_dir():
        if not _within(version_file, artifact):
            raise _violation("version_mismatch")
    elif artifact.is_file():
        if version_file != artifact:
            raise _violation("version_mismatch")
    else:
        raise _violation("hash_mismatch")

    # The executable itself, or the script passed to a system interpreter,
    # must be covered by the pinned artifact.
    executable = Path(spec.command[0])
    resolved_executable = Path(os.path.realpath(executable))
    if _within(executable, artifact):
        if not (
            _within(resolved_executable, artifact)
            or _within(resolved_executable, Path("/usr"))
        ):
            raise _violation()
    else:
        if (
            len(spec.command) < 2
            or not _within(resolved_executable, Path("/usr"))
            or not os.path.isabs(spec.command[1])
            or not _within(Path(spec.command[1]), artifact)
            or os.path.normpath(spec.command[1]) != spec.command[1]
            or not _within(Path(os.path.realpath(spec.command[1])), artifact)
        ):
            raise _violation()
    if resolved_executable.name in _SHELLS:
        raise _violation()

    if not isinstance(spec.readonly_mounts, tuple):
        raise _violation()
    mounts = [_path(m) for m in spec.readonly_mounts]
    reserved = [Path(p) for p in ("/proc", "/dev", "/state", "/usr", "/bin", "/sbin", "/lib", "/lib64")]
    for p in [artifact, *mounts]:
        if not p.exists():
            raise _violation()
        if p == Path("/tmp") or any(p == r or p in r.parents for r in reserved):
            raise _violation()
        if any(_within(p, r) for r in (Path("/proc"), Path("/dev"), Path("/state"))):
            raise _violation()

    if spec.state_dir is not None:
        state = _path(spec.state_dir)
        if not state.is_dir():
            raise _violation()
        state_stat = state.stat()
        if state_stat.st_mode & 0o077 or state_stat.st_uid != os.getuid():
            raise _violation("state_not_private")
        if any(state == r or _within(state, r) or _within(r, state) for r in reserved):
            raise _violation()
        for p in [artifact, *mounts]:
            if _within(state, p) or _within(p, state):
                raise _violation()

    actual = artifact_sha256(artifact)
    if not hmac.compare_digest(actual, spec.expected_sha256):
        raise _violation("hash_mismatch")

    with open(version_file, "rb") as f:
        raw = f.read(1024 * 1024 + 1)
    if len(raw) > 1024 * 1024:
        raise _violation("version_mismatch")
    text = raw.decode("utf-8").strip()
    installed: Any = text
    if text.startswith("{"):
        parsed = strict_json_loads(text)
        installed = parsed.get("version")
    else:
        for line in text.splitlines():
            if line.startswith("Version: "):
                installed = line[len("Version: "):].strip()
                break
    if installed != spec.pinned_version:
        raise _violation("version_mismatch")

    canonical = re.sub(r"[^a-z0-9]", "", spec.backend_id.lower())
    for known, approved in KNOWN_VERSIONS.items():
        if known in canonical and spec.pinned_version != approved:
            raise _violation("version_mismatch")
    if "jcodemunch" in canonical and spec.network_mode != "unshare_rn":
        raise _violation("network_not_isolated")

    is_dbhub = "dbhub" in canonical
    if is_dbhub and not spec.require_readonly_file_mode:
        raise _violation("readonly_required")
    if spec.require_readonly_file_mode:
        if not mounts:
            raise _violation("readonly_required")
        for p in mounts:
            _check_no_write_bits(p)


def _system_binary(name: str) -> str:
    for directory in ("/usr/bin", "/bin"):
        p = os.path.join(directory, name)
        if os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    raise JMRIError(ErrorCode.BACKEND_UNAVAILABLE, "isolation_unavailable")


def build_environment(spec: SidecarSpec, source: Mapping[str, str] | None = None) -> dict[str, str]:
    source = os.environ if source is None else source
    env = {name: source[name] for name in spec.env_allowlist if name in source}
    env.update(spec.fixed_env)
    env.update(forced_environment(spec.backend_id))
    env.update(
        {
            "PATH": "/usr/bin:/bin",
            "HOME": "/state",
            "TMPDIR": "/tmp",
            "XDG_CACHE_HOME": "/state/cache",
            "XDG_CONFIG_HOME": "/state/config",
            "XDG_DATA_HOME": "/state/data",
        }
    )
    return env


def build_command(spec: SidecarSpec, monitor: EgressMonitor | None = None) -> list[str]:
    """Build an isolated launch command. There is no unisolated fallback."""
    if sys.platform != "linux":
        raise JMRIError(ErrorCode.BACKEND_UNAVAILABLE, "isolation_unavailable")
    if spec.network_mode not in NETWORK_MODES:
        raise _violation("network_not_isolated")

    memory = str(spec.max_memory_mb * 1024 * 1024)
    cmd = [
        _system_binary("prlimit"),
        f"--as={memory}:{memory}",
        "--core=0:0",
        "--",
    ]
    if spec.network_mode == "unshare_rn":
        cmd += [_system_binary("unshare"), "-rn", "--"]
    cmd += [
        _system_binary("bwrap"),
        "--unshare-all",
        "--die-with-parent",
        "--new-session",
        "--cap-drop", "ALL",
        "--ro-bind", "/usr", "/usr",
    ]
    for name in ("/bin", "/sbin", "/lib", "/lib64"):
        if os.path.islink(name):
            cmd += ["--symlink", os.readlink(name), name]
        elif os.path.isdir(name):
            cmd += ["--ro-bind", name, name]
    cmd += ["--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"]
    if spec.state_dir is not None:
        cmd += ["--bind", spec.state_dir, "/state"]
    else:
        cmd += ["--tmpfs", "/state"]

    # Parent mounts first so nested read-only mounts are preserved.
    mounts = sorted(set((spec.artifact_path, *spec.readonly_mounts)), key=lambda p: (len(Path(p).parts), p))
    for p in mounts:
        cmd += ["--ro-bind", p, p]
    command = list(spec.command)
    if monitor is not None:
        command = monitor.wrap(command)
    cmd += ["--chdir", "/state", "--", *command]
    return cmd


def _kill(proc: subprocess.Popen) -> None:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    except PermissionError:
        proc.kill()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()


def _exchange(cmd: list[str], env: dict[str, str], payload: bytes,
              timeout: float, cap: int,
              monitor: EgressMonitor | None = None) -> tuple[bytes, int]:
    try:
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            cwd="/",
            close_fds=True,
            pass_fds=() if monitor is None else (monitor.child_fd,),
            start_new_session=True,
        )
    except OSError:
        raise JMRIError(ErrorCode.BACKEND_UNAVAILABLE, "isolation_unavailable") from None

    output = bytearray()
    total = 0
    sent = 0
    deadline = time.monotonic() + timeout
    sel = selectors.DefaultSelector()
    try:
        if monitor is not None:
            monitor.start()
        assert proc.stdin and proc.stdout and proc.stderr
        for stream in (proc.stdin, proc.stdout, proc.stderr):
            os.set_blocking(stream.fileno(), False)
        sel.register(proc.stdin, selectors.EVENT_WRITE, "in")
        sel.register(proc.stdout, selectors.EVENT_READ, "out")
        sel.register(proc.stderr, selectors.EVENT_READ, "err")

        while sel.get_map():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise JMRIError(ErrorCode.BACKEND_TIMEOUT, "timeout")
            for key, _ in sel.select(remaining):
                stream = key.fileobj
                if key.data == "in":
                    try:
                        if sent < len(payload):
                            sent += os.write(stream.fileno(), payload[sent:sent + 65536])  # type: ignore[union-attr]
                    except BrokenPipeError:
                        sent = len(payload)
                    except BlockingIOError:
                        continue
                    if sent >= len(payload):
                        sel.unregister(stream)
                        stream.close()  # type: ignore[union-attr]
                else:
                    try:
                        chunk = os.read(stream.fileno(), 65536)  # type: ignore[union-attr]
                    except BlockingIOError:
                        continue
                    if not chunk:
                        sel.unregister(stream)
                        continue
                    total += len(chunk)
                    if total > cap:
                        raise JMRIError(ErrorCode.BACKEND_POLICY_VIOLATION, "output_limit")
                    if key.data == "out":
                        output.extend(chunk)
        remaining = deadline - time.monotonic()
        try:
            code = proc.wait(timeout=max(0.0, remaining))
        except subprocess.TimeoutExpired:
            raise JMRIError(ErrorCode.BACKEND_TIMEOUT, "timeout") from None
        if code != 0:
            raise JMRIError(ErrorCode.BACKEND_UNAVAILABLE, "nonzero_exit")
        return bytes(output), total
    finally:
        _kill(proc)
        sel.close()
        for stream in (proc.stdin, proc.stdout, proc.stderr):
            if stream is not None and not stream.closed:
                stream.close()


def decode_backend_output(data: bytes) -> BackendResponse:
    obj = strict_json_loads(data)
    if not isinstance(obj, dict) or type(obj.get("v")) is not int or obj.get("v") != 1:
        raise JMRIError(ErrorCode.INDEX_ERROR, "invalid_response")
    if obj.get("ok") is False:
        if set(obj) - {"v", "ok", "code", "detail", "message", "_meta"}:
            raise JMRIError(ErrorCode.INDEX_ERROR, "invalid_response")
        code = obj.get("code")
        if not isinstance(code, str) or code not in BACKEND_ERROR_CODES:
            raise JMRIError(ErrorCode.INDEX_ERROR, "invalid_response")
        raise JMRIError(ErrorCode(code), "backend_error")
    if obj.get("ok") is not True or "result" not in obj:
        raise JMRIError(ErrorCode.INDEX_ERROR, "invalid_response")
    if set(obj) - {"v", "ok", "result", "truncated", "_meta", "raw_bytes"}:
        raise JMRIError(ErrorCode.INDEX_ERROR, "invalid_response")
    truncated = obj.get("truncated", False)
    if not isinstance(truncated, bool):
        raise JMRIError(ErrorCode.INDEX_ERROR, "invalid_response")
    return BackendResponse(result=obj["result"], truncated=truncated)


class SidecarRunner:
    def __init__(
        self,
        spec: SidecarSpec,
        *,
        policy: CallerPolicy | None = None,
        audit: AuditSink | None = None,
    ):
        self.spec = spec
        self.policy = CallerPolicy() if policy is None else policy
        self._audit = audit
        self._events: list[Mapping[str, Any]] = []
        self._quarantined = False
        self._quarantine_lock = threading.Lock()

    @property
    def quarantined(self) -> bool:
        with self._quarantine_lock:
            return self._quarantined

    @property
    def audit_events(self) -> tuple[Mapping[str, Any], ...]:
        return tuple(self._events)

    def _emit(self, operation: str, status: str, error: JMRIError | None,
              output_bytes: int = 0, truncated: bool = False) -> None:
        backend = getattr(self.spec, "backend_id", None)
        event = MappingProxyType(
            {
                "event": "sidecar_call",
                "backend_id": backend if isinstance(backend, str) and BACKEND_ID.fullmatch(backend) else None,
                "operation": operation,
                "status": status,
                "error_code": error.code.value if error else None,
                "reason": error.reason if error else None,
                "output_bytes": output_bytes,
                "truncated": truncated,
            }
        )
        self._events.append(event)
        if self._audit is not None:
            try:
                self._audit(event)
            except Exception:
                raise JMRIError(ErrorCode.BACKEND_UNAVAILABLE, "audit_error") from None

    def execute(self, operation: str, params: Mapping[str, Any] | None = None) -> BackendResponse:
        safe_op = "unknown"
        try:
            safe_op = normalize_operation(operation)
            request = parse_request(safe_op, params)
            if not isinstance(self.policy, CallerPolicy):
                raise JMRIError(ErrorCode.LICENSE_SCOPE_DENIED, "license_denied")
            self.policy.enforce(
                getattr(self.spec, "license_tag", None),
                getattr(self.spec, "backend_id", None),
            )
            self._check_quarantine()
            validate_spec(self.spec)
            payload = canonical_json({"v": 1, "op": safe_op, **request.to_dict()}) + b"\n"
            monitor = EgressMonitor()
            try:
                cmd = build_command(self.spec, monitor)
                failure = None
                try:
                    output, total = _exchange(
                        cmd,
                        build_environment(self.spec),
                        payload,
                        float(self.spec.timeout_sec),
                        self.spec.max_output_bytes,
                        monitor,
                    )
                except Exception as exc:
                    failure = exc
                try:
                    monitor.finish()
                except JMRIError:
                    if monitor.attempted:
                        with self._quarantine_lock:
                            self._quarantined = True
                        raise
                    if failure is None:
                        raise
                if failure is not None:
                    raise failure
            finally:
                monitor.close()
            self._check_quarantine()
            response = decode_backend_output(output)
            truncated = response.truncated
            if isinstance(response.result, dict) and "truncated" in response.result:
                nested = response.result["truncated"]
                if not isinstance(nested, bool):
                    raise JMRIError(ErrorCode.INDEX_ERROR, "invalid_response")
                truncated = truncated or nested
        except JMRIError as exc:
            self._emit(safe_op, "error", exc)
            raise
        except Exception:
            err = JMRIError(ErrorCode.INDEX_ERROR, "backend_error")
            self._emit(safe_op, "error", err)
            raise err from None
        response = replace(response, truncated=truncated)
        self._emit(safe_op, "ok", None, total, truncated)
        return response

    def _check_quarantine(self) -> None:
        if self.quarantined:
            raise JMRIError(ErrorCode.BACKEND_POLICY_VIOLATION, "backend_quarantined")

    def run(self, operation: str, params: Mapping[str, Any] | None = None) -> dict[str, Any]:
        """Return a structured envelope for either success or failure."""
        try:
            response = self.execute(operation, params)
            return Response(
                meta=Meta(tokens_saved=0, total_tokens_saved=0),
                result=response.result,
                truncated=response.truncated,
            ).to_dict()
        except JMRIError as exc:
            return error_response(exc)
        except Exception:
            return error_response(JMRIError(ErrorCode.INDEX_ERROR, "backend_error"))
