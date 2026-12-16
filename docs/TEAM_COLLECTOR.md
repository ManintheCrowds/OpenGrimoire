# Team status collector (schema_version 1)

OpenGrimoire keeps an append-only record of agent status so a dashboard can show one row per
agent, a team graph and the full history. Piece 1 of the team integration covered roster and
activity. Piece 3 adds handoffs, which become the graph edges. Routine runs and approvals come in
later pieces.

## Endpoints

| Route | Method | Gate | Purpose |
| --- | --- | --- | --- |
| `/api/team/v1/status` | POST | alignment write gate: `x-alignment-context-key` (503 when `ALIGNMENT_CONTEXT_API_SECRET` is unset) | Append one status record |
| `/api/team/v1/handoffs` | POST | alignment write gate (same as status) | Append one handoff record (piece 3) |
| `/api/team/v1/state` | GET | brain-map read gate: `x-brain-map-key`, operator session, or the dashboard read key `x-dashboard-read-key` (503 when `BRAIN_MAP_SECRET` is unset) | Latest record per agent |
| `/api/team/v1/graph` | GET | brain-map read gate | Nodes (one per agent) and edges (from handoffs) |
| `/api/team/v1/history` | GET | brain-map read gate | Append-only records, newest first |

Keys are read from headers only, never from the query string. The optional GET-only dashboard read
key (`OPENGRIMOIRE_DASHBOARD_READ_KEY`, header `x-dashboard-read-key`) works on the three GET
routes above. `POST /api/team/v1/status` and `POST /api/team/v1/handoffs` answer 403 to it, even
alongside the write key, and it
never counts as an operator session. Per-bot write keys do not exist yet; see Known gaps.

## Record (POST body)

| Field | Type | Notes |
| --- | --- | --- |
| `schema_version` | `1` | Optional; any other value is rejected |
| `agent_id` | string | Required. Lowercase slug or UUID: `^[a-z0-9][a-z0-9-]{0,63}$`. A canonical lowercase 8-4-4-4-12 hex UUID (whole string) skips the high-entropy check; every other `agent_id` and every free-text field gets it. Uppercase, braces, `urn:uuid:` and dashless forms are not accepted as UUIDs |
| `name` | string | Required display label, free text rules apply |
| `topic` | string or null | Free text |
| `task` | string or null | Free text |
| `state` | `working`, `waiting`, `blocked`, `idle` or null | |
| `blocker` | string or null | Free text |
| `waiting_on_andre` | `{ "flag": boolean, "ask": string or null }` or null | `ask` is free text |
| `last_activity_at` | ISO 8601 with offset, or null | `Z` or `±hh:mm` required; stored as UTC |

The server adds `id`, `seq`, `source` and `updated_at` (receive time). Unknown fields are rejected.

### Rules the server enforces

- **`source` is server-set.** The route decides it from a fixed map (`/api/team/v1/status` is
  `manual`; `routine` is reserved for a later routine-runner route). A body containing `source`
  is rejected with `source_not_allowed`.
- **No approvals yet.** `resolved_by_andre_at` anywhere in the body is rejected with
  `field_not_allowed`, and the attempt is logged as one JSON line with the class only.
- **Free text** (`name`, `topic`, `task`, `blocker`, `waiting_on_andre.ask`): at most 80
  characters, one line, no invisible format characters (`\p{Cf}`: zero-width, bidi overrides,
  soft hyphen), and no email addresses, IP addresses (IPv4, IPv6, decimal, hex), URLs with a host
  or a `javascript:`/`vbscript:`/`data:`/`file:` URI, hostnames, paths (POSIX, Windows such as
  `C:\Users\...`, UNC, `~/`, `~user/`, `$HOME/`, `%USERPROFILE%`, `../`, `home/<name>`),
  credential prefixes or high-entropy tokens. Every scanner checks the raw text, its NFKC form
  (fullwidth `＠` and `．`) and a fold of Cyrillic and Greek look-alikes and `[at]`/`[dot]`.
  Any dotted name ending in letters counts as a hostname (`acme-client.shop`, `host.example`)
  unless it ends in a common file extension such as `.ts`, `.tsx`, `.md` or `.json`. Write short
  labels such as "reviewing topic-one", never message bodies or client names. The scanners can't
  recognise a client name, so that part is on the writer.
- **agent_id** must match `^[a-z0-9][a-z0-9-]{0,63}$` and also passes the same scanners plus a
  hyphenated-IPv4 check (`ip-10-0-0-1`), so it can't carry an IP or a token.
- **Append-only.** There is no update or delete route, the repository has no update or delete
  function, and SQLite triggers abort any `UPDATE` or `DELETE` on `team_status_records`. The
  current row for an agent is its latest record.

### Errors

Every error body is `{ "error": "<class>", "field": "<field name>" }` (field when known). The
value is never echoed and no exception text is returned. Classes: `invalid_json`,
`body_too_large` (413, over 4 KiB), `invalid_body`, `unknown_field`, `source_not_allowed`,
`field_not_allowed`, `missing_field`, `invalid_type`, `invalid_agent_id`, `invalid_state`,
`invalid_timestamp`, `field_too_long`, `invalid_characters`, `contains_email`, `contains_ip`,
`contains_url`, `contains_hostname`, `contains_path`, `contains_secret`, `invalid_pagination`,
`storage_error` (500). The handoffs route adds `invalid_kind` and `same_agent` (both 400).

## Responses

`GET /api/team/v1/state` (placeholder data):

```json
{
  "schema_version": 1,
  "generated_at": "2026-12-03T06:40:00.000Z",
  "agents": [
    {
      "agent_id": "agent-alpha",
      "name": "agent-alpha",
      "topic": "topic-one",
      "task": "drafting topic-one",
      "state": "working",
      "blocker": null,
      "waiting_on_andre": { "flag": false, "ask": null },
      "last_activity_at": "2026-12-03T06:15:00.000Z",
      "updated_at": "2026-12-03T06:39:58.120Z",
      "source": "manual",
      "source_missing": null
    },
    {
      "agent_id": "agent-gamma",
      "name": "agent-gamma",
      "topic": null,
      "task": null,
      "state": "idle",
      "blocker": null,
      "waiting_on_andre": null,
      "last_activity_at": null,
      "updated_at": "2026-12-03T06:39:58.140Z",
      "source": "manual",
      "source_missing": {
        "topic": "not_reported",
        "task": "not_reported",
        "waiting_on_andre": "not_reported",
        "last_activity_at": "not_reported"
      }
    }
  ],
  "source_missing": null
}
```

A null value always comes with a `source_missing` reason instead of a guess: `not_reported`
(the latest record left it out) or `no_status_records` (nothing posted yet, top level).
`blocker: null` only counts as missing when `state` is `blocked`.

`GET /api/team/v1/graph`:

```json
{
  "schema_version": 1,
  "generated_at": "2026-12-03T06:40:00.000Z",
  "nodes": [
    { "id": "agent-alpha", "label": "agent-alpha", "type": "agent", "state": "working" }
  ],
  "edges": [
    {
      "source": "agent-alpha",
      "target": "agent-beta",
      "type": "brief",
      "count": 2,
      "last_at": "2026-12-03T06:20:00.000Z"
    },
    {
      "source": "agent-gamma",
      "target": "agent-alpha",
      "type": "report",
      "count": 1,
      "last_at": "2026-12-03T07:05:00.000Z"
    }
  ],
  "source_missing": null
}
```

Edges are built from handoff records, one edge per distinct (`from_agent_id`, `to_agent_id`,
`kind`): `source` is the sender, `target` the receiver, `type` the kind, `count` how many handoffs
of that kind went that way, and `last_at` the latest handoff time (`at`, not receive time). Edges
are sorted by source, target, then kind. Labels are stored but not returned in the graph. With no
handoffs, `edges` is `[]` and `source_missing.edges` is `no_handoff_records`.

Nodes: every agent with a status record is a node (`label` = name), in the same order as
`/state`. An agent that appears only as a handoff endpoint is added after them, sorted by
`agent_id`, as `{ "id": <agent_id>, "label": <agent_id>, "type": "agent", "state": null,
"source_missing": { "status": "no_status_record" } }`, so every edge endpoint is a node and a
missing status is never guessed. If there are no nodes at all, `source_missing.nodes` is
`no_status_records`.

`GET /api/team/v1/history?limit=50&cursor=<next_cursor>&agent_id=<id>` returns
`{ schema_version, generated_at, records: [...], next_cursor }`, newest first. Each record has the
POST fields plus `id`, `seq`, `schema_version`, `source` and `updated_at`. `next_cursor` is null
on the last page.

All read responses send `Cache-Control: private, no-store`.

## Handoffs (piece 3)

`POST /api/team/v1/handoffs` appends one handoff: metadata about one agent passing work to
another. It never stores message text; there is no field for it.

| Field | Type | Notes |
| --- | --- | --- |
| `schema_version` | `1` | Optional; any other value is rejected |
| `from_agent_id` | string | Required. Same rule and scanners as status `agent_id` |
| `to_agent_id` | string | Required. Same rule; must differ from `from_agent_id` (`same_agent`) |
| `kind` | `brief`, `review`, `build`, `security`, `report` or `other` | Required (`invalid_kind` otherwise) |
| `at` | ISO 8601 with offset | Required. `Z` or `±hh:mm`; stored as UTC |
| `label` | string or null | Optional short label; the same free-text rules as status (80 characters, one line, scanners) |

Unknown fields (including `message`, `text` or `note`) are rejected with `unknown_field`. `source`
in the body is `source_not_allowed`, and `resolved_by_andre_at` is `field_not_allowed`. The body
is capped at 4 KiB (413 `body_too_large`). The server adds `id`, `seq`, `schema_version`, `source`
(`manual`) and `received_at`, and answers 201 with `{ schema_version, record }`.

Handoffs are append-only like status: no update or delete route, the repository exports only
append and list functions, and SQLite triggers abort `UPDATE`, `DELETE` and `REPLACE` on
`team_handoff_records`.

```bash
curl -s -X POST http://127.0.0.1:3001/api/team/v1/handoffs \
  -H "content-type: application/json" -H "x-alignment-context-key: $ALIGNMENT_CONTEXT_API_SECRET" \
  -d '{"from_agent_id":"agent-alpha","to_agent_id":"agent-beta","kind":"brief","at":"2026-12-03T00:20:00-06:00","label":"topic-one brief"}'
```

## Box-side collector

`scripts/team-collector.mjs` reads one local JSON file and POSTs each agent entry to
`/api/team/v1/status` over loopback. An input file may also carry a `handoffs` array, which is
POSTed entry by entry to `/api/team/v1/handoffs` after the agents (with the same loopback check,
key and fail-closed behaviour). It reads nothing else; in particular it never reads agent
transcripts. Whatever writes the input file owns keeping it to short labels.

```bash
# Server (loopback by default)
export ALIGNMENT_CONTEXT_API_SECRET=...   # write key, same value the server uses
export BRAIN_MAP_SECRET=...               # read key
npm run dev                               # http://127.0.0.1:3001

# Validate the file without sending
node scripts/team-collector.mjs --input docs/examples/team-status.example.json --dry-run

# Send
node scripts/team-collector.mjs --input docs/examples/team-status.example.json

# Handoffs (or a file with both "agents" and "handoffs")
node scripts/team-collector.mjs --input docs/examples/team-handoffs.example.json --dry-run
node scripts/team-collector.mjs --input docs/examples/team-handoffs.example.json
```

- `OPENGRIMOIRE_BASE_URL` defaults to `http://127.0.0.1:3001`. Only `127.0.0.0/8`, `::1` and
  `localhost` are accepted; anything else exits 2 before sending.
- The key comes from `ALIGNMENT_CONTEXT_API_SECRET` and is never printed.
- Output is one line per entry (`agent-alpha -> 201`, or the status and error class), then a
  summary. Exit 0 when every record was accepted, 1 when any was rejected, 2 for usage, input or
  configuration errors.

Input shape: `{ "schema_version": 1, "agents": [ <record>, ... ] }`, at most 200 entries. See
[docs/examples/team-status.example.json](examples/team-status.example.json) (placeholder data).
Handoffs: `{ "schema_version": 1, "handoffs": [ <handoff>, ... ] }`, at most 200; `agents` is
optional when `handoffs` is present. See
[docs/examples/team-handoffs.example.json](examples/team-handoffs.example.json). Output lines for
handoffs read `handoff <from>-><to> -> <status>`.

### Loopback check

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/api/team/v1/state            # 401
curl -s -H "x-brain-map-key: $BRAIN_MAP_SECRET" http://127.0.0.1:3001/api/team/v1/state     # 200 JSON
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:3001/api/team/v1/status   # 401
```

## Known gaps

- **Per-bot write keys.** Writes use the shared alignment key. One write key per bot, with the
  writer bound to the key, comes later. Until then any write-key holder can post as any
  `agent_id`. (The GET-only dashboard read key exists; see Routes.)
- **Handoffs are self-reported.** Any write-key holder can post a handoff between any two
  `agent_id`s; there is no per-bot write key yet and no check that the sender exists.
- **No handoff history route.** Handoffs are only readable as aggregated graph edges; individual
  records and labels have no read route yet.
- **Routine runs.** Only the `manual` route exists; `routine` is reserved.
- **Approvals.** `resolved_by_andre_at` and any approval flow are a later piece and are rejected
  today.
- **Retention.** History is append-only with no TTL; records are small, but growth is unbounded
  until a retention decision is made.
- **Rate limiting.** The team routes have no rate limit (same as the other key gates).
