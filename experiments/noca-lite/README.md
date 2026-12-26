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

## Per-task route allowlists

`noca_lite/task_allowlist.py` lets each task or workflow declare the minimal
set of routes it needs, instead of relying on the 69-route global table. The
read-only smoke slice declares only its three routes (`SMOKE_TASK_ALLOWLIST`):
`terminal /status`, `browser /state/get_page_content`, `computer /screenshot/`.

A gate built with `SafetyGate(task_allowlist=..., require_task_allowlist=True)`
checks the declaration before anything else:

- A call outside the task's declaration is hard-denied with
  `outside_task_allowlist`, even if the global table would allow it or ask for
  approval. No approval can unlock it.
- A declaration can only narrow. Inside it, the global policy still applies:
  the three smoke routes are `allow`, other read-only routes are
  `require_approval`, and mutating routes are `deny`. Declaring an unknown
  route fails when the allowlist is built.
- An empty declaration denies every call (`task_allowlist_empty`), and so does
  a missing one when task gating is required (`task_allowlist_missing`).
- Calls are matched with the same path rules as the route table, so trailing
  slashes, `..`, encoded characters, queries, doubled slashes, and method or
  service mismatches do not slip past the declaration.

A gate built without a task allowlist keeps the original slice behaviour.

## Deterministic transaction gate

`noca_lite/workflow.py` gates whole transactions, not just single calls. A
`Workflow` declares its states, the routes allowed in each state (a subset of
the task allowlist), the allowed transitions, and stop conditions. A model or
worker can only propose one step at a time; `TransactionRunner` decides in
code whether the step may run and where the transaction goes next.

The smoke slice runs as `START -> STATUS_READ -> PAGE_READ -> COMPLETED`, with
one route per state and at most three steps.

- A route that the task allowlist permits but the current state does not is
  denied (`route_not_allowed_in_state`). So is a route allowed in the state
  with no transition (`illegal_transition`), and a forbidden route sequence
  (`forbidden_sequence`).
- Exceeding `max_steps`, or reaching `max_failures_per_state` failed attempts
  in one state, aborts the transaction.
- `COMPLETED`, `DENIED` and `ABORTED` are terminal. Later steps are denied
  with `transaction_terminal` and nothing is sent.
- Every proposal, gate verdict, outcome and transition is written to the
  transaction log with route names, states and reasons only. Request bodies,
  parameters, responses and tokens are never logged.

This catches runs where every call is allowed on its own but the order is
not: for example, status then screenshot then page content. Each call passes
the task gate, but the screenshot is not allowed in `STATUS_READ`, so the
transaction is denied and stops.

`run_smoke_transaction()` runs the smoke slice through both gates.
`run_smoke()` does the same when its dispatcher's gate enforces the smoke
task allowlist, and keeps the original per-call behaviour otherwise.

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
