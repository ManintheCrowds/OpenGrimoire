<!-- SPDX-License-Identifier: MIT -->
# jMRI adapter

An experimental, standard-library-only Python core for the
[jMRI v1.0](https://github.com/jgravelle/mcp-retrieval-spec) retrieval interface.
It routes retrieval calls to separately installed backend sidecars.

This directory is licensed under the **MIT License**, the same license as the
rest of OpenGrimoire (see the repository's root [LICENSE](../../LICENSE)).
The upstream jMRI specification is Apache-2.0; this package is an independent
implementation and does not include upstream specification or backend code.

This first slice is a library. Backend plugins, a stdio MCP server, and a
deployment registry are deferred to later changes.

## Operations

| Operation | Alias | Required parameters | Optional parameters |
| --- | --- | --- | --- |
| `list_repos` | `discover` | none | none |
| `search` | | `repo`, `query` | `scope`, `kind`, `max_results` (default 10, maximum 100) |
| `retrieve` | | `repo`, `id` | `verify`, `context_lines` |
| `metadata` | | `repo` | `id` |

Every response contains either `result` or a structured `error`, plus a boolean
`truncated` flag and a top-level `_meta` object. `_meta` always includes
`tokens_saved` and `total_tokens_saved`. Errors use the standard jMRI codes
`NOT_FOUND`, `NOT_INDEXED`, `STALE_ID`, `INVALID_ID`, `INVALID_REPO`, and
`INDEX_ERROR`, with additional adapter codes for invalid requests, unavailable
backends, timeouts, policy violations, and license denials.

Discovery entries contain both pairs of identifier fields: `id` and `name`,
and `repo` and `indexed_at`. `id` always equals `repo`. Search results are
short stubs; a backend response that puts full content in a search stub is
rejected. Retrieved content is untrusted data.

`truncated` is `true` when the backend reports clipped results or when the
router clips search results to `max_results`. For example, a database sidecar
must set this flag when `max_rows` clips a query. Consumers should not treat a
truncated result as complete.

### Token accounting

The router computes savings itself:

```text
tokens_saved = max(0, (raw_file_bytes - response_bytes) // 4)
```

`raw_file_bytes` is the total size of operator-configured `baseline_paths` for
the repositories used by the call. The router reads only file sizes. If no
baseline is configured, savings are zero. Backend-reported savings and backend
`_meta` are ignored. The cumulative total is stored atomically in the ledger
file passed to `Router`, which must be in a private directory that no sidecar
can write to.

### Traceability

`Router.calls` records each call as `call_id`, `operation`, `backend_id`,
`status`, and `truncated`. A deterministic workflow can call
`Router.require_calls()` with the required operations and the call IDs from the
current step. It fails unless every required call completed successfully.
Failed or denied calls never satisfy a requirement.

## Sidecar isolation

`SidecarSpec` declares the backend ID, exact version, SHA-256 digest, argument
vector, environment allowlist, network mode, read-only mounts, resource limits,
and license tag. Before every launch, `SidecarRunner` verifies the digest of
`artifact_path` and the version recorded in `version_file`, which must be
covered by that digest. Use `artifact_sha256()` to compute the digest of a
provisioned installation.

Both supported network modes are isolated:

- `none` launches the backend with Bubblewrap and a new network namespace.
- `unshare_rn` additionally wraps Bubblewrap in `unshare -rn`.

Any other network mode is rejected. If Linux, Bubblewrap, or user namespaces
are unavailable, the call fails; there is no unisolated fallback.

The sandbox sees system files under `/usr`, the pinned installation, and the
declared corpus mounts, all read-only. Only a private `/state` directory and
`/tmp` are writable. When `require_readonly_file_mode` is set, every declared
corpus file and directory must also have no write permission bits, such as
`0444` for a SQLite database. This protects databases even if a backend opens
them for writing. The `dbhub` backend ID always requires this check.

The backend receives only allowlisted and fixed environment variables, plus
sandbox defaults. Variables that alter program loading are rejected. Known
backends receive forced offline settings: for example, `jcodemunch` always gets
`JCODEMUNCH_SHARE_SAVINGS=0`, `JCODEMUNCH_TOKENIZER_DOWNLOAD=0`,
`JCODEMUNCH_TOOL_SURFACE=full`, and a `CODE_INDEX_PATH` under `/state`.

Each call starts a fresh process. The runner enforces a wall-clock timeout,
a per-process address-space limit, and a combined stdout/stderr byte cap.
Exceeding the output cap discards the output and returns an error.

The sidecar receives one JSON object on stdin:

```json
{"v": 1, "op": "search", "repo": "local/notes", "query": "example", "max_results": 10}
```

It writes one JSON object to stdout and exits:

```json
{"v": 1, "ok": true, "result": [], "truncated": false}
```

A failure is `{"v": 1, "ok": false, "code": "NOT_FOUND"}`. Backend error
messages and details are discarded.

Audit events contain only metadata: backend and operation names, status,
error codes, fixed reason codes, byte counts, and truncation flags. They do not
contain queries, identifiers, file paths, file contents, or backend output.

## License scopes

A `LicenseTag` has `license_id`, `deployment_scope`, `commercial_allowed`, and
`notes`.

| Scope | Meaning |
| --- | --- |
| `public_ok` | The backend may be used by any caller. Only recognized permissive licenses can use this scope. |
| `personal_internal_only` | The backend may be used only by a caller explicitly configured for personal, internal use. |

The default caller policy is `public_ok`. Restricted backends are hidden from
discovery for public callers, and direct calls return `LICENSE_SCOPE_DENIED`.
A commercial caller is also denied any backend whose `commercial_allowed` is
false. The adapter never falls back to another backend or to reading raw files.

MinerU, jCodeMunch, and context-mode are known `personal_internal_only`
backends and cannot be registered as `public_ok`. Backends are installed and
configured separately; none are bundled here.

## Usage

```python
from jmri_adapter.router import Router, SidecarBackend
from jmri_adapter.sidecar import SidecarRunner

# spec is a SidecarSpec supplied by the operator's private configuration.
router = Router("/private/adapter-state/savings.json")
router.register(SidecarBackend(SidecarRunner(spec)), ["local/notes"])

print(router.list_repos())
print(router.search("local/notes", "example"))
```

Custom plugins implement the `RetrievalBackend` protocol. Only
`SidecarBackend` provides the process isolation described above; other
in-process plugins are responsible for their own isolation.

## Tests

Run from `experiments/jmri-adapter/` on Linux with Bubblewrap and util-linux
installed:

```bash
python -m pip install --require-hashes -r requirements.txt
python -m pytest -q
```

The tests use synthetic data and a stub sidecar. They do not install or contact
any retrieval backend.

## Limitations

- The memory limit applies to each process, not to the aggregate of a process
  tree. No separate CPU or process-count quota is set.
- Installation files are verified immediately before launch and mounted
  read-only. Keep installations in directories that untrusted users cannot
  modify, to avoid changes between verification and mounting.
- Audit and trace records are kept in memory for the lifetime of the router or
  runner. Supply an audit callback to persist events.

## Additional enforcement

- Executable paths must be normalized absolute paths. An executable inside the
  pinned installation must resolve to that installation or to the system
  directory `/usr`.
- Known backends must use their approved versions: qmd 2.9.0, context-mode
  2.2.25, MinerU 4.5.6, dbhub 2.7.2, and jCodeMunch 1.108.571. jCodeMunch must
  use `unshare_rn`.
- A persistent state directory must be owned by the current user and have no
  group or other permissions, for example `0700`.
- Inside the sandbox, a launcher using `/usr/bin/python3` installs a seccomp
  filter. Creating an internet or other non-local socket is denied and recorded
  by the adapter. The call then fails and that `SidecarRunner` is quarantined
  until the operator reviews it and creates a new runner. Unix-domain and
  netlink sockets remain available for local communication, and io_uring is
  disabled. This monitor supports Linux x86_64 and aarch64.
- Sidecars may report only the standard jMRI error codes and
  `INCOMPLETE_SOURCE`. Any other backend error becomes `INDEX_ERROR`.
- `retrieve` with `verify: true` requires a `content_hash` and either
  `content_verified: true` or `source_drift: true`.
- Returned identifiers must be logical identifiers, not absolute filesystem
  paths.
- The router writes its success audit event before persisting token savings.
