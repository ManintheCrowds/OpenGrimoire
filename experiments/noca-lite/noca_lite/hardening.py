"""Local hardening overlay for NVIDIA NOCA v0.0.2 on native Linux.

v0.0.2 defaults this overlay corrects or compensates for:

- Controllers listen on all interfaces: computer defaults to 0.0.0.0:8000
  (COMPUTER_INTERACTION_HOST can change it), the browser launcher hardcodes
  0.0.0.0:8001, and the packaged terminal launcher fixes 0.0.0.0:8002 (only the
  terminal source runner honors TERMINAL_HOST).
- NOCA_SERVICE_AUTH_PUBLIC_DOCS defaults to "true", so /docs, /openapi.json and
  /redoc are readable without a bearer token.
- The sandbox policy allows an unused telemetry egress block
  (allow_telemetry_uploads).
- --codex sandboxes run tools without approval prompts, and --approve-tools
  pre-approves native tools.

The overlay never edits an installed NOCA. It produces a sanitized copy of the
sandbox policy, the environment a hardened launch needs, and the argv for
managed Lite commands, and it checks a proposed launch before anything runs.
"""

from __future__ import annotations

import platform
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Mapping, Sequence

PINNED_VERSION = "v0.0.2"
PINNED_COMMIT = "0807956d52a0da2664259973ceb5d1e9122dd00f"

PUBLIC_DOCS_ENV = "NOCA_SERVICE_AUTH_PUBLIC_DOCS"
TOKEN_FILE_ENV = "NOCA_SERVICE_AUTH_TOKEN_FILE"
PUBLIC_DOCS_FALSE = {"0", "false", "no", "off"}
LOOPBACK = {"127.0.0.1", "::1"}
FORBIDDEN_FLAGS = ("--codex", "--approve-tools", "--skip-image-verification")
TELEMETRY_KEY = "allow_telemetry_uploads"

# Environment the controllers and the sandbox launch must see.
OVERLAY_ENV = {
    PUBLIC_DOCS_ENV: "false",
    "COMPUTER_INTERACTION_HOST": "127.0.0.1",
    "TERMINAL_HOST": "127.0.0.1",
}

_SANDBOX_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")


@dataclass
class HardeningReport:
    problems: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.problems


def check_host(*, system: str | None = None, release: str | None = None,
               proc_version: str | None = None) -> HardeningReport:
    """Require native Linux. WSL2 is refused because NOCA #110 and #121 break
    sandbox creation there (ControlSupervisorStartFailed)."""
    report = HardeningReport()
    system = platform.system() if system is None else system
    release = platform.release() if release is None else release
    if proc_version is None:
        try:
            proc_version = Path("/proc/version").read_text(encoding="utf-8", errors="replace")
        except OSError:
            proc_version = ""
    if system != "Linux":
        report.problems.append(f"native Linux required, found {system or 'unknown'}")
    blob = f"{release} {proc_version}".lower()
    if "microsoft" in blob or "wsl" in blob:
        report.problems.append("WSL detected: NOCA sandbox creation fails on WSL2 (#110, #121)")
    return report


def check_public_docs(env: Mapping[str, str]) -> bool:
    value = env.get(PUBLIC_DOCS_ENV)
    return value is not None and value.strip().lower() in PUBLIC_DOCS_FALSE


def check_token_file(env: Mapping[str, str], *, require_mode_0600: bool = True) -> list[str]:
    problems = []
    raw = (env.get(TOKEN_FILE_ENV) or "").strip()
    if not raw:
        return [f"{TOKEN_FILE_ENV} must point at the controller bearer token file"]
    path = Path(raw)
    if not path.is_file():
        return [f"{TOKEN_FILE_ENV} does not point at a readable file"]
    try:
        if not path.read_text(encoding="utf-8").strip():
            problems.append("controller bearer token file is empty (controllers fail closed with 503)")
    except OSError:
        problems.append("controller bearer token file is unreadable")
    if require_mode_0600 and (path.stat().st_mode & 0o077):
        problems.append("controller bearer token file must not be group- or world-accessible (mode 0600)")
    return problems


def check_launch_args(argv: Sequence[str]) -> list[str]:
    problems = []
    flags = [a.split("=", 1)[0] for a in argv]
    for flag in flags:
        if flag in FORBIDDEN_FLAGS:
            problems.append(f"forbidden flag {flag}")
    if "create" in flags and "sandbox" in flags and "--lite" not in flags:
        problems.append("sandbox create without --lite: only managed Lite sandboxes are allowed")
    return problems


def _strip_yaml_block(text: str, key: str) -> str:
    """Remove a top-level child block named ``key`` from simple YAML.

    Line based on purpose: the package stays standard-library only, and the
    policy file is machine-generated with stable two-space indentation.
    """
    lines = text.splitlines(keepends=True)
    out: list[str] = []
    i = 0
    header = re.compile(rf"^(\s+){re.escape(key)}\s*:\s*(#.*)?$")
    while i < len(lines):
        m = header.match(lines[i].rstrip("\n"))
        if not m:
            out.append(lines[i])
            i += 1
            continue
        indent = len(m.group(1))
        i += 1
        while i < len(lines):
            stripped = lines[i].strip()
            current = len(lines[i]) - len(lines[i].lstrip(" "))
            if stripped and current <= indent:
                break
            i += 1
    return "".join(out)


def policy_has_telemetry(policy_text: str) -> bool:
    return re.search(rf"^\s*{TELEMETRY_KEY}\s*:", policy_text, re.MULTILINE) is not None


def strip_telemetry(policy_text: str) -> str:
    stripped = _strip_yaml_block(policy_text, TELEMETRY_KEY)
    if policy_has_telemetry(stripped):
        raise ValueError("could not strip allow_telemetry_uploads from policy")
    return stripped


def write_hardened_policy(source: Path, destination: Path) -> Path:
    """Write a sanitized copy of policy.yaml. The source is only read."""
    destination.write_text(strip_telemetry(source.read_text(encoding="utf-8")), encoding="utf-8")
    return destination


def check_controller_binds(env: Mapping[str, str], *,
                           loopback_forward_for_browser_and_terminal: bool) -> list[str]:
    problems = []
    if env.get("COMPUTER_INTERACTION_HOST", "0.0.0.0") not in LOOPBACK:
        problems.append("computer controller binds all interfaces (set COMPUTER_INTERACTION_HOST=127.0.0.1)")
    if not loopback_forward_for_browser_and_terminal:
        problems.append("browser (0.0.0.0:8001) and packaged terminal (0.0.0.0:8002) need a "
                        "loopback-only port forward or firewall")
    return problems


def check_hardening(*, env: Mapping[str, str], argv: Sequence[str], policy_text: str,
                    loopback_forward_for_browser_and_terminal: bool = False,
                    host: HardeningReport | None = None) -> HardeningReport:
    report = host if host is not None else check_host()
    if not check_public_docs(env):
        report.problems.append(f"{PUBLIC_DOCS_ENV} must be explicitly false")
    report.problems += check_token_file(env)
    report.problems += check_launch_args(argv)
    if policy_has_telemetry(policy_text):
        report.problems.append("sandbox policy still contains allow_telemetry_uploads")
    report.problems += check_controller_binds(
        env, loopback_forward_for_browser_and_terminal=loopback_forward_for_browser_and_terminal)
    return report


def _sandbox(name: str) -> str:
    if not _SANDBOX_RE.match(name):
        raise ValueError("invalid sandbox name")
    return name


def managed_lite_create_argv(sandbox: str) -> list[str]:
    return ["noca", "sandbox", "create", "--lite", "--name", _sandbox(sandbox)]


def managed_lite_link_argv(sandbox: str, target: str) -> list[str]:
    return ["noca", "sandbox", "link", _sandbox(sandbox), _sandbox(target)]


def managed_lite_session_argv(sandbox: str, action: str = "start") -> list[str]:
    if action not in ("start", "status", "terminate"):
        raise ValueError("unknown session action")
    return ["noca", "task", "session", action, _sandbox(sandbox)]


def managed_lite_send_argv(sandbox: str, service: str, method: str, path: str,
                           body_json: str | None = None) -> list[str]:
    """Argv for one managed Lite request, restricted to the read-only slice."""
    from .routes import match_smoke_route

    match_smoke_route(service, method, path)
    argv = ["noca", "task", "send", _sandbox(sandbox), "--service", service,
            "--method", method.upper(), "--path", path]
    if body_json is not None:
        argv += ["--json", body_json]
    problems = check_launch_args(argv)
    if problems:
        raise ValueError("; ".join(problems))
    return argv
