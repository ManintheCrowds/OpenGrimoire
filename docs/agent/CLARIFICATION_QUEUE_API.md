# Clarification queue API (async agent → human)

**Purpose:** Agents publish **dynamic questions** with stable UUIDs; humans resolve them later via `/admin/clarification-queue` or `PATCH` with the same shared-secret auth as alignment context.

**Distinct from:** Sync Session (`POST /api/survey`, fixed profile wizard) — see [HITL_INTENT_SURVEY_BACKLOG.md](../HITL_INTENT_SURVEY_BACKLOG.md).

**Retries:** `POST` creates a **new** item each time (not idempotent). `GET` and idempotent `PATCH` transitions are safer to repeat. See [ADR_IDEMPOTENCY_AND_RETRY.md](./ADR_IDEMPOTENCY_AND_RETRY.md).

## Auth

Same gate as [`/api/alignment-context`](./ALIGNMENT_CONTEXT_API.md): `ALIGNMENT_CONTEXT_API_SECRET` must be set (503 otherwise, in every environment); send header `x-alignment-context-key` on every request.

## Endpoints

| Method | Path | Auth |
|--------|------|------|
| GET | `/api/clarification-requests` | Alignment API key |
| POST | `/api/clarification-requests` | Alignment API key |
| GET | `/api/clarification-requests/:id` | Alignment API key |
| PATCH | `/api/clarification-requests/:id` | Alignment API key |
| GET | `/api/admin/clarification-requests` | Operator session cookie |
| POST | `/api/admin/clarification-requests` | Operator session cookie |
| GET | `/api/admin/clarification-requests/:id` | Operator session cookie |
| PATCH | `/api/admin/clarification-requests/:id` | Operator session cookie |

## Request shapes

- **POST body:** `{ question_spec, agent_metadata?, linked_node_id? }`
- `question_spec` is a discriminated union: `kind` ∈ `single_choice` | `multi_choice` | `text` | `likert` (see Zod: `src/lib/clarification/schemas.ts`).
- **PATCH body:** `{ resolution?, status? }` — for `status: "answered"`, `resolution` is required. For `status: "superseded"`, omit `resolution`.
- **`agent_metadata.agent_id`** (optional): the asking bot, keyed by id because display names change. Same rules as team status (`isTeamAgentId`): lowercase slug or canonical lowercase UUID (`^[a-z0-9][a-z0-9-]{0,63}$`, whole-string lowercase `8-4-4-4-12` hex). Uppercase, braces, `urn:uuid:`, display names, hyphenated IPs, and high-entropy non-UUID tokens are rejected. A canonical lowercase UUID is accepted.
- **`agent_metadata.advisory_only`** (optional boolean): the asking bot may label the question advisory. Omitting it is valid. A resolution is advisory either way — see the boundary below.

### Parking lot metadata (Sync Session Success)

When an agent parks a question that was **not blocking in the moment** (e.g. MiscRepos open/pending intent context for later), set:

| Field | Value | Meaning |
|-------|--------|---------|
| `agent_metadata.blocking` | `false` | Eligible for the operator **parking lot** on Sync Session Success (after handoff IDs). |
| `agent_metadata.project` | string (e.g. `MiscRepos`, `OpenGrimoire`) | Grouping label on Success; required for useful cross-project demos. |

**Blocking gaps** use `blocking: true` (or omit parking fields and treat as blocking in the full inbox). They stay on `/admin/clarification-queue` and are **excluded** from the Success parking lot (`blocking !== true` filter).

Example park POST body:

```json
{
  "question_spec": {
    "kind": "text",
    "prompt": "After Sync: confirm OR-VERIFY-1 is still Next focus?",
    "multiline": true
  },
  "agent_metadata": {
    "blocking": false,
    "project": "MiscRepos",
    "reason": "Deferred from pending_tasks; not needed mid-session"
  }
}
```

Harness helper (MiscRepos): `docs/agent/OG_CLARIFICATION_PARK.md` + `scripts/park_clarification_to_og.py`.

## DELETE policy

There is **no `DELETE`** on clarification queue routes **by design**:

- Preserves an **audit trail** of what agents asked and how humans resolved (or superseded) items.
- Reduces **destructive surface** for automation keys (alignment/clarification shared-secret pattern).

To discard a mistaken request, use **`PATCH`** with `status: "superseded"` (optional empty resolution). If a future product requires **hard delete**, scope it to **admin session only** and document an ADR; do not expose blind `DELETE` to public API keys without a separate review.

## Advisory-only boundary

An answer recorded in OpenGrimoire is **advisory**. Resolving an item in `/admin/clarification-queue` (or via `PATCH`) does **not** approve anything irreversible. Irreversible actions still need explicit approval in chat. The webhook payload always sets `advisory_only: true` so a receiver cannot treat delivery as that approval.

## Webhook (optional, fail-closed)

When **`CLARIFICATION_WEBHOOK_URL`** is set, the server **POSTs** after a successful resolve (`status` `answered` or `superseded`). `notifyClarificationResolved` is fire-and-forget so the HTTP handler stays non-blocking. `deliverClarificationWebhook` returns `{ delivered, status?, reason? }` for tests and other callers that need the outcome. Prefer **polling** `GET /api/clarification-requests/:id` when a missed delivery matters.

Delivery is **fail-closed**:

| Rule | Behavior |
|------|----------|
| URL unset or blank | No-op. Nothing is sent. |
| URL set, secret missing | Refused. Unsigned webhooks are never sent. |
| Scheme | `http:` or `https:` only. |
| Userinfo | URLs with a username or password are refused. |
| Host | The parsed hostname must be `127.0.0.1`, `localhost`, `::1`, or `[::1]`, unless **`CLARIFICATION_WEBHOOK_ALLOW_REMOTE=1`**. Other hosts (`127.0.0.2`, `localhost.`, public names) are refused. `true` does not enable remote delivery. Odd loopback spellings the URL parser canonicalizes to `127.0.0.1` (decimal, hex, octal IPv4) are delivered to that canonical URL. |
| Redirects | Not followed (`redirect: error`), so a loopback receiver cannot bounce the POST to another host. |
| Timeout | 5 seconds. Failure is a result, not a thrown exception. |
| Logs | A reason code and, on HTTP errors, the status. No secret, payload, or question text. |

### Payload

```json
{
  "event": "clarification.resolved",
  "advisory_only": true,
  "id": "<item.id>",
  "status": "answered",
  "resolved_at": "<item.resolved_at>",
  "agent_id": "<item.agent_metadata.agent_id or null>",
  "linked_node_id": "<item.linked_node_id or null>",
  "item": {}
}
```

`item` is the stored clarification row. `advisory_only` on the envelope is always `true`, independent of `agent_metadata.advisory_only`.

### Headers

| Header | Value |
|--------|--------|
| `Content-Type` | `application/json` |
| `User-Agent` | `OpenGrimoire/1.0` |
| `X-OpenGrimoire-Event` | `clarification.resolved` |
| `X-OpenGrimoire-Timestamp` | Unix seconds |
| `X-OpenGrimoire-Signature` | `sha256=<hex>` HMAC-SHA256 of `${timestamp}.${rawBody}` using `CLARIFICATION_WEBHOOK_SECRET` |

Verify with the timestamp header, not a signature of the body alone. Reject the request when the timestamp is missing, non-numeric, or more than **300 seconds** from the current time (replay window). Compare the hex digest in constant time. The 3-argument verifier still accepts the older body-only signature for existing callers; pass the timestamp to require the new scheme.

## Stable IDs

Created items return `item.id` (UUID). Use in handoffs and harness state as:

`OPENGRIMOIRE_CLARIFICATION_ID=<uuid>`

See the OpenHarness repo: `docs/OPENGRIMOIRE_CLARIFICATION_BRIDGE.md` (handoff and poll conventions).
