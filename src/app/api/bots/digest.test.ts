import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HISTORY_SCAN_LIMIT } from '@/lib/storage/history-bounds';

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

  it.each(['digest', 'replay', 'DIGEST', 'Replay', ' digest ', ' replay '])(
    'rejects reserved bot identifier %j',
    async (id) => {
      const body = { bot_id: id, name: 'Reserved Bot', lane: 'builder' };
      expect(schema.isReservedBotId(id)).toBe(true);
      expect(schema.validateBotHeartbeat(body).ok).toBe(false);
      expect(schema.validateStoredBotProfile(body).ok).toBe(false);
      expect(schema.isBotId(id)).toBe(false);
    },
  );

  it('enforces reserved identifiers in the database', async () => {
    profile(1);
    const sqlite = await db();
    for (const id of ['digest', 'replay']) {
      expect(() =>
        sqlite.prepare(
          "INSERT INTO bot_profile_records (id, schema_version, bot_id, name, lane, provenance, received_at, payload_hash) VALUES (?, 1, ?, 'Reserved', 'builder', 'live', ?, 'x')",
        ).run('reserved-' + id, id, START.toISOString()),
      ).toThrow(/reserved bot id/);
    }
  });

  it.each(['', '?visibility=public', '?visibility=private', '?window=24h'])(
    'serves a strictly read-only digest for %j',
    async (query) => {
      profile(24 * 91);
      const sqlite = await db();
      const before = sqlite.prepare('SELECT total_changes() AS n').get();
      const response = await get(query);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.schema_version).toBe(1);
      expect(body.interval).toBeDefined();
      expect(body.bot).toBeUndefined();
      expect(sqlite.prepare('SELECT total_changes() AS n').get()).toEqual(before);
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM bot_profile_records').get()).toEqual({ n: 1 });
    },
  );

  it('clamps old digest intervals to 90 days without deleting stored history', async () => {
    status(24 * 120, { agent_id: 'old-agent', name: 'Old Agent' });
    status(24 * 10, { agent_id: 'recent-agent', name: 'Recent Agent' });
    const d = await digest('?since=1970-01-01T00:00:00Z');
    const cutoff = new Date(START.getTime() - 90 * 24 * HOUR).toISOString();
    expect(d.interval.since).toBe(cutoff);
    expect(d.interval.since_clamped).toBe(true);
    expect(d.interval.requested_since).toBe('1970-01-01T00:00:00.000Z');
    expect(d.interval.retention_gap).toBe(true);
    expect(d.items.map((i) => i.bot_id)).toEqual(['recent-agent']);
    const sqlite = await db();
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM team_status_records').get()).toEqual({ n: 2 });
  });

  it('limits history reads in SQL and reports truncation', async () => {
    profile(3, { visibility: 'public' });
    const sqlite = await db();
    const insertTeam = sqlite.prepare(
      "INSERT INTO team_status_records (id, schema_version, agent_id, name, task, state, source, received_at) VALUES (?, 1, 'private-agent', 'Private Agent', ?, 'working', 'manual', ?)",
    );
    sqlite.transaction(() => {
      for (let i = 0; i < HISTORY_SCAN_LIMIT + 5; i++) {
        insertTeam.run('bulk-team-' + i, 'Task ' + i, new Date(START.getTime() - HOUR + i).toISOString());
      }
    })();
    const insertProfile = sqlite.prepare(
      "INSERT INTO bot_profile_records (id, schema_version, bot_id, name, lane, provenance, visibility, received_at, payload_hash) VALUES (?, 1, 'private-agent', 'Private Agent', 'builder', 'live', 'private', ?, 'x')",
    );
    sqlite.transaction(() => {
      for (let i = 0; i < HISTORY_SCAN_LIMIT + 5; i++) {
        insertProfile.run('bulk-profile-' + i, new Date(START.getTime() - HOUR + i).toISOString());
      }
    })();

    const sql: string[] = [];
    const original = sqlite.prepare.bind(sqlite);
    vi.spyOn(sqlite, 'prepare').mockImplementation(((source: string) => {
      sql.push(source);
      return original(source);
    }) as typeof sqlite.prepare);

    const d = await digest();
    expect(d.truncated).toBe(true);
    expect(d.coverage.truncated).toBe(true);
    expect(d.coverage.row_limit).toBe(HISTORY_SCAN_LIMIT);
    const historySql = sql.filter((q) => /FROM (bot_profile_records|team_status_records) t/.test(q));
    expect(historySql.length).toBeGreaterThanOrEqual(4);
    expect(historySql.every((q) => q.includes('LIMIT ?'))).toBe(true);

    const since = new Date(START.getTime() - 24 * HOUR).toISOString();
    expect(profiles.listBotProfilesForDigest(since, START).length).toBeLessThanOrEqual(HISTORY_SCAN_LIMIT * 2);
    expect(team.listTeamStatusForDigest(since, START.toISOString())).toHaveLength(HISTORY_SCAN_LIMIT);
    expect(profiles.listRetainedBotProfilesForDigest(START)).toHaveLength(HISTORY_SCAN_LIMIT);

    const pub = await digest('?window=24h&visibility=public');
    expect(pub.truncated).toBe(false);
    expect(pub.coverage.truncated).toBe(false);
    expect(pub.items.map((i) => i.bot_id)).toEqual(['demo-builder']);
    expect(JSON.stringify(pub)).not.toContain('private-agent');
  });
});
