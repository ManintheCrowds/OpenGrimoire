# Bot profile intake (Bestiary API)

The bot profile API adds advisory profile data to the existing team roster. `bot_id` is the same
identifier as the team `agent_id`; live state remains in `team_status_records`
([TEAM_COLLECTOR.md](TEAM_COLLECTOR.md)). This API has no user interface.

## Endpoints

| Route | Method | Authentication | Result |
|---|---|---|---|
| `/api/bots/heartbeat` | POST | `x-alignment-context-key` | Append a profile snapshot |
| `/api/bots` | GET | `x-brain-map-key` or operator session | Latest profiles joined with latest team status |
| `/api/bots/:id` | GET | `x-brain-map-key` or operator session | One joined entry and the latest 20 history summaries |

The dashboard read key is not accepted on these routes. Writes require
`ALIGNMENT_CONTEXT_API_SECRET`; reads require `BRAIN_MAP_SECRET`. An unset secret returns 503.
The write key is shared, so every profile is reported by a shared key rather than by a verified
individual bot.

The server binds to loopback by default. These routes also refuse non-loopback request hosts unless
`OPENGRIMOIRE_ALLOW_NONLOOPBACK=1` (or `true`) is explicitly set. Every response, including errors,
carries `Cache-Control: private, no-store`.

## Heartbeat body

The strict contract is published in [schemas/familiar-heartbeat.v1.json](schemas/familiar-heartbeat.v1.json).
The raw body is limited to 16,384 bytes (16 KiB), checked against both `Content-Length` and the
actual bytes before JSON parsing. Larger bodies return 413 `body_too_large`.

Each heartbeat is a full snapshot. Omitted optional fields take their defaults.
`visibility` defaults to `private`; only an explicit `"public"` makes a profile eligible for
public or demo views. Profiles in the `personal` lane must remain private. A later heartbeat that
omits `visibility` stores a private snapshot.

All read endpoints are authenticated operator endpoints. An unfiltered list returns both private and
public profiles to the operator. Public or demo consumers must use `GET /api/bots?visibility=public`.
Team agents without a profile, and profiles that fail validation when read, are treated as private.

Free text passes through `scanTeamText` and additional checks for phone numbers, Social Security
numbers and payment card numbers. Identifiers are scanned as well. A failing request is rejected as
a whole; nothing is redacted and stored. Errors contain a fixed class and, optionally, a known field
name, never the submitted value. Do not send transcripts, prompts, message bodies, hostnames or
client names.

Pull requests are sent as `{ "repo": "OpenGrimoire", "number": 1 }` within the corresponding
object. The server constructs `https://github.com/ManintheCrowds/<repo>/pull/<number>`.
`sprite_ref` accepts only a local `/sprites/<set>/` directory or `sigil:<id>`. Unknown sprite
directories fall back to the lane's sigil. `pending_approvals` is display-only: the API cannot
approve, merge, close or execute anything.

## Idempotency

- A new snapshot returns 201.
- Repeating a retained `heartbeat_id` for the same bot with the same content returns 200 and the
  existing record. Reusing that key with different content returns 409 `heartbeat_conflict`.
- Without `heartbeat_id`, content identical to the bot's latest profile returns 200 and appends
  nothing.
- Replays do not refresh the server receipt time. Send a new `heartbeat_id` to record a fresh
  heartbeat with unchanged profile data.

## Reading and filtering

`GET /api/bots` accepts `lane`, `status`, `has_pending_approvals` (`true` or `false`),
`visibility` (`private` or `public`) and `provenance` (`live`, `synthetic` or `seed`).
Filters are combined with AND. Unknown, repeated or invalid filters return 400 `invalid_filter`.
The `status` filter uses `effective_status`; `status=sleeping` selects stale bots whose last team
state was idle.

Status is derived from the latest team status: `working` → `active`, `waiting` or `idle` →
`idle`, `blocked` → `blocked`, and null or missing → `offline`.
`waiting_on_andre.flag` sets the separate `needs_andre` badge.

Freshness uses the newest server `received_at` across the latest team and profile records:

| Age | Freshness |
|---|---|
| Up to 15 minutes | `fresh` |
| More than 15 minutes, up to 2 hours | `aging` |
| More than 2 hours, up to 24 hours | `stale` |
| More than 24 hours, or missing/invalid time | `offline` |

`effective_status` becomes `stale` or `offline` when the data is that old. `active_now` is true
only for active bots seen within 60 minutes. The client's `last_seen_at` is informational; a value
more than five minutes ahead of the server clock is rejected with `invalid_timestamp`.

`source_missing` describes a missing or invalid profile or a missing team status.
`source_missing_fields` explains individual null fields.

## Storage and retention

`bot_profile_records` lives in the existing SQLite WAL database and is mirrored in Drizzle.
SQLite triggers refuse all updates and replacement inserts. Deletes are refused except during the
retention prune.

Profiles are retained for **90 days** from server `received_at`. A record exactly 90 days old is
kept; anything older is deleted, including a bot's latest profile. Pruning runs automatically before
every valid heartbeat write and every bot read. An operator can also run it manually:

```bash
node scripts/bots-storage.mjs prune
```

If no bot request occurs, expired rows remain on disk until the next request or a manual prune.
Retention does not delete team status records. Once a heartbeat has expired, its `heartbeat_id`
can be used again.

## Demo seed data

[examples/bot-profiles.seed.json](examples/bot-profiles.seed.json) contains generic demo bots only.
It is never loaded automatically. To load it into a local database:

```bash
node scripts/bots-storage.mjs seed
```

The loader sets `provenance` to `seed`; clients cannot submit that provenance themselves.
Both commands use `OPENGRIMOIRE_DB_PATH` or the default `data/opengrimoire.sqlite`.

## MCP

The stdio server in [scripts/mcp-opengrimoire](../scripts/mcp-opengrimoire/README.md) exposes
`bots_list`, `bots_get` and `bots_heartbeat`, using its existing loopback guard and environment
credentials.
