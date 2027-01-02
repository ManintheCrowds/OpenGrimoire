# watchtower-scan-ingest

Bridge from [moltbook_watchtower](https://github.com/ManintheCrowds/moltbook_watchtower) `watchtower_scan` JSON into OpenGrimoire operator observability.

The scanner prints one JSON document (`version`, `findings` with **redacted** snippets, `counts`) and exits `0` / `1` / `2`. This script **drops snippets**, maps the rest to a strict metadata-only `probe_type: watchtower_scan` body, and `POST`s `/api/operator-probes/ingest`.

No new runtime dependencies (Node stdlib only).

## Usage

```bash
# Scan then ingest (loopback OpenGrimoire on :3001)
python -m src.watchtower_scan notes.md \
  | node scripts/watchtower-scan-ingest/ingest.mjs --source notes.md --fail-on high

# From a saved scan JSON
node scripts/watchtower-scan-ingest/ingest.mjs \
  --file scripts/watchtower-scan-ingest/fixtures/watchtower-scan.sample.json \
  --source notes.md \
  --fail-on high \
  --exit-code 1

# Print the mapped body; do not POST
node scripts/watchtower-scan-ingest/ingest.mjs --file scan.json --source notes.md --dry-run
```

`--source` is a stable label (repo id or relative path). Absolute scanner paths are reduced to a basename before ingest.

## Environment

| Variable | Role |
|----------|------|
| `OPENGRIMOIRE_BASE_URL` | Default `http://127.0.0.1:3001`. Loopback only unless opted in. |
| `OPERATOR_PROBE_INGEST_SECRET` | Sent as `x-operator-probe-ingest-key`. Never printed. |
| `WATCHTOWER_SCAN_INGEST_ALLOW_REMOTE` | Set to `1` to allow a non-loopback base URL. URLs with embedded credentials are always refused. |

The stored summary is metadata only: scanner version, `scanned_at`, source label, exit code, fail-on level, counts by severity and analyzer, and at most 50 finding rule ids / severities / analyzers / optional line numbers. Snippets and raw text are rejected by the ingest schema.
