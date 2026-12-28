import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ cookies: vi.fn(), verifyAdminSessionToken: vi.fn() }));

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: mocks.cookies }));
vi.mock('@/lib/auth/session', () => ({
  OPENGRIMOIRE_SESSION_COOKIE: 'opengrimoire_session',
  verifyAdminSessionToken: mocks.verifyAdminSessionToken,
}));

// Placeholder values only.
const READ_KEY = 'placeholder-read-key';
const DASHBOARD_KEY = 'placeholder-dashboard-read-key';
const WRITE_KEY = 'placeholder-alignment-key';
const ORIGINAL_DB_PATH = process.env.OPENGRIMOIRE_DB_PATH;
let tempDir: string;

const ROUTES = ['state', 'graph', 'history'] as const;
type RouteName = (typeof ROUTES)[number];

async function load() {
  vi.resetModules();
  const [state, graph, history, status] = await Promise.all([
    import('./state/route'),
    import('./graph/route'),
    import('./history/route'),
    import('./status/route'),
  ]);
  return { get: { state: state.GET, graph: graph.GET, history: history.GET }, POST: status.POST };
}

function read(route: RouteName, query = '', headers: Record<string, string> = { 'x-brain-map-key': READ_KEY }) {
  return new Request(`http://localhost/api/team/v1/${route}${query}`, { headers });
}

function write(body: unknown) {
  return new Request('http://localhost/api/team/v1/status', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-alignment-context-key': WRITE_KEY },
    body: JSON.stringify(body),
  });
}

const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

describe('team read routes', () => {
  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opengrimoire-team-read-'));
    process.env.OPENGRIMOIRE_DB_PATH = path.join(tempDir, 'opengrimoire.sqlite');
    vi.stubEnv('BRAIN_MAP_SECRET', READ_KEY);
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', WRITE_KEY);
    vi.stubEnv('OPENGRIMOIRE_DASHBOARD_READ_KEY', DASHBOARD_KEY);
    mocks.cookies.mockResolvedValue({ get: () => undefined });
    mocks.verifyAdminSessionToken.mockResolvedValue(null);
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    if (ORIGINAL_DB_PATH === undefined) delete process.env.OPENGRIMOIRE_DB_PATH;
    else process.env.OPENGRIMOIRE_DB_PATH = ORIGINAL_DB_PATH;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it.each(ROUTES)('%s: 503 when the read key is not configured', async (route) => {
    vi.stubEnv('BRAIN_MAP_SECRET', '');
    const { get } = await load();
    expect((await get[route](read(route))).status).toBe(503);
  });

  it.each(ROUTES)('%s: GET accepts the dashboard read key on its own', async (route) => {
    const { get } = await load();
    const res = await get[route](read(route, '', { 'x-dashboard-read-key': DASHBOARD_KEY }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it.each(ROUTES)('%s: a wrong dashboard read key is 401, even with a session or the brain-map key', async (route) => {
    mocks.cookies.mockResolvedValue({ get: () => ({ value: 'placeholder-operator-session' }) });
    mocks.verifyAdminSessionToken.mockResolvedValue({ sub: 'operator-placeholder' });
    const { get } = await load();
    for (const extra of [{}, { 'x-brain-map-key': READ_KEY }] as Array<Record<string, string>>) {
      const res = await get[route](read(route, '', { 'x-dashboard-read-key': 'placeholder-wrong', ...extra }));
      expect(res.status).toBe(401);
      expect(await res.text()).not.toContain('placeholder-wrong');
    }
  });

  it('POST /api/team/v1/status refuses the dashboard read key with 403 and appends nothing', async () => {
    const { get, POST } = await load();
    const res = await POST(
      new Request('http://localhost/api/team/v1/status', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-dashboard-read-key': DASHBOARD_KEY,
          'x-alignment-context-key': WRITE_KEY,
        },
        body: JSON.stringify({ agent_id: 'agent-alpha', name: 'agent-alpha', topic: 'topic-one', state: 'working' }),
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain(DASHBOARD_KEY);
    const history = await (await get.history(read('history'))).json();
    expect(history.records).toEqual([]);
  });

  it.each(ROUTES)('%s: 401 without a key, with a wrong key, with the write key, or a query key', async (route) => {
    const { get } = await load();
    expect((await get[route](read(route, '', {}))).status).toBe(401);
    expect((await get[route](read(route, '', { 'x-brain-map-key': 'placeholder-wrong' }))).status).toBe(401);
    expect((await get[route](read(route, '', { 'x-alignment-context-key': WRITE_KEY }))).status).toBe(401);
    expect((await get[route](read(route, `?x-brain-map-key=${READ_KEY}`, {}))).status).toBe(401);
  });

  it.each(ROUTES)('%s: 200 with the read key', async (route) => {
    const { get } = await load();
    const res = await get[route](read(route));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('state: empty store says why there are no agents', async () => {
    const { get } = await load();
    const json = await (await get.state(read('state'))).json();
    expect(json).toMatchObject({ schema_version: 1, agents: [], source_missing: { agents: 'no_status_records' } });
    expect(json.generated_at).toMatch(ISO_WITH_OFFSET);
  });

  it('state: schema shape, latest row per agent, nulls explained by source_missing', async () => {
    const { get, POST } = await load();
    await POST(write({ agent_id: 'agent-alpha', name: 'agent-alpha', task: 'old task', state: 'working' }));
    await POST(
      write({
        agent_id: 'agent-alpha',
        name: 'agent-alpha',
        topic: 'topic-one',
        task: 'new task',
        state: 'waiting',
        waiting_on_andre: { flag: true, ask: 'approve topic-one' },
        last_activity_at: '2026-12-03T00:20:00-06:00',
      }),
    );
    await POST(write({ agent_id: 'agent-beta', name: 'agent-beta', state: 'blocked' }));

    const json = await (await get.state(read('state'))).json();
    expect(Object.keys(json).sort()).toEqual(['agents', 'generated_at', 'schema_version', 'source_missing']);
    expect(json.schema_version).toBe(1);
    expect(json.source_missing).toBeNull();
    expect(json.agents).toHaveLength(2);

    const [alpha, beta] = json.agents;
    expect(Object.keys(alpha).sort()).toEqual(
      [
        'agent_id',
        'blocker',
        'last_activity_at',
        'name',
        'source',
        'source_missing',
        'state',
        'task',
        'topic',
        'updated_at',
        'waiting_on_andre',
      ].sort(),
    );
    expect(alpha).toMatchObject({
      agent_id: 'agent-alpha',
      name: 'agent-alpha',
      task: 'new task',
      state: 'waiting',
      blocker: null,
      waiting_on_andre: { flag: true, ask: 'approve topic-one' },
      last_activity_at: '2026-12-03T06:20:00.000Z',
      source: 'manual',
      source_missing: null,
    });
    expect(alpha.updated_at).toMatch(ISO_WITH_OFFSET);
    expect(alpha.last_activity_at).toMatch(ISO_WITH_OFFSET);

    expect(beta).toMatchObject({ agent_id: 'agent-beta', state: 'blocked', task: null, last_activity_at: null });
    expect(beta.source_missing).toEqual({
      topic: 'not_reported',
      task: 'not_reported',
      blocker: 'not_reported',
      waiting_on_andre: 'not_reported',
      last_activity_at: 'not_reported',
    });
  });

  it('graph: nodes keyed by agent_id and labelled by name, empty edges until handoffs', async () => {
    const { get, POST } = await load();
    await POST(write({ agent_id: 'agent-alpha', name: 'Agent Alpha', state: 'working' }));
    await POST(write({ agent_id: 'agent-beta', name: 'Agent Beta' }));
    const json = await (await get.graph(read('graph'))).json();
    expect(Object.keys(json).sort()).toEqual(['edges', 'generated_at', 'nodes', 'schema_version', 'source_missing']);
    expect(json.nodes).toEqual([
      { id: 'agent-alpha', label: 'Agent Alpha', type: 'agent', state: 'working' },
      { id: 'agent-beta', label: 'Agent Beta', type: 'agent', state: null },
    ]);
    expect(json.edges).toEqual([]);
    expect(json.source_missing).toEqual({ edges: 'handoffs_not_collected' });
  });

  it('history: newest first, paginated, filterable, every record kept', async () => {
    const { get, POST } = await load();
    for (let i = 1; i <= 3; i += 1) {
      await POST(write({ agent_id: 'agent-alpha', name: 'agent-alpha', task: `task ${i}` }));
    }
    await POST(write({ agent_id: 'agent-beta', name: 'agent-beta', task: 'beta task' }));

    const page1 = await (await get.history(read('history', '?limit=3'))).json();
    expect(page1.schema_version).toBe(1);
    expect(page1.records.map((r: { task: string }) => r.task)).toEqual(['beta task', 'task 3', 'task 2']);
    expect(page1.records[0]).toMatchObject({ source: 'manual', schema_version: 1 });
    expect(page1.next_cursor).toMatch(/^\d+$/);

    const page2 = await (await get.history(read('history', `?limit=3&cursor=${page1.next_cursor}`))).json();
    expect(page2.records.map((r: { task: string }) => r.task)).toEqual(['task 1']);
    expect(page2.next_cursor).toBeNull();

    const alpha = await (await get.history(read('history', '?agent_id=agent-alpha'))).json();
    expect(alpha.records).toHaveLength(3);
  });

  it.each([
    ['?limit=0', 'invalid_pagination', 'limit'],
    ['?limit=201', 'invalid_pagination', 'limit'],
    ['?limit=abc', 'invalid_pagination', 'limit'],
    ['?cursor=-1', 'invalid_pagination', 'cursor'],
    ['?cursor=x', 'invalid_pagination', 'cursor'],
    ['?agent_id=Not%20Valid', 'invalid_agent_id', 'agent_id'],
  ])('history: %s -> 400 %s', async (query, error, field) => {
    const { get } = await load();
    const res = await get.history(read('history', query));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error, field });
  });

  it('read routes expose GET only', async () => {
    vi.resetModules();
    for (const mod of await Promise.all([import('./state/route'), import('./graph/route'), import('./history/route')])) {
      expect(Object.keys(mod).filter((k) => /^[A-Z]+$/.test(k))).toEqual(['GET']);
    }
  });
});
