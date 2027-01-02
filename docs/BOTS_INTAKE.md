# Bot profile intake (Bestiary API)

The bot profile API adds advisory profile data to the existing team roster. `bot_id` is the same
identifier as the team `agent_id`; live state remains in `team_status_records`
([TEAM_COLLECTOR.md](TEAM_COLLECTOR.md)). Operators can browse these records in the read-only `/admin/bestiary` page.

## Endpoints

| Route | Method | Authentication | Result |
|---|---|---|---|
| `/api/bots/heartbeat` | POST | `x-alignment-context-key` | Append a profile snapshot |
| `/api/bots` | GET | `x-brain-map-key` or operator session | Latest profiles joined with latest team status |
| `/api/bots/digest` | GET | `x-brain-map-key` or operator session | Read-only digest of recorded changes |
| `/api/bots/replay` | GET | `x-brain-map-key` or operator session | Read-only temporal replay across bots |
| `/api/bots/:id/replay` | GET | `x-brain-map-key` or operator session | Read-only temporal replay for one bot |
| `/api/bots/:id` | GET | `x-brain-map-key` or operator session | One joined entry and the latest 20 history summaries |
| `/api/bots/:id/design` | PUT, DELETE | Operator session only | Store or clear a design override; heartbeat keys are refused |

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

The `personal` classification is sticky. Once a bot has been recorded in the `personal` lane, any
heartbeat requesting `visibility: "public"` for that bot is rejected with 409
`personal_lane_locked`, including replays of an earlier public snapshot. The bot may still send
private snapshots. The restriction is stored in `bot_personal_classifications`, which keeps only
the bot identifier and survives the 90-day profile retention. Existing databases are backfilled
from retained personal records when first opened.

Only a local operator can release this restriction:

```bash
node scripts/bots-storage.mjs release-personal <bot_id> --confirm
```

This command is not available through HTTP or MCP. Releasing the restriction does not write a new
profile; a subsequent heartbeat must still request public visibility explicitly. If a database
created before this restriction already contains a public latest snapshot for that bot, releasing
the restriction makes that existing snapshot public again.

The identifiers `heartbeat`, `digest` and `replay` are reserved, case-insensitively, because they
collide with static routes under `/api/bots`. They are rejected with 400 `invalid_agent_id`.

## Write rate limits

Authenticated heartbeat requests are limited to **600 per minute** across all requests and
**60 per minute** per bot. The global limit counts requests before the body is read; the per-bot
limit counts valid heartbeats, including idempotent replays. Exceeding either limit returns 429
`rate_limited` with a `Retry-After` header in seconds. The limiter is in memory for a single Node
process and tracks at most 1,000 bots; when that capacity is full, new bots are refused until older
entries expire. Unauthenticated requests are rejected before reaching the limiter.

All read endpoints are authenticated operator endpoints. An unfiltered list returns both private and
public profiles to the operator. Public or demo consumers must use `GET /api/bots?visibility=public`.
Team agents without a profile, and profiles that fail validation when read, are treated as private.

`GET /api/bots?visibility=public` returns a dedicated public projection containing only the bot
identifier, profile name, lane, visibility, derived status, freshness, local sprite information and
provenance. It omits joined team text, tasks, blockers, approval details, current work, pull
requests, handoffs and history. The `has_pending_approvals` filter cannot be combined with
`visibility=public`. `GET /api/bots/:id?visibility=public` returns the same projection for one
public bot and 404 for a private or missing bot.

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

The optional `triage` filter selects one summary category: `active_now`, `needs_operator`, `blocked`
or `stale_or_offline`. `needs_operator` cannot be combined with `visibility=public`. Bots waiting on
the operator are listed first, including stale and offline bots. Public ordering is unchanged.
`kpi_summary` counts the bots before the triage filter is applied, and `provenance_counts` covers all
matching bots across pages.

The list is paginated. `limit` defaults to **50** and accepts 1 through **200**. Pass the returned
`next_cursor` as `cursor`, with the same filters, to read the next page. `next_cursor` is `null` on
the last page. Invalid pagination returns 400 `invalid_pagination`. The `summary` covers all bots
matching the filters, not only the current page.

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

## Time-lapse digest

`GET /api/bots/digest?window=8h|24h|7d` or `GET /api/bots/digest?since=<ISO timestamp>`
returns a deterministic summary of retained profile and team status records. The default is
`24h`. The timestamp must include a timezone and cannot be in the future. The interval excludes
its start and includes its end. Unknown, repeated, or conflicting parameters are rejected.

Items are ordered by operator decisions, failures and blockers, completed work and recoveries,
then other recorded changes. Repeated heartbeats and minor updates are counted separately.
Unresolved decisions and issues from before the interval are included and marked as carried over;
they do not increase the count of recorded changes. The response contains at most 200 items.
Times are displayed in America/Chicago (CT).

`visibility=private` limits the operator digest to private bots. `visibility=public` includes only
currently public, non-personal bots and only records made while those bots were public. It omits
tasks, approvals, blockers, trophies, and other internal details.

Digest reads cover at most the last **90 days**. An earlier `since` is clamped to that boundary;
`interval.since_clamped` and `interval.retention_gap` report the clamp, and
`interval.requested_since` preserves the requested start. Each history query reads at most 1,000
rows, keeping the newest records. If a row limit is reached, `truncated` and `coverage.truncated`
are true. Every digest GET, including one without parameters, is read-only and does not prune
expired profiles.

The `/admin/bestiary` panel stores only a visit timestamp in browser-local storage. The first
successful visit establishes that timestamp and shows the last day. **Mark checked now** saves the
displayed digest's end time for the next visit and leaves the current view unchanged. If browser
storage is unavailable, the cursor remains in memory.

## Temporal replay

`GET /api/bots/replay` and `GET /api/bots/:id/replay` return a chronological, read-only timeline.
The collection route accepts an optional `bot_id`. Both routes accept `window`
(`24h`, `7d`, `30d`, `90d`, `180d`, `365d`) or `since`, plus optional `until`, `visibility` and
`limit` (1–200, default 200). The default window is `7d`. `since` and `window` cannot be combined.
The interval includes both ends. Timestamps must include a timezone and cannot be in the future.
Unknown or repeated parameters are rejected.

The timeline merges `bot_profile_records`, `team_status_records`, Sync Sessions, answered
clarifications, intent-ledger alignment items and the tail of the autoresearch event log.
Each item identifies its source type, source record, server time, actor kind and provenance.
`provenance_mode` is `live` or `synthetic`. Profile records marked synthetic or seed are
`synthetic`; unreadable profile records are also marked `synthetic` because their origin cannot
be verified. Other events linked to a bot inherit the mode of its latest available profile at that
time, and otherwise default to `live`. The optional `related_event_ids` field is reserved for
future links between events and is currently omitted. Projected text has directional override and
ASCII control characters removed, except for newlines and tabs.
Human decisions are marked separately from agent activity. Per-bot replay includes only
supplemental events explicitly linked to that bot; unlinked workspace events appear in the
collection route. Alignment items reflect their latest stored version.

Replay reads at most 365 days. Profile data is still limited to its existing **90-day** retention;
team status has no TTL. `retention.gaps` identifies periods beyond profile retention and periods
with no earlier profile records. `interval.since_clamped` reports when an earlier requested start
was moved forward to the 365-day limit. Each source query is capped at 1,000 rows, and the response keeps
the newest items up to `limit`. `truncated` reports any omitted data. The autoresearch reader reads
at most the last 256 KiB of its log and does not create placeholder events when the log is missing.

`visibility=public` includes only currently public, non-personal bots and their public,
non-personal profile records. Team status, human decisions and autoresearch events are excluded
entirely from this projection; these sources are not queried, and their source status is
`excluded`. A per-bot public request for a private, personal or missing bot returns the same 404.

Replay never prunes records, changes retention, or re-executes actions.

## Storage and retention

`bot_profile_records` lives in the existing SQLite WAL database and is mirrored in Drizzle.
SQLite triggers refuse all updates and replacement inserts. Deletes are refused except during the
retention prune.

Profiles are retained for **90 days** from server `received_at`. A record exactly 90 days old is
kept; anything older is deleted, including a bot's latest profile. Pruning runs automatically before
every valid heartbeat write and every current bot read. Digest and replay reads ignore expired
profiles without deleting them. An operator can also run it manually:

```bash
node scripts/bots-storage.mjs prune
```

If no bot request occurs, expired rows remain on disk until the next request or a manual prune.
Retention does not delete team status records or the minimal personal-classification markers. Once a heartbeat has expired, its `heartbeat_id`
can be used again.

## Demo seed data

[examples/bot-profiles.seed.json](examples/bot-profiles.seed.json) contains generic demo bots only.
It is never loaded automatically. To load it into a local database:

```bash
node scripts/bots-storage.mjs seed
```

The loader sets `provenance` to `seed`; clients cannot submit that provenance themselves.
Both commands use `OPENGRIMOIRE_DB_PATH` or the default `data/opengrimoire.sqlite`.

Wave 1 folio designs resolve from bot id, display name, or alias even when the bot is
outside the Builder lane. Matching keys are `warden`, `esoterica`, `forge`, and
`homelab` / `homelab-build-forum` / `homelab-shrine`. Example profiles live in
[examples/bot-profiles.wave1.seed.json](examples/bot-profiles.wave1.seed.json).
Unmatched Builder-lane bots that still use `/sprites/opengrimoire-agent/` keep the
shared Arcane Gyro Relit/3D fallback. Pixel sprites and stored `sprite_ref` values
are unchanged.

Operator detail responses include a resolved `design_spec`. A saved override lives in
`bot_design_overrides` and survives later heartbeats and 90-day profile pruning.
`PUT`/`DELETE /api/bots/:id/design` require an operator session, loopback, and a matching
Origin or Referer. The shared heartbeat `x-alignment-context-key` is rejected on this route.
Public projections omit `design_spec` and lore.

## Folio detail assets

Relit atlases and GLB models for the folio viewer live under
`public/sprites/opengrimoire-agent-detail/<bot>/` and
`public/models/opengrimoire-agent/<bot>.glb`. The per-bot registry is
`src/components/bestiary/folioDetailRegistry.ts`.

## MCP

The stdio server in [scripts/mcp-opengrimoire](../scripts/mcp-opengrimoire/README.md) exposes
`bots_list`, `bots_get` and `bots_heartbeat`, using its existing loopback guard and environment
credentials.
