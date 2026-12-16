import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

const mocks = vi.hoisted(() => ({ cookies: vi.fn(), verifyAdminSessionToken: vi.fn() }));

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: mocks.cookies }));
vi.mock('@/lib/auth/session', () => ({
  OPENGRIMOIRE_SESSION_COOKIE: 'opengrimoire_session',
  verifyAdminSessionToken: mocks.verifyAdminSessionToken,
}));

// Placeholder values only.
const WRITE_KEY = 'placeholder-alignment-key';
const READ_KEY = 'placeholder-read-key';
const DASHBOARD_KEY = 'placeholder-dashboard-read-key';
const SESSION = { sub: 'operator-placeholder' };
const URL = 'http://localhost/api/team/v1/handoffs';
const ORIGINAL_DB_PATH = process.env.OPENGRIMOIRE_DB_PATH;
let tempDir: string;

async function load() {
  vi.resetModules();
  const [handoffs, graph] = await Promise.all([import('./route'), import('../graph/route')]);
  return { POST: handoffs.POST, graphGET: graph.GET, mod: handoffs as Record<string, unknown> };
}

function post(body: unknown, headers: Record<string, string> = { 'x-alignment-context-key': WRITE_KEY }) {
  return new Request(URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function handoffCount() {
  const { getSqlite } = await import('@/db/client');
  return (getSqlite().prepare(`SELECT COUNT(*) AS n FROM team_handoff_records`).get() as { n: number }).n;
}

const base = { from_agent_id: 'agent-alpha', to_agent_id: 'agent-beta', kind: 'brief', at: '2026-12-03T00:10:00-06:00' };

describe('POST /api/team/v1/handoffs', () => {
  let infoSpy: MockInstance<typeof console.info>;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opengrimoire-handoff-route-'));
    process.env.OPENGRIMOIRE_DB_PATH = path.join(tempDir, 'opengrimoire.sqlite');
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', WRITE_KEY);
    vi.stubEnv('BRAIN_MAP_SECRET', READ_KEY);
    vi.stubEnv('OPENGRIMOIRE_DASHBOARD_READ_KEY', DASHBOARD_KEY);
    mocks.cookies.mockResolvedValue({ get: () => ({ value: 'placeholder-operator-session' }) });
    mocks.verifyAdminSessionToken.mockResolvedValue(SESSION);
    infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    if (ORIGINAL_DB_PATH === undefined) delete process.env.OPENGRIMOIRE_DB_PATH;
    else process.env.OPENGRIMOIRE_DB_PATH = ORIGINAL_DB_PATH;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('returns 503 when the write key is not configured', async () => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', '');
    const { POST } = await load();
    expect((await POST(post(base))).status).toBe(503);
  });

  it('returns 401 without a key, with a wrong key, or with the brain-map read key, and appends nothing', async () => {
    const { POST } = await load();
    expect((await POST(post(base, {}))).status).toBe(401);
    expect((await POST(post(base, { 'x-alignment-context-key': 'placeholder-wrong' }))).status).toBe(401);
    expect((await POST(post(base, { 'x-brain-map-key': READ_KEY }))).status).toBe(401);
    expect(await handoffCount()).toBe(0);
  });

  it('refuses the dashboard read key with 403, even alongside the write key', async () => {
    const { POST } = await load();
    const res = await POST(post(base, { 'x-dashboard-read-key': DASHBOARD_KEY, 'x-alignment-context-key': WRITE_KEY }));
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain(DASHBOARD_KEY);
    expect(await handoffCount()).toBe(0);
  });

  it('appends a handoff, sets source server-side and stores at as UTC', async () => {
    const { POST } = await load();
    const res = await POST(post({ ...base, label: 'topic-one brief' }));
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const json = await res.json();
    expect(json.schema_version).toBe(1);
    expect(json.record).toMatchObject({
      from_agent_id: 'agent-alpha',
      to_agent_id: 'agent-beta',
      kind: 'brief',
      at: '2026-12-03T06:10:00.000Z',
      label: 'topic-one brief',
      source: 'manual',
    });
    expect(Object.keys(json.record).sort()).toEqual(
      ['at', 'from_agent_id', 'id', 'kind', 'label', 'received_at', 'schema_version', 'seq', 'source', 'to_agent_id'].sort(),
    );
    expect(await handoffCount()).toBe(1);
  });

  it.each([
    [{ ...base, source: 'manual' }, 400, { error: 'source_not_allowed', field: 'source' }],
    [{ ...base, resolved_by_andre_at: '2026-12-03T00:00:00Z' }, 400, { error: 'field_not_allowed', field: 'resolved_by_andre_at' }],
    [{ ...base, message: 'hello there' }, 400, { error: 'unknown_field' }],
    [{ ...base, to_agent_id: 'agent-alpha' }, 400, { error: 'same_agent', field: 'to_agent_id' }],
    [{ ...base, kind: 'pr' }, 400, { error: 'invalid_kind', field: 'kind' }],
    [{ ...base, at: '2026-12-03T00:10:00' }, 400, { error: 'invalid_timestamp', field: 'at' }],
    [{ ...base, label: 'mail someone@example.test' }, 400, { error: 'contains_email', field: 'label' }],
    ['{"from_agent_id": oops', 400, { error: 'invalid_json' }],
    [{ ...base, pad: 'x'.repeat(5000) }, 413, { error: 'body_too_large' }],
  ] as const)('rejects %j with %i and appends nothing', async (body, status, expected) => {
    const { POST } = await load();
    const res = await POST(post(body));
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual(expected);
    expect(await handoffCount()).toBe(0);
  });

  it('never echoes or logs a rejected value', async () => {
    const { POST } = await load();
    const marker = 'marker-value-someone@example.test';
    const res = await POST(post({ ...base, label: marker }));
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain('marker-value');
    const lines = infoSpy.mock.calls.map((c) => String(c[0]));
    expect(lines.join('\n')).not.toContain('marker-value');
    const line = lines.find((l) => l.includes('team_status_rejected'));
    expect(JSON.parse(line as string)).toEqual({
      event: 'team_status_rejected',
      route: '/api/team/v1/handoffs',
      error_class: 'contains_email',
      field: 'label',
    });
  });

  it('feeds GET /api/team/v1/graph: aggregated edges and endpoint-only nodes', async () => {
    const { POST, graphGET } = await load();
    const { appendTeamStatusRecord } = await import('@/lib/storage/repositories/team-status');
    appendTeamStatusRecord(
      {
        agent_id: 'agent-alpha',
        name: 'Agent Alpha',
        topic: null,
        task: null,
        state: 'working',
        blocker: null,
        waiting_on_andre: null,
        last_activity_at: null,
      },
      'manual',
    );
    expect((await POST(post({ ...base, label: 'first brief' }))).status).toBe(201);
    expect((await POST(post({ ...base, at: '2026-12-04T00:00:00Z' }))).status).toBe(201);
    expect((await POST(post({ from_agent_id: 'agent-gamma', to_agent_id: 'agent-alpha', kind: 'security', at: '2026-12-03T12:00:00Z' }))).status).toBe(201);

    const res = await graphGET(new Request('http://localhost/api/team/v1/graph', { headers: { 'x-brain-map-key': READ_KEY } }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.nodes).toEqual([
      { id: 'agent-alpha', label: 'Agent Alpha', type: 'agent', state: 'working' },
      { id: 'agent-beta', label: 'agent-beta', type: 'agent', state: null, source_missing: { status: 'no_status_record' } },
      { id: 'agent-gamma', label: 'agent-gamma', type: 'agent', state: null, source_missing: { status: 'no_status_record' } },
    ]);
    expect(json.edges).toEqual([
      { source: 'agent-alpha', target: 'agent-beta', type: 'brief', count: 2, last_at: '2026-12-04T00:00:00.000Z' },
      { source: 'agent-gamma', target: 'agent-alpha', type: 'security', count: 1, last_at: '2026-12-03T12:00:00.000Z' },
    ]);
    expect(json.source_missing).toBeNull();
    expect(JSON.stringify(json)).not.toContain('first brief');
  });

  it('exposes no update or delete handlers (append-only)', async () => {
    const { mod } = await load();
    expect(Object.keys(mod).filter((k) => /^[A-Z]+$/.test(k))).toEqual(['POST']);
  });
});
