#!/usr/bin/env node
/**
 * Bridge: read moltbook_watchtower `watchtower_scan` JSON (stdin or --file), drop snippets,
 * and POST a metadata-only `probe_type: watchtower_scan` body to OpenGrimoire.
 *
 * Scanner: https://github.com/ManintheCrowds/moltbook_watchtower
 *
 * Env:
 *   OPENGRIMOIRE_BASE_URL                   default http://127.0.0.1:3001
 *   OPERATOR_PROBE_INGEST_SECRET            ingest key (never printed)
 *   WATCHTOWER_SCAN_INGEST_ALLOW_REMOTE     set to 1 to allow a non-loopback host
 *
 * Usage:
 *   python -m src.watchtower_scan notes.md | node scripts/watchtower-scan-ingest/ingest.mjs --source notes.md
 *   node scripts/watchtower-scan-ingest/ingest.mjs --file scan.json --source notes.md --dry-run
 *
 * Exit codes: 0 ingested (or dry run OK), 1 ingest rejected, 2 usage / mapping / loopback error.
 */
import fs from 'node:fs';
import {
  ALLOW_REMOTE_ENV,
  DEFAULT_BASE_URL,
  FAIL_ON_LEVELS,
  INGEST_HEADER,
  INGEST_PATH,
  INGEST_SECRET_ENV,
  RUNNER_TYPES,
  mapWatchtowerScanToIngestBody,
  redactSecrets,
  validateBaseUrl,
} from './lib.mjs';

function usage(message) {
  if (message) console.error(`watchtower-scan-ingest: ${message}`);
  console.error(
    'Usage: node scripts/watchtower-scan-ingest/ingest.mjs [--file <scan.json>] [--source <label>] [--fail-on high|medium|low|none] [--exit-code 0|1|2] [--scanned-at <iso>] [--runner-id <id>] [--runner-type laptop_script|ci|og_server] [--base-url <url>] [--dry-run]'
  );
  process.exit(2);
}

function parseArgs(argv) {
  const args = {
    file: null,
    source: undefined,
    failOn: undefined,
    exitCode: undefined,
    scannedAt: undefined,
    runnerId: undefined,
    runnerType: undefined,
    baseUrl: undefined,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--file') args.file = argv[++i] ?? null;
    else if (a.startsWith('--file=')) args.file = a.slice('--file='.length);
    else if (a === '--source') args.source = argv[++i];
    else if (a.startsWith('--source=')) args.source = a.slice('--source='.length);
    else if (a === '--fail-on') args.failOn = argv[++i];
    else if (a.startsWith('--fail-on=')) args.failOn = a.slice('--fail-on='.length);
    else if (a === '--exit-code') args.exitCode = Number(argv[++i]);
    else if (a.startsWith('--exit-code=')) args.exitCode = Number(a.slice('--exit-code='.length));
    else if (a === '--scanned-at') args.scannedAt = argv[++i];
    else if (a.startsWith('--scanned-at=')) args.scannedAt = a.slice('--scanned-at='.length);
    else if (a === '--runner-id') args.runnerId = argv[++i];
    else if (a.startsWith('--runner-id=')) args.runnerId = a.slice('--runner-id='.length);
    else if (a === '--runner-type') args.runnerType = argv[++i];
    else if (a.startsWith('--runner-type=')) args.runnerType = a.slice('--runner-type='.length);
    else if (a === '--base-url') args.baseUrl = argv[++i];
    else if (a.startsWith('--base-url=')) args.baseUrl = a.slice('--base-url='.length);
    else if (a === '-h' || a === '--help') usage();
    else usage('unknown argument');
  }
  if (args.failOn !== undefined && !FAIL_ON_LEVELS.includes(args.failOn)) usage('--fail-on must be high|medium|low|none');
  if (args.exitCode !== undefined && ![0, 1, 2].includes(args.exitCode)) usage('--exit-code must be 0, 1, or 2');
  if (args.runnerType !== undefined && !RUNNER_TYPES.includes(args.runnerType)) {
    usage('--runner-type must be laptop_script|ci|og_server');
  }
  return args;
}

function readStdin() {
  return fs.readFileSync(0, 'utf8');
}

function loadScanJson(file) {
  let raw;
  try {
    raw = file ? fs.readFileSync(file, 'utf8') : readStdin();
  } catch {
    usage(file ? 'cannot read --file' : 'cannot read stdin');
  }
  try {
    return JSON.parse(raw);
  } catch {
    usage('input is not valid JSON');
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = process.env;
  const baseCandidate = args.baseUrl || env.OPENGRIMOIRE_BASE_URL || DEFAULT_BASE_URL;
  const base = validateBaseUrl(baseCandidate, env);
  if (!base.ok) {
    if (base.reason === 'credentials_in_url') usage('base URL must not contain embedded credentials');
    if (base.reason === 'remote_host_refused') {
      usage(`base URL must be loopback (127.0.0.1 / localhost) unless ${ALLOW_REMOTE_ENV}=1`);
    }
    usage(`base URL rejected (${base.reason})`);
  }

  const scanDoc = loadScanJson(args.file);
  const mapped = mapWatchtowerScanToIngestBody(scanDoc, {
    source: args.source,
    failOn: args.failOn,
    exitCode: args.exitCode,
    scannedAt: args.scannedAt,
    runnerId: args.runnerId,
    runnerType: args.runnerType,
  });
  if (!mapped.ok) usage(`cannot map scan JSON (${mapped.reason})`);

  if (args.dryRun) {
    process.stdout.write(`${JSON.stringify(mapped.body, null, 2)}\n`);
    return;
  }

  const secret = typeof env[INGEST_SECRET_ENV] === 'string' ? env[INGEST_SECRET_ENV].trim() : '';
  if (!secret) usage(`${INGEST_SECRET_ENV} is not set`);

  let status = 0;
  let responseText = '';
  try {
    const res = await fetch(`${base.origin}${INGEST_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [INGEST_HEADER]: secret,
      },
      body: JSON.stringify(mapped.body),
      redirect: 'error',
    });
    status = res.status;
    responseText = await res.text();
  } catch (err) {
    console.error(redactSecrets(`watchtower-scan-ingest: network error (${err instanceof Error ? err.message : 'failed'})`, env));
    process.exit(1);
  }

  const safeText = redactSecrets(responseText, env);
  if (status === 201) {
    let id = '';
    try {
      const parsed = JSON.parse(responseText);
      if (parsed && typeof parsed.id === 'string') id = parsed.id;
    } catch {
      /* ignore */
    }
    console.log(`watchtower-scan-ingest: ingested${id ? ` id=${id}` : ''} -> 201`);
    return;
  }

  console.error(`watchtower-scan-ingest: ingest -> ${status} ${safeText}`.trim());
  process.exit(1);
}

main();
