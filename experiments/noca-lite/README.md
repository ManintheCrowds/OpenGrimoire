# NOCA Lite read-only smoke trial

Offline trial of a hardened OpenGrimoire client for
[NVIDIA NOCA](https://github.com/NVIDIA/NOCA) **v0.0.2** (commit `0807956d`)
**Lite mode**. Lite mode sends requests straight to a target machine's computer,
browser and terminal controllers, with no model in the loop.

This directory does not change the app, and nothing here installs or runs NOCA.

## Decisions this follows

1. The trial lives in `experiments/noca-lite/`, next to `experiments/fastmcp-skills/`.
2. The target transport is a **managed Lite sandbox on native Linux**.
3. NOCA is pinned to **v0.0.2** with a local hardening overlay.
4. The first slice is **read-only smoke only**.

## Scope of this slice

Only three routes can be sent. Every other Lite route is refused before the
safety gate or any transport sees it, including other read-only routes and all
mutating routes.

| Service | Method | Path | Route name |
| --- | --- | --- | --- |
| terminal | GET | `/status` | `terminal.server_status` |
| browser | POST | `/state/get_page_content` | `browser.page_content` |
| computer | GET | `/screenshot/` | `computer.screenshot` |

Deferred to later PRs: mutating actions (terminal commands and file writes,
browser navigation and interaction, desktop input) and the host-approved MCP
relay bridge for other MCP servers.

## Native Linux requirement

Managed Lite sandboxes run inside OpenShell. On WSL2, sandbox creation fails
with `ControlSupervisorStartFailed` (upstream issues #110 and #121; #121 also
affects `noca sandbox create --lite`). `hardening.check_host()` refuses WSL and
any non-Linux host. Do not work around those failures with
`--skip-image-verification`; the overlay rejects that flag too.

## Hardening overlay for v0.0.2

`noca_lite/hardening.py` checks a proposed launch and prepares overlay files.
It never edits an installed NOCA.

- **Loopback only.** `OVERLAY_ENV` sets `COMPUTER_INTERACTION_HOST=127.0.0.1`
  and `TERMINAL_HOST=127.0.0.1`. The browser launcher always binds
  `0.0.0.0:8001`, and the packaged terminal launcher fixes `0.0.0.0:8002`, so
  those two ports must be exposed only through a loopback-only port forward or
  a firewall. The HTTP client accepts only `127.0.0.1` or `::1` targets.
- **Docs closed.** `NOCA_SERVICE_AUTH_PUBLIC_DOCS=false` is required; NOCA
  defaults it to public.
- **Bearer token file.** `NOCA_SERVICE_AUTH_TOKEN_FILE` must point at a
  non-empty token file with mode `0600`. The HTTP client refuses to start
  without a token.
- **Approvals stay on.** Argv containing `--codex` or `--approve-tools` is
  rejected, and `sandbox create` must use `--lite`. Lite mode has no approval
  step of its own, so the safety gate is the approval layer.
- **Telemetry egress removed.** `strip_telemetry()` writes a copy of the
  sandbox `policy.yaml` without the `allow_telemetry_uploads` block.

## Safety gate

`noca_lite/safety_gate.py` sits in front of every controller call:

- It fails closed: only the three smoke routes get `allow`; everything else is
  `deny`.
- It records a canonical-JSON `sha256:` digest of each gated call and
  recomputes it from the exact object about to be sent. A difference blocks the
  call (`argument_mutation_detected`). This guards against argument changes
  such as upstream #148, where integer arguments changed before execution.
- It re-checks the route on the outgoing call before sending.
- Approvals are single-use, HMAC-signed, bound to the call digest and expiring.
  No route in this slice returns `require_approval`, so an approval cannot
  unlock anything here.
- Every controller response is returned as
  `{"trust": "untrusted", "notice": ..., "source": ..., "status_code": ..., "body": ...}`.
  Screenshots, page text and terminal output are data, never instructions.

## Managed Lite commands

`hardening.py` builds the argv for the managed Lite flow without running it:

```text
noca sandbox create --lite --name <sandbox>
noca sandbox link <sandbox> <target>
noca task session start <sandbox>
noca task send <sandbox> --service terminal --method GET --path /status
noca task session terminate <sandbox>
```

`managed_lite_send_argv()` refuses any route outside the three smoke routes.

## Run the tests

Python 3.11 or newer. The package uses only the standard library; pytest is
needed for tests and is hash-locked in `requirements.txt`.

```bash
python3 -m venv .venv
.venv/bin/pip install --require-hashes -r requirements.txt
.venv/bin/pytest -q
```

The tests start mock controllers on `127.0.0.1` only, and an autouse fixture
fails any connection attempt to a non-loopback address.

GitHub Actions runs this suite from the `noca-lite` job in
[`.github/workflows/ci.yml`](../../.github/workflows/ci.yml).
