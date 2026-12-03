#!/usr/bin/env node
/**
 * Box-side team collector: read a local JSON status file and POST one record per agent to
 * OpenGrimoire's append-only team status route over loopback.
 *
 * It reads only the --input file. It never reads agent transcripts, chat logs or any other
 * source; whatever produces the input file is responsible for writing short placeholder-safe
 * labels. The server validates every record again (80-char cap, private-data scanners).
 *
 * Env:
 *   OPENGRIMOIRE_BASE_URL          default http://127.0.0.1:3001 (loopback only; anything else is refused)
 *   ALIGNMENT_CONTEXT_API_SECRET   write key, sent as x-alignment-context-key (never printed)
 *
 * Usage:
 *   node scripts/team-collector.mjs --input docs/examples/team-status.example.json [--dry-run]
 *
 * Input shape (schema_version 1), see docs/TEAM_COLLECTOR.md:
 *   { "schema_version": 1, "agents": [ { "agent_id": "agent-alpha", "name": "agent-alpha", ... } ] }
 *
 * Exit codes: 0 all records accepted (or dry run OK), 1 one or more records rejected,
 * 2 usage, input or configuration error (nothing sent).
 */
import fs from 'node:fs';

const ROUTE = '/api/team/v1/status';
const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_AGENTS = 200;

function usage(message) {
  if (message) console.error(`team-collector: ${message}`);
  console.error('Usage: node scripts/team-collector.mjs --input <file.json> [--dry-run]');
  process.exit(2);
}

function parseArgs(argv) {
  const args = { input: null, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--input') args.input = argv[++i] ?? null;
    else if (a.startsWith('--input=')) args.input = a.slice('--input='.length);
    else if (a === '-h' || a === '--help') usage();
    else usage('unknown argument');
  }
  if (!args.input) usage('--input is required');
  return args;
}

/** Only loopback targets: 127.0.0.0/8, ::1 and localhost. */
function isLoopbackUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

function loadInput(file) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    usage('input file is missing or not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) usage('input must be a JSON object');
  if (parsed.schema_version !== 1) usage('input schema_version must be 1');
  if (!Array.isArray(parsed.agents)) usage('input.agents must be an array');
  if (parsed.agents.length > MAX_AGENTS) usage(`input.agents has more than ${MAX_AGENTS} entries`);
  return parsed.agents;
}

/** Label for output lines: the agent_id when it is a valid slug, otherwise the entry index. */
function label(entry, index) {
  const id = entry && typeof entry === 'object' ? entry.agent_id : undefined;
  return typeof id === 'string' && AGENT_ID.test(id) ? id : `#${index}`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const base = (process.env.OPENGRIMOIRE_BASE_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');
  if (!isLoopbackUrl(base)) usage('OPENGRIMOIRE_BASE_URL must be a loopback http(s) URL');
  const key = (process.env.ALIGNMENT_CONTEXT_API_SECRET || '').trim();
  if (!key && !args.dryRun) usage('ALIGNMENT_CONTEXT_API_SECRET is not set');

  const agents = loadInput(args.input);
  if (args.dryRun) {
    console.log(`team-collector: dry run OK (${agents.length} record(s), target ${new URL(base).host}${ROUTE})`);
    return;
  }

  let failed = 0;
  for (const [index, entry] of agents.entries()) {
    const name = label(entry, index);
    // Each entry is sent as written; the server sets `source` and rejects it in the body.
    const body = { schema_version: 1, ...(entry && typeof entry === 'object' ? entry : {}) };
    let status = 0;
    let errorClass = '';
    let field = '';
    try {
      const res = await fetch(`${base}${ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-alignment-context-key': key },
        body: JSON.stringify(body),
        redirect: 'error',
      });
      status = res.status;
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        errorClass = typeof json.error === 'string' && /^[a-z_]{1,40}$/.test(json.error) ? json.error : '';
        field = typeof json.field === 'string' && /^[a-z_.]{1,40}$/.test(json.field) ? json.field : '';
      }
    } catch {
      errorClass = 'network_error';
    }
    if (status === 201) {
      console.log(`team-collector: ${name} -> 201`);
    } else {
      failed += 1;
      console.log(`team-collector: ${name} -> ${status || 'no response'} ${errorClass}${field ? ` (${field})` : ''}`.trim());
    }
  }
  console.log(`team-collector: ${agents.length - failed} accepted, ${failed} rejected`);
  if (failed) process.exitCode = 1;
}

main();
