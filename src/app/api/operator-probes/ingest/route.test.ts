import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ cookies: vi.fn(), headers: vi.fn(), verifyAdminSessionToken: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: mocks.cookies, headers: mocks.headers }));
vi.mock('@/lib/auth/session', () => ({
  OPENGRIMOIRE_SESSION_COOKIE: 'opengrimoire_session',
  verifyAdminSessionToken: mocks.verifyAdminSessionToken,
}));

const INGEST_KEY = 'placeholder-probe-ingest-key';
const ORIGINAL_DB_PATH = process.env.OPENGRIMOIRE_DB_PATH;

let tempDir: string;
let POST: typeof import('./route').POST;
let getOperatorProbeRunById: typeof import('@/lib/storage/repositories/operator-probes').getOperatorProbeRunById;

const validWatchtowerBody = () => ({
  probe_type: 'watchtower_scan' as const,
  runner_id: 'watchtower-scan-ingest',
  runner_type: 'laptop_script' as const,
  summary: {
    scanner_version: 1,
    scanned_at: '2026-12-30T15:00:00Z',
    source: 'notes.md',
    exit_code: 1,
    fail_on: 'high',
    counts_by_severity: { total: 3, high: 2, medium: 1, low: 0 },
    counts_by_analyzer: { leak: 2, injection: 1 },
    findings: [
      { rule_id: 'bearer_token', severity: 'high', analyzer: 'leak' },
      { rule_id: 'email_like', severity: 'medium', analyzer: 'leak' },
      { rule_id: 'ignore_safe_mode', severity: 'high', analyzer: 'injection' },
    ],
  },
});

async function post(body: unknown, headers: Record<string, string> = { 'x-operator-probe-ingest-key': INGEST_KEY }) {
  return POST(
    new Request('http://localhost/api/operator-probes/ingest', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  );
}

beforeEach(async () => {
  vi.resetModules();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opengrimoire-probe-ingest-'));
  process.env.OPENGRIMOIRE_DB_PATH = path.join(tempDir, 'opengrimoire.sqlite');
  vi.stubEnv('OPERATOR_PROBE_INGEST_SECRET', INGEST_KEY);
  mocks.cookies.mockResolvedValue({ get: () => undefined });
  mocks.headers.mockResolvedValue(new Headers());
  mocks.verifyAdminSessionToken.mockResolvedValue(null);
  vi.spyOn(console, 'info').mockImplementation(() => {});
  ({ POST } = await import('./route'));
  ({ getOperatorProbeRunById } = await import('@/lib/storage/repositories/operator-probes'));
});

afterEach(async () => {
  try {
    (await import('@/db/client')).getSqlite().close();
  } catch {
    /* already closed */
  }
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  if (ORIGINAL_DB_PATH === undefined) delete process.env.OPENGRIMOIRE_DB_PATH;
  else process.env.OPENGRIMOIRE_DB_PATH = ORIGINAL_DB_PATH;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('POST /api/operator-probes/ingest — watchtower_scan', () => {
  it('stores a valid scan with sentinel target_host scan and no raw_blob', async () => {
    const res = await post(validWatchtowerBody());
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const row = getOperatorProbeRunById(id);
    expect(row?.probe_type).toBe('watchtower_scan');
    expect(row?.target_host).toBe('scan');
    expect(row?.raw_blob).toBeNull();
    const summary = JSON.parse(row?.summary_json ?? '{}') as Record<string, unknown>;
    expect(summary.source).toBe('notes.md');
    expect(summary).not.toHaveProperty('redacted_snippet');
    expect(JSON.stringify(summary)).not.toContain('Bearer');
  });

  it('rejects unknown summary keys and snippet fields', async () => {
    const withSnippet = validWatchtowerBody();
    const snippetRes = await post({
      ...withSnippet,
      summary: { ...withSnippet.summary, snippet: 'Bearer ***' },
    });
    expect(snippetRes.status).toBe(400);

    const findingSnippet = validWatchtowerBody();
    const findingRes = await post({
      ...findingSnippet,
      summary: {
        ...findingSnippet.summary,
        findings: [{ ...findingSnippet.summary.findings[0], redacted_snippet: 'Bearer ***' }],
      },
    });
    expect(findingRes.status).toBe(400);
  });

  it('rejects target_host and raw_blob on the strict body', async () => {
    expect((await post({ ...validWatchtowerBody(), target_host: 'scan' })).status).toBe(400);
    expect((await post({ ...validWatchtowerBody(), raw_blob: 'nope' })).status).toBe(400);
  });

  it('still accepts routine_run and cursor_path_analysis', async () => {
    const routine = await post({
      probe_type: 'routine_run',
      runner_id: 'box',
      runner_type: 'ci',
      summary: {
        agent_id: 'bot-1',
        routine_id: 'nightly',
        fired_at: '2026-11-14T09:00:00Z',
        outcome: 'done',
      },
    });
    expect(routine.status).toBe(201);
    const { id: routineId } = (await routine.json()) as { id: string };
    expect(getOperatorProbeRunById(routineId)?.target_host).toBe('routine');

    const pathProbe = await post({
      probe_type: 'cursor_path_analysis',
      target_host: 'api.cursor.com',
      runner_id: 'ci-1',
      runner_type: 'ci',
      summary: { ok: true },
    });
    expect(pathProbe.status).toBe(201);
  });
});
