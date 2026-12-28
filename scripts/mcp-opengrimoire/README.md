# OpenGrimoire thin stdio MCP server

This directory ships a **stdio MCP server** that wraps existing OpenGrimoire HTTP routes. It is a 1:1 request shaper: no second domain layer, no alternate persistence, and no business rules beyond input checks needed to build a safe URL.

Primary integration remains **HTTP + CLI** — see [docs/agent/INTEGRATION_PATHS.md](../../docs/agent/INTEGRATION_PATHS.md). Use this server when a host wants MCP tools instead of `fetch` / `curl`.

## Run

From the repo root, with the OpenGrimoire app already listening:

```bash
npm run mcp:opengrimoire
# equivalent: node scripts/mcp-opengrimoire/server.mjs
```

The process speaks **MCP over stdio** (JSON-RPC 2.0, newline-delimited). Stdout is reserved for JSON-RPC messages. Logs and startup failures go to stderr.

Example Cursor / host config:

```json
{
  "mcpServers": {
    "opengrimoire": {
      "command": "node",
      "args": ["scripts/mcp-opengrimoire/server.mjs"],
      "env": {
        "OPENGRIMOIRE_BASE_URL": "http://127.0.0.1:3001",
        "ALIGNMENT_CONTEXT_API_SECRET": "from-your-vault",
        "BRAIN_MAP_SECRET": "from-your-vault"
      }
    }
  }
}
```

## Environment

| Variable | Role |
|----------|------|
| `OPENGRIMOIRE_BASE_URL` | App origin. Default **`http://127.0.0.1:3001`**. |
| `OPENGRIMOIRE_MCP_ALLOW_REMOTE` | Set to **`1`** to allow a non-loopback host. Any other value keeps the fail-closed loopback guard. |
| `ALIGNMENT_CONTEXT_API_SECRET` | Sent as **`x-alignment-context-key`** on alignment routes, and on clarification routes unless a dedicated clarification secret is set. |
| `BRAIN_MAP_SECRET` | Sent as **`x-brain-map-key`** on `GET /api/brain-map/graph`. |
| `CLARIFICATION_QUEUE_API_SECRET` | Optional. When set, clarification tools send **`x-clarification-queue-key`** instead of the alignment header (matches live route auth). |

Secrets are read from the process environment only. They are never written to stdout, stderr, or tool error payloads. HTTP error bodies are redacted if they echo a configured secret.

## Loopback policy (fail closed)

- Allowed hosts by default: **`127.0.0.1`**, **`localhost`**, **`::1`** / **`[::1]`**.
- Any other host is refused unless `OPENGRIMOIRE_MCP_ALLOW_REMOTE=1`.
- URLs with an embedded username or password are **always** refused, including when remote access is enabled.
- Only `http:` and `https:` are accepted.
- Outbound `fetch` does not follow redirects, so a loopback origin cannot bounce a keyed request to another host.

If the base URL fails this check, the server writes a reason code to stderr and exits **1**.

## Path ids

Tools that take `:id` reject empty values, whitespace, `/`, `\`, `..`, `?`, and `#`, then URL-encode the id before building the request path.

## Tools (1:1 HTTP map)

| Tool | HTTP |
|------|------|
| `alignment_context_list` | `GET /api/alignment-context` (`status`, `linked_node_id`, `limit`) |
| `alignment_context_create` | `POST /api/alignment-context` |
| `alignment_context_patch` | `PATCH /api/alignment-context/:id` |
| `alignment_context_delete` | `DELETE /api/alignment-context/:id` |
| `brain_map_graph_get` | `GET /api/brain-map/graph` (`chunkSize`, `chunkIndex`) |
| `clarification_requests_list` | `GET /api/clarification-requests` (`status`, `limit`) |
| `clarification_requests_get` | `GET /api/clarification-requests/:id` |
| `clarification_requests_create` | `POST /api/clarification-requests` |
| `clarification_requests_patch` | `PATCH /api/clarification-requests/:id` |
| `bots_list` | `GET /api/bots` (`lane`, `status`, `has_pending_approvals`, `visibility`, `provenance`, `limit`, `cursor`) |
| `bots_get` | `GET /api/bots/:id` |
| `bots_heartbeat` | `POST /api/bots/heartbeat` (advisory profile only; see [BOTS_INTAKE.md](../../docs/BOTS_INTAKE.md)) |

Auth headers match the live routes in `src/app/api/`:

- Alignment: `x-alignment-context-key` ← `ALIGNMENT_CONTEXT_API_SECRET`
- Clarification: `x-alignment-context-key` by default; `x-clarification-queue-key` when `CLARIFICATION_QUEUE_API_SECRET` is set
- Brain-map graph and bot reads: `x-brain-map-key` ← `BRAIN_MAP_SECRET`

Route contracts: [ALIGNMENT_CONTEXT_API.md](../../docs/agent/ALIGNMENT_CONTEXT_API.md), [CLARIFICATION_QUEUE_API.md](../../docs/agent/CLARIFICATION_QUEUE_API.md), [AGENT_INTEGRATION.md](../../docs/AGENT_INTEGRATION.md).

## Tests

```bash
npx vitest run src/lib/mcp-opengrimoire
```

Covers the loopback guard, path-id checks, auth header pass-through, secret redaction, and a real stdio round-trip against a loopback HTTP stub.
