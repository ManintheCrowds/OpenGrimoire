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
const SESSION = { sub: 'operator-placeholder' };
const URL = 'http://localhost/api/team/v1/status';
const ORIGINAL_DB_PATH = process.env.OPENGRIMOIRE_DB_PATH;
let tempDir: string;

async function loadRoute() {
  vi.resetModules();
  return import('./route');
}

function post(body: unknown, headers: Record<string, string> = { 'x-alignment-context-key': WRITE_KEY }) {
  return new Request(URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const base = { agent_id: 'agent-alpha', name: 'agent-alpha', topic: 'topic-one', state: 'working' };

describe('POST /api/team/v1/status', () => {
  let infoSpy: MockInstance<typeof console.info>;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opengrimoire-team-route-'));
    process.env.OPENGRIMOIRE_DB_PATH = path.join(tempDir, 'opengrimoire.sqlite');
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', WRITE_KEY);
    vi.stubEnv('BRAIN_MAP_SECRET', READ_KEY);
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
    const { POST } = await loadRoute();
    expect((await POST(post(base))).status).toBe(503);
  });

  it('returns 401 without a key and with a wrong key', async () => {
    const { POST } = await loadRoute();
    expect((await POST(post(base, {}))).status).toBe(401);
    expect((await POST(post(base, { 'x-alignment-context-key': 'placeholder-wrong' }))).status).toBe(401);
  });

  it('rejects the brain-map read key on the write route', async () => {
    const { POST } = await loadRoute();
    expect((await POST(post(base, { 'x-brain-map-key': READ_KEY }))).status).toBe(401);
  });

  async function historyCount() {
    const { listTeamStatusHistory } = await import('@/lib/storage/repositories/team-status');
    return listTeamStatusHistory({ limit: 10, before: null, agentId: null }).records.length;
  }

  it('rejects a valid operator session with no write key and appends nothing', async () => {
    const { POST } = await loadRoute();
    const res = await POST(post(base, {}));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
    expect(await historyCount()).toBe(0);
  });

  it('rejects a valid operator session plus a wrong write key', async () => {
    const { POST } = await loadRoute();
    const res = await POST(post(base, { 'x-alignment-context-key': 'placeholder-wrong' }));
    expect(res.status).toBe(401);
    expect(await historyCount()).toBe(0);
  });

  it('rejects a valid operator session plus the brain-map read key', async () => {
    const { POST } = await loadRoute();
    const res = await POST(post(base, { 'x-brain-map-key': READ_KEY }));
    expect(res.status).toBe(401);
    expect(await historyCount()).toBe(0);
  });

  it('appends a record and sets source server-side', async () => {
    const { POST } = await loadRoute();
    const res = await POST(post({ ...base, last_activity_at: '2026-12-03T00:10:00-06:00' }));
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.schema_version).toBe(1);
    expect(json.record).toMatchObject({ agent_id: 'agent-alpha', source: 'manual' });
    expect(json.record.updated_at).toMatch(/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/);
    expect(json.record.last_activity_at).toBe('2026-12-03T06:10:00.000Z');
  });

  it.each(['routine', 'manual', 'anything'])('rejects a body that sets source=%j', async (source) => {
    const { POST } = await loadRoute();
    const res = await POST(post({ ...base, source }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'source_not_allowed', field: 'source' });
  });

  it('rejects resolved_by_andre_at with 400 and logs the attempt by class only', async () => {
    const { POST } = await loadRoute();
    const marker = '2026-12-03T00:00:00-06:00';
    const res = await POST(post({ ...base, resolved_by_andre_at: marker }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'field_not_allowed', field: 'resolved_by_andre_at' });
    const lines = infoSpy.mock.calls.map((c) => String(c[0]));
    const line = lines.find((l) => l.includes('team_status_rejected'));
    expect(line).toBeDefined();
    expect(JSON.parse(line as string)).toEqual({
      event: 'team_status_rejected',
      route: '/api/team/v1/status',
      error_class: 'field_not_allowed',
      field: 'resolved_by_andre_at',
    });
    expect(lines.join('\n')).not.toContain(marker);
  });

  it.each([
    ['topic', 'x'.repeat(81), 'field_too_long'],
    ['task', 'mail someone@example.test', 'contains_email'],
    ['blocker', 'host 192.0.2.10', 'contains_ip'],
    ['task', 'see https://example.test/x', 'contains_url'],
    ['topic', 'build.example.com', 'contains_hostname'],
    ['blocker', 'C:\\Users\\someone\\x', 'contains_path'],
    ['task', ['gh', 'p_', 'a'.repeat(36)].join(''), 'contains_secret'],
  ])('rejects %s with %s and never echoes the value', async (field, value, errorClass) => {
    const { POST } = await loadRoute();
    const res = await POST(post({ ...base, [field]: value }));
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: errorClass, field });
    expect(text).not.toContain(value);
    expect(infoSpy.mock.calls.map((c) => String(c[0])).join('\n')).not.toContain(value);
  });

  it('rejects malformed JSON and oversized bodies with fixed classes', async () => {
    const { POST } = await loadRoute();
    const bad = await POST(post('{"agent_id": oops'));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'invalid_json' });
    const big = await POST(post({ ...base, pad: 'x'.repeat(5000) }));
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ error: 'body_too_large' });
  });

  it('exposes no update or delete handlers (append-only)', async () => {
    const mod = (await loadRoute()) as Record<string, unknown>;
    expect(Object.keys(mod).filter((k) => /^[A-Z]+$/.test(k))).toEqual(['POST']);
  });
});
