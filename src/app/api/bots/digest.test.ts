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

const HOUR = 60 * 60_000;
const READ_KEY = 'placeholder-read-key';
const START = new Date('2026-06-01T12:00:00.000Z');
const ORIGINAL_DB_PATH = process.env.OPENGRIMOIRE_DB_PATH;


let tempDir: string;

let route: typeof import('./digest/route');
let profiles: typeof import('@/lib/storage/repositories/bot-profiles');
let team: typeof import('@/lib/storage/repositories/team-status');
let schema: typeof import('@/lib/bots/schema');

async function db() {
  return (await import('@/db/client')).getSqlite();
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  vi.resetModules();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opengrimoire-bots-'));
  process.env.OPENGRIMOIRE_DB_PATH = path.join(tempDir, 'opengrimoire.sqlite');
  vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', 'placeholder-alignment-key');
  vi.stubEnv('BRAIN_MAP_SECRET', READ_KEY);
  vi.stubEnv('OPENGRIMOIRE_DASHBOARD_READ_KEY', 'placeholder-dashboard-key');
  vi.stubEnv('OPENGRIMOIRE_ALLOW_NONLOOPBACK', '');
  mocks.cookies.mockResolvedValue({ get: () => undefined });
  mocks.verifyAdminSessionToken.mockResolvedValue(null);
  vi.spyOn(console, 'info').mockImplementation(() => {});
  route = await import('./digest/route');
  profiles = await import('@/lib/storage/repositories/bot-profiles');
  team = await import('@/lib/storage/repositories/team-status');
  schema = await import('@/lib/bots/schema');
});

afterEach(async () => {
  try {
    (await db()).close();
  } catch {
    /* already closed */
  }
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  if (ORIGINAL_DB_PATH === undefined) delete process.env.OPENGRIMOIRE_DB_PATH;
  else process.env.OPENGRIMOIRE_DB_PATH = ORIGINAL_DB_PATH;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function profile(hoursAgo: number, extra: Record<string, unknown> = {}) {
  const parsed = schema.validateStoredBotProfile({
    bot_id: 'demo-builder', name: 'Demo Builder', lane: 'builder', ...extra,
  });
  if (!parsed.ok) throw new Error('invalid fixture: ' + parsed.errorClass);
  return profiles.appendBotProfileRecord(parsed.value, {
    now: new Date(START.getTime() - hoursAgo * HOUR),
    seed: parsed.value.profile.provenance === 'seed',
  });
}

function status(hoursAgo: number, extra: Partial<import('@/lib/team/schema').TeamStatusInput> = {}) {
  return team.appendTeamStatusRecord({
    agent_id: 'demo-builder',
    name: 'Demo Builder',
    topic: null,
    task: 'Initial task',
    state: 'working',
    blocker: null,
    waiting_on_andre: null,
    last_activity_at: null,
    ...extra,
  }, 'manual', new Date(START.getTime() - hoursAgo * HOUR));
}

async function get(query = '', headers: Record<string, string> = { 'x-brain-map-key': READ_KEY }, host = 'http://localhost') {
  const response = await route.GET(new Request(host + '/api/bots/digest' + query, { headers }));
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  return response;
}

async function digest(query = '?window=24h') {
  const response = await get(query);
  expect(response.status).toBe(200);
  return (await response.json()) as import('@/lib/bots/digest-format').Digest;
}

describe('GET /api/bots/digest', () => {
  it('returns an empty digest for an empty store', async () => {
    const d = await digest();
    expect(d.items).toEqual([]);
    expect(d.recorded_changes).toBe(0);
    expect(d.coverage.has_records).toBe(false);
  });

  it('supports since, 8h, 24h, and 7d windows', async () => {
    profile(100, { bot_id: 'week-bot', name: 'Week Bot' });
    profile(20, { bot_id: 'day-bot', name: 'Day Bot' });
    profile(4, { bot_id: 'hour-bot', name: 'Hour Bot' });
    profile(1, { bot_id: 'recent-bot', name: 'Recent Bot' });

    const names = async (q: string) => (await digest(q)).items.map((i) => i.bot_id).sort();
    expect(await names('?window=8h')).toEqual(['hour-bot', 'recent-bot']);
    expect(await names('?window=24h')).toEqual(['day-bot', 'hour-bot', 'recent-bot']);
    expect(await names('?window=7d')).toEqual(['day-bot', 'hour-bot', 'recent-bot', 'week-bot']);
    const since = new Date(START.getTime() - 2 * HOUR).toISOString();
    const d = await digest('?since=' + encodeURIComponent(since));
    expect(d.items.map((i) => i.bot_id)).toEqual(['recent-bot']);
    expect(d.interval.window).toBe('since');
    expect(d.interval.elapsed).toBe('2 hours');
    expect(d.interval.until_ct).toBe('Jun 1, 2026, 7:00 AM CT');
    expect((await digest('?since=' + encodeURIComponent('2026-06-01T05:00:00-05:00'))).interval.since).toBe(since);
    expect((await get('')).status).toBe(200);
  });

  it.each([
    '?window=1h',
    '?window=',
    '?window=8h&window=24h',
    '?since=2026-06-01T00:00:00Z&window=8h',
    '?since=invalid',
    '?since=2026-06-01T00:00:00',
    '?since=2026-06-02T00:00:00Z',
    '?since=2026-02-30T00:00:00Z',
    '?visibility=secret',
    '?visibility=public&visibility=private',
    '?unknown=value',
  ])('rejects invalid query %s', async (query) => {
    const response = await get(query);
    expect(response.status).toBe(400);
  });

  it('uses the same authentication and loopback guard as the Bestiary', async () => {
    expect((await get('?window=24h', {})).status).toBe(401);
    expect((await get('?window=24h', { 'x-brain-map-key': 'wrong' })).status).toBe(401);
    expect((await get('?window=24h', { 'x-dashboard-read-key': 'placeholder-dashboard-key' })).status).toBe(403);
    expect((await get('?window=24h', { 'x-brain-map-key': READ_KEY }, 'http://example.com')).status).toBe(403);
    expect((await get('?window=invalid', {})).status).toBe(401);
  });

  it('refuses write methods', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const) {
      const response = await route[method](new Request('http://localhost/api/bots/digest', { method }));
      expect(response.status).toBe(405);
      expect(response.headers.get('Allow')).toBe('GET');
    }
  });

  it('reads both stores without changing stored records', async () => {
    profile(30, { current_work: 'Initial task' });
    status(30);
    status(3, { state: 'blocked', blocker: 'Dependency unavailable' });
    status(2, { state: 'blocked', blocker: 'Dependency unavailable' });
    profile(1, { current_work: 'Changed task' });
    const sqlite = await db();
    const before = JSON.stringify([
      sqlite.prepare('SELECT * FROM bot_profile_records').all(),
      sqlite.prepare('SELECT * FROM team_status_records').all(),
    ]);
    const d = await digest();
    expect(d.items.map((i) => i.kind).sort()).toEqual(['blocked', 'task_changed']);
    expect(d.routine.repeated_heartbeats).toBe(1);
    const after = JSON.stringify([
      sqlite.prepare('SELECT * FROM bot_profile_records').all(),
      sqlite.prepare('SELECT * FROM team_status_records').all(),
    ]);
    expect(after).toBe(before);
  });

  it('handles a database without the team status table', async () => {
    profile(1);
    (await db()).exec('DROP TABLE team_status_records');
    const d = await digest();
    expect(d.items.some((i) => i.kind === 'new_bot')).toBe(true);
    expect(d.coverage.team_status_available).toBe(false);
  });

  it('excludes private, personal, and historical private data from the public projection', async () => {
    profile(10, {
      name: 'Hidden Earlier Name',
      current_work: 'Hidden earlier work',
      visibility: 'private',
    });
    status(9, { state: 'blocked', blocker: 'Hidden earlier blocker' });
    profile(8, {
      visibility: 'public',
      current_work: 'Hidden public-bot work',
      pending_approvals: [{
        id: 'hidden-approval', kind: 'other', summary: 'Hidden approval',
        target: { type: 'none' }, created_at: START.toISOString(),
      }],
    });
    status(7, {
      state: 'working',
      task: 'Hidden team task',
      waiting_on_andre: { flag: true, ask: 'Hidden operator ask' },
    });
    profile(6, { bot_id: 'private-bot', name: 'Private Bot', visibility: 'private' });
    profile(5, { bot_id: 'personal-bot', name: 'Personal Bot', lane: 'personal' });
    status(4, { agent_id: 'team-only', name: 'Team Only Bot' });
    profile(3, { bot_id: 'withdrawn-bot', name: 'Withdrawn Bot', visibility: 'public' });
    profile(2, { bot_id: 'withdrawn-bot', name: 'Withdrawn Bot', visibility: 'private' });

    const operator = await digest();
    expect(JSON.stringify(operator)).toContain('Private Bot');
    expect(operator.counts.needs_operator).toBeGreaterThan(0);

    const pub = await digest('?window=24h&visibility=public');
    expect(pub.projection).toBe('public');
    expect(pub.items.length).toBeGreaterThan(0);
    expect(new Set(pub.items.map((i) => i.bot_id))).toEqual(new Set(['demo-builder']));
    const text = JSON.stringify(pub);
    for (const hidden of [
      'Hidden', 'hidden', 'Private Bot', 'private-bot', 'Personal Bot', 'personal-bot',
      'Team Only Bot', 'team-only', 'Withdrawn Bot', 'withdrawn-bot', 'needs_andre', 'waiting_on_andre',
    ]) {
      expect(text).not.toContain(hidden);
    }
    expect(pub.counts.needs_operator).toBe(0);

    const privateOnly = await digest('?window=24h&visibility=private');
    expect(privateOnly.items.some((i) => i.bot_id === 'demo-builder')).toBe(false);
    expect(privateOnly.items.some((i) => i.bot_id === 'private-bot')).toBe(true);
  });

  it('does not let private-only changes affect public counts', async () => {
    profile(5, { visibility: 'public', current_work: 'First private task' });
    const before = await digest('?window=24h&visibility=public');
    profile(4, { visibility: 'public', current_work: 'Second private task' });
    profile(3, { bot_id: 'private-bot', name: 'Private Bot' });
    status(2, { task: 'Private team task', state: null });
    const after = await digest('?window=24h&visibility=public');

    // The new team record is the first public status observation, so compare a further private update.
    status(1, { task: 'Another private team task', state: null });
    const later = await digest('?window=24h&visibility=public');
    expect(later).toEqual(after);
    expect(before.recorded_changes).toBe(1);
    expect(after.items.filter((i) => i.source === 'profile')).toHaveLength(1);
  });

  it('honors sticky personal classification in the public projection', async () => {
    profile(2, { visibility: 'public' });
    (await db()).prepare('INSERT INTO bot_personal_classifications (bot_id) VALUES (?)').run('demo-builder');
    const pub = await digest('?window=24h&visibility=public');
    expect(pub.items).toEqual([]);
    expect(pub.recorded_changes).toBe(0);
  });

  it('summarizes explicitly loaded seed data', async () => {
    const seed = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'docs/examples/bot-profiles.seed.json'), 'utf8'));
    profiles.seedBotProfiles(seed, new Date(START.getTime() - HOUR));
    const d = await digest();
    expect(d.counts.needs_operator).toBe(1);
    expect(d.items.some((i) => i.kind === 'completed')).toBe(true);
  });

  it('preserves detail access for a pre-existing bot named digest', async () => {
    profile(1, { bot_id: 'digest', name: 'Existing Digest Bot' });
    const legacy = await get('');
    expect(legacy.status).toBe(200);
    expect((await legacy.json()).bot.bot_id).toBe('digest');
    const d = await digest('?window=24h');
    expect(d.items.some((i) => i.bot_id === 'digest')).toBe(true);
  });
});
