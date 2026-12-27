# OpenGrimoire — agent and harness integration paths

**Single entry (operators + agents):** [AGENT_INTEGRATION.md](../AGENT_INTEGRATION.md) — base URL, headers, CLI, brain-map policy.

**Purpose:** Recommended stack for **action parity** without inventing parallel business layers. First-party MCP, when used, is a **thin stdio wrapper** over the same HTTP routes.

**Normative contract:** [ARCHITECTURE_REST_CONTRACT.md](../ARCHITECTURE_REST_CONTRACT.md).

---

## Primary: HTTP + thin CLI

- **Alignment context:** Full list/create/patch/delete via [ALIGNMENT_CONTEXT_API.md](./ALIGNMENT_CONTEXT_API.md) and [`scripts/alignment-context-cli.mjs`](../../scripts/alignment-context-cli.mjs) (`list`, `create`, `patch`, `delete`).
- **Intent ledger read model:** `GET /api/intent-ledger` and `GET /api/intent-ledger/:attendeeId` for merged Sync Session + clarification + alignment records (see [INTENT_LEDGER_API.md](./INTENT_LEDGER_API.md)).
- **Brain-map graph:** `GET /api/brain-map/graph` for the JSON document consumed by the viewer.
- **Harness profiles:** CRUD + selection surface under `/api/harness-profiles*` plus OpenHarness bundle endpoint (`/api/harness-profiles/openharness`); behavior mapping guide in [HARNESS_PROFILE_ALIGNMENT.md](./HARNESS_PROFILE_ALIGNMENT.md).

Set `OPENGRIMOIRE_BASE_URL` to your app origin (local dev defaults to port **3001** — see README). Set `ALIGNMENT_CONTEXT_API_SECRET` when the server enforces `x-alignment-context-key`.

---

## Browser automation (UI-only paths)

Where there is no stable API for a user action, use **Playwright** (CI truth), **Maestro** (optional YAML smoke), or generic browser MCP — see [e2e/maestro/README.md](../../e2e/maestro/README.md) and sibling harness [MiscRepos `docs/Agent-Native-Testing.md`](../../../MiscRepos/docs/Agent-Native-Testing.md) (assumes **OpenGrimoire** and **MiscRepos** are sibling folders under the same parent, e.g. `GitHub/`).

---

## Thin MCP over REST

[`scripts/mcp-opengrimoire/server.mjs`](../../scripts/mcp-opengrimoire/server.mjs) (`npm run mcp:opengrimoire`) is a stdio MCP server whose tools map 1:1 to existing HTTP methods. It does **not** add orchestration, a shadow database, or business rules beyond request shaping.

| Tool | HTTP |
|------|------|
| `alignment_context_list` | `GET /api/alignment-context` |
| `alignment_context_create` | `POST /api/alignment-context` |
| `alignment_context_patch` | `PATCH /api/alignment-context/:id` |
| `alignment_context_delete` | `DELETE /api/alignment-context/:id` |
| `brain_map_graph_get` | `GET /api/brain-map/graph` |
| `clarification_requests_list` | `GET /api/clarification-requests` |
| `clarification_requests_get` | `GET /api/clarification-requests/:id` |
| `clarification_requests_create` | `POST /api/clarification-requests` |
| `clarification_requests_patch` | `PATCH /api/clarification-requests/:id` |
| `bots_list` | `GET /api/bots` |
| `bots_get` | `GET /api/bots/:id` |
| `bots_heartbeat` | `POST /api/bots/heartbeat` |

Pass through the same headers as the HTTP routes (`x-alignment-context-key`, `x-brain-map-key`, and `x-clarification-queue-key` when `CLARIFICATION_QUEUE_API_SECRET` is set). Secrets come from the environment. Default origin is `http://127.0.0.1:3001`; non-loopback hosts require `OPENGRIMOIRE_MCP_ALLOW_REMOTE=1`, and URLs with embedded credentials are refused.

Usage, env vars, and the loopback policy: [`scripts/mcp-opengrimoire/README.md`](../../scripts/mcp-opengrimoire/README.md). Workspace-wide MCP inventory: [MiscRepos `.cursor/docs/MCP_CAPABILITY_MAP.md`](../../../MiscRepos/.cursor/docs/MCP_CAPABILITY_MAP.md).

Scoring note: product branding on a tool is **optional**; parity is measured by **REST + CLI + E2E**, not naming.
