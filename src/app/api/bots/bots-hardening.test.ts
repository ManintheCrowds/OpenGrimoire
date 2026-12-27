import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

const mocks = vi.hoisted(() => ({ cookies: vi.fn(), verifyAdminSessionToken: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: mocks.cookies }));
vi.mock('@/lib/auth/session', () => ({
  OPENGRIMOIRE_SESSION_COOKIE: 'opengrimoire_session',
  verifyAdminSessionToken: mocks.verifyAdminSessionToken,
}));

const WRITE_KEY = 'placeholder-alignment-key';
const READ_KEY = 'placeholder-read-key';
const START = new Date('2026-06-01T12:00:00.000Z');
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const ORIGINAL_DB_PATH = process.env.OPENGRIMOIRE_DB_PATH;
const base = { bot_id: 'demo-builder', name: 'Demo Builder', lane: 'builder' };

let tempDir: string;
let infoSpy: MockInstance<typeof console.info>;
let routes: {
  write: typeof import('./heartbeat/route');
  list: typeof import('./route');
  detail: typeof import('./[id]/route');
  team: typeof import('../team/v1/status/route');
};

async function checked(response: Response): Promise<Response> {
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  return response;
}

async function post(body: unknown, headers: Record<string, string> = { 'x-alignment-context-key': WRITE_KEY }) {
  return checked(
    await routes.write.POST(
      new Request('http://localhost/api/bots/heartbeat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
    ),
  );
}

async function list(query = '', headers: Record<string, string> = { 'x-brain-map-key': READ_KEY }) {
  return checked(await routes.list.GET(new Request('http://localhost/api/bots' + query, { headers })));
}

async function detail(id: string, headers: Record<string, string> = { 'x-brain-map-key': READ_KEY }) {
  return checked(
    await routes.detail.GET(new Request('http://localhost/api/bots/' + encodeURIComponent(id), { headers }), {
      params: Promise.resolve({ id }),
    }),
  );
}

async function team(agent_id: string, state: string | null, waiting = false) {
  const res = await routes.team.POST(
    new Request('http://localhost/api/team/v1/status', {
      method: 'POST',
      headers: { 'x-alignment-context-key': WRITE_KEY },
      body: JSON.stringify({
        agent_id,
        name: 'Demo Team Agent',
        state,
        task: 'Sample task',
        blocker: state === 'blocked' ? 'Sample blocker' : null,
        waiting_on_andre: { flag: waiting, ask: waiting ? 'Review sample' : null },
      }),
    }),
  );
  expect(res.status).toBe(201);
}

async function db() {
  return (await import('@/db/client')).getSqlite();
}

async function rows(): Promise<Record<string, unknown>[]> {
  return (await db()).prepare('SELECT * FROM bot_profile_records ORDER BY seq').all() as Record<string, unknown>[];
}

function advance(ms: number) {
  vi.setSystemTime(new Date(START.getTime() + ms));
}

async function ids(query: string): Promise<string[]> {
  const res = await list(query);
  expect(res.status).toBe(200);
  const body = await res.json();
  return body.bots.map((bot: { bot_id: string }) => bot.bot_id).sort();
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  vi.resetModules();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opengrimoire-bots-'));
  process.env.OPENGRIMOIRE_DB_PATH = path.join(tempDir, 'opengrimoire.sqlite');
  vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', WRITE_KEY);
  vi.stubEnv('BRAIN_MAP_SECRET', READ_KEY);
  vi.stubEnv('OPENGRIMOIRE_DASHBOARD_READ_KEY', 'placeholder-dashboard-key');
  vi.stubEnv('OPENGRIMOIRE_ALLOW_NONLOOPBACK', '');
  mocks.cookies.mockResolvedValue({ get: () => undefined });
  mocks.verifyAdminSessionToken.mockResolvedValue(null);
  infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
  routes = {
    write: await import('./heartbeat/route'),
    list: await import('./route'),
    detail: await import('./[id]/route'),
    team: await import('../team/v1/status/route'),
  };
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


describe('Bestiary sticky personal classification', () => {
  it('rejects public reclassification through the shared write key', async () => {
    const personal = { ...base, bot_id: 'demo-personal', lane: 'personal' };
    expect((await post(personal)).status).toBe(201);

    for (const attempt of [
      { ...personal, visibility: 'public' },
      { ...personal, lane: 'other', visibility: 'public' },
    ]) {
      const res = await post(attempt);
      expect([400, 409]).toContain(res.status);
    }
    const res = await post({ ...personal, lane: 'other', visibility: 'public' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'personal_lane_locked', field: 'visibility' });
    expect(await rows()).toHaveLength(1);

    // Moving to another lane privately does not remove the protection.
    expect((await post({ ...personal, lane: 'other' })).status).toBe(201);
    expect((await post({ ...personal, lane: 'builder', visibility: 'public' })).status).toBe(409);
    expect(await ids('?visibility=public')).toEqual([]);
  });

  it('rejects replay of a public snapshot recorded before the bot became personal', async () => {
    const published = { ...base, visibility: 'public', heartbeat_id: 'heartbeat-public' };
    expect((await post(published)).status).toBe(201);
    expect((await post({ ...base, lane: 'personal' })).status).toBe(201);
    const replay = await post(published);
    expect(replay.status).toBe(409);
    expect((await replay.json()).error).toBe('personal_lane_locked');
    expect(await ids('?visibility=public')).toEqual([]);
  });

  it('keeps the classification after profile retention expires', async () => {
    const repo = await import('@/lib/storage/repositories/bot-profiles');
    expect((await post({ ...base, lane: 'personal' })).status).toBe(201);
    advance(91 * DAY);
    expect(repo.pruneExpiredBotProfiles()).toBe(1);
    expect((await post({ ...base, visibility: 'public' })).status).toBe(409);
  });

  it('allows publication only after the local operator releases the bot', async () => {
    const repo = await import('@/lib/storage/repositories/bot-profiles');
    expect((await post({ ...base, lane: 'personal' })).status).toBe(201);
    const forged = await post({ ...base, visibility: 'public', release_personal: true });
    expect(forged.status).toBe(400);
    expect(repo.releasePersonalBot(base.bot_id)).toBe(true);
    expect(await ids('?visibility=public')).toEqual([]);
    expect((await post({ ...base, visibility: 'public' })).status).toBe(201);
    expect(await ids('?visibility=public')).toEqual([base.bot_id]);

    expect((await post({ ...base, lane: 'personal' })).status).toBe(201);
    expect(repo.isPersonalBot(base.bot_id)).toBe(true);
  });

  it('enforces the restriction in SQLite and hides legacy public snapshots', async () => {
    const sqlite = await db();
    expect((await post({ ...base, visibility: 'public' })).status).toBe(201);
    // Simulate a legacy database in which a personal bot was later published.
    sqlite.prepare('INSERT INTO bot_personal_classifications (bot_id) VALUES (?)').run(base.bot_id);
    expect(await ids('?visibility=public')).toEqual([]);
    expect(await ids('?visibility=private')).toEqual([base.bot_id]);
    expect((await (await detail(base.bot_id)).json()).bot.visibility).toBe('private');

    const copy = (await rows())[0];
    expect(() =>
      sqlite
        .prepare(
          "INSERT INTO bot_profile_records (id, schema_version, bot_id, name, lane, provenance, visibility, payload_hash, received_at) VALUES ('legacy-copy', 1, ?, 'Demo', 'builder', 'live', 'public', 'x', ?)",
        )
        .run(copy.bot_id, START.toISOString()),
    ).toThrow(/personal_lane_locked/);
  });

  it('backfills personal classifications from an existing database', async () => {
    const sqlite = await db();
    expect((await post({ ...base, lane: 'personal' })).status).toBe(201);
    sqlite.exec(
      'DROP TRIGGER bot_profile_records_personal_guard; DROP TRIGGER bot_profile_records_personal_mark; DROP TABLE bot_personal_classifications;',
    );
    sqlite.close();
    vi.resetModules();
    const repo = await import('@/lib/storage/repositories/bot-profiles');
    expect(repo.isPersonalBot(base.bot_id)).toBe(true);
    expect(repo.releasePersonalBot(base.bot_id)).toBe(true);

    // Reopening must not restore a classification that the operator released.
    (await db()).close();
    vi.resetModules();
    const reopened = await import('@/lib/storage/repositories/bot-profiles');
    expect(reopened.isPersonalBot(base.bot_id)).toBe(false);
  });
});

describe('Bestiary public projection', () => {
  it('returns only allowlisted display fields for public list and detail reads', async () => {
    await team('demo-builder', 'blocked', true);
    expect(
      (
        await post({
          ...base,
          visibility: 'public',
          current_work: 'Internal sample work',
          active_routines_count: 2,
          open_prs: [{ repo: 'OpenGrimoire', number: 1, draft: false, ci_state: 'success' }],
          pending_approvals: [
            { id: 'approval-1', kind: 'other', summary: 'Internal approval', target: { type: 'none' }, created_at: START.toISOString() },
          ],
          skills: ['testing'],
          handoff_targets: ['demo-private'],
          sprite_ref: '/sprites/opengrimoire-agent/',
        })
      ).status,
    ).toBe(201);
    expect((await post({ ...base, bot_id: 'demo-private', name: 'Private Demo' })).status).toBe(201);

    const res = await list('?visibility=public');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.projection).toBe('public');
    expect(body.bots).toHaveLength(1);
    const expected = [
      'active_now', 'bot_id', 'effective_status', 'freshness', 'lane', 'name', 'projection',
      'provenance', 'schema_version', 'sprite_fallback', 'sprite_ref', 'sprite_state',
      'sprite_static', 'state_known', 'status_label', 'visibility',
    ];
    expect(Object.keys(body.bots[0]).sort()).toEqual(expected);
    expect(body.summary).not.toHaveProperty('needs_andre');

    const publicDetail = async (id: string) =>
      checked(
        await routes.detail.GET(
          new Request('http://localhost/api/bots/' + id + '?visibility=public', {
            headers: { 'x-brain-map-key': READ_KEY },
          }),
          { params: Promise.resolve({ id }) },
        ),
      );
    const detailBody = await (await publicDetail('demo-builder')).json();
    expect(Object.keys(detailBody.bot).sort()).toEqual(expected);
    expect(detailBody).not.toHaveProperty('history');
    expect((await publicDetail('demo-private')).status).toBe(404);

    const serialized = JSON.stringify([body, detailBody]);
    for (const secret of ['Sample task', 'Sample blocker', 'Review sample', 'Internal sample work', 'Internal approval', 'demo-private']) {
      expect(serialized).not.toContain(secret);
    }
    expect((await list('?visibility=public&has_pending_approvals=true')).status).toBe(400);

    const operator = await (await list()).json();
    expect(operator.bots.find((bot: { bot_id: string }) => bot.bot_id === 'demo-builder').task).toBe('Sample task');
  });
});

describe('Bestiary write rate limits', () => {
  it('limits writes per bot and returns Retry-After', async () => {
    const { BOTS_RATE_PER_BOT } = await import('@/lib/bots/rate-limit');
    for (let i = 0; i < BOTS_RATE_PER_BOT; i++) {
      expect([200, 201]).toContain((await post(base)).status);
    }
    advance(15_000);
    const limited = await post({ ...base, current_work: 'Over the limit' });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('45');
    expect(await limited.json()).toEqual({ error: 'rate_limited' });
    expect(await rows()).toHaveLength(1);

    expect((await post({ ...base, bot_id: 'demo-scout' })).status).toBe(201);
    advance(60_000);
    expect((await post({ ...base, current_work: 'After the window' })).status).toBe(201);
  });

  it('limits all authenticated writes globally without counting unauthenticated requests', async () => {
    const { BOTS_RATE_GLOBAL } = await import('@/lib/bots/rate-limit');
    expect((await post(base, {})).status).toBe(401);
    for (let i = 0; i < BOTS_RATE_GLOBAL; i++) {
      expect((await post('{')).status).toBe(400);
    }
    const limited = await post(base);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await post(base, {})).status).toBe(401);
    expect(await rows()).toHaveLength(0);
  });

  it('bounds tracked bots and fails closed when capacity is exhausted', async () => {
    const { createBotRateLimiter } = await import('@/lib/bots/rate-limit');
    const limiter = createBotRateLimiter({ maxTracked: 2, windowMs: 1000, perBot: 1 });
    expect(limiter.takeBot('a', 0).ok).toBe(true);
    expect(limiter.takeBot('b', 0).ok).toBe(true);
    expect(limiter.takeBot('c', 10)).toEqual({ ok: false, retryAfter: 1 });
    expect(limiter.takeBot('a', 10).ok).toBe(false);
    expect(limiter.takeBot('c', 1000).ok).toBe(true);
  });
});

describe('Bestiary list pagination', () => {
  it('uses a default page size and traverses filtered pages with cursors', async () => {
    const repo = await import('@/lib/storage/repositories/bot-profiles');
    const entries = Array.from({ length: 53 }, (_, i) => ({
      bot_id: 'demo-' + String(i).padStart(2, '0'),
      name: 'Demo ' + String(i).padStart(2, '0'),
      lane: i % 2 === 0 ? 'builder' : 'scout',
      visibility: 'public',
    }));
    repo.seedBotProfiles(entries);

    const first = await (await list()).json();
    expect(first.limit).toBe(50);
    expect(first.bots).toHaveLength(50);
    expect(first.summary.total).toBe(53);
    expect(typeof first.next_cursor).toBe('string');
    const second = await (await list('?cursor=' + encodeURIComponent(first.next_cursor))).json();
    expect(second.bots).toHaveLength(3);
    expect(second.next_cursor).toBeNull();

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = '?lane=builder&visibility=public&limit=10' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
      const page = await (await list(query)).json();
      expect(page.bots.length).toBeLessThanOrEqual(10);
      for (const bot of page.bots) {
        expect(bot.lane).toBe('builder');
        expect(bot.projection).toBe('public');
        seen.push(bot.bot_id);
      }
      cursor = page.next_cursor;
    } while (cursor);
    expect(seen).toEqual(entries.filter((_, i) => i % 2 === 0).map((e) => e.bot_id));

    const max = await (await list('?limit=200')).json();
    expect(max.bots).toHaveLength(53);
    expect(max.next_cursor).toBeNull();
  });

  it.each([
    '?limit=0',
    '?limit=201',
    '?limit=-1',
    '?limit=1.5',
    '?limit=',
    '?limit=abc',
    '?limit=1&limit=2',
    '?cursor=',
    '?cursor=not-a-cursor',
    '?cursor=a&cursor=b',
  ])('rejects invalid pagination %s', async (query) => {
    const res = await list(query);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('invalid_pagination');
  });
});

describe('Bestiary reserved identifier', () => {
  it.each(['heartbeat', 'HEARTBEAT', 'HeartBeat', ' heartbeat '])('rejects reserved id %j', async (id) => {
    const res = await post({ ...base, bot_id: id });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_agent_id', field: 'bot_id' });
    expect(await rows()).toHaveLength(0);
    const { isBotId } = await import('@/lib/bots/schema');
    expect(isBotId(id)).toBe(false);
  });

  it('allows identifiers that merely contain the reserved word', async () => {
    expect((await post({ ...base, bot_id: 'heartbeat-demo' })).status).toBe(201);
  });
});

describe('Bestiary operator priority and triage filters', () => {
  async function arrange() {
    await team('demo-z-offline', 'waiting', true);
    await team('demo-a-offline', 'working', false);
    advance(DAY + 60 * MIN);
    await team('demo-z-stale', 'waiting', true);
    await team('demo-a-stale', 'working', false);
    advance(DAY + 4 * 60 * MIN);
    await team('demo-blocked', 'blocked', false);
    await team('demo-active', 'working', false);
    await team('demo-idle', 'idle', false);
  }

  it('puts stale and offline bots waiting on the operator first, including on the first page', async () => {
    await arrange();
    const body = await (await list()).json();
    const order = body.bots.map((bot: { bot_id: string }) => bot.bot_id);
    expect(order).toEqual([
      'demo-z-offline',
      'demo-z-stale',
      'demo-blocked',
      'demo-active',
      'demo-idle',
      'demo-a-offline',
      'demo-a-stale',
    ]);
    expect(body.bots[0].effective_status).toBe('offline');
    expect(body.bots[1].effective_status).toBe('stale');
    expect(body.bots[0].needs_andre).toBe(true);

    const first = await (await list('?limit=2')).json();
    expect(first.bots.map((bot: { bot_id: string }) => bot.bot_id)).toEqual(['demo-z-offline', 'demo-z-stale']);
    const second = await (await list('?limit=2&cursor=' + encodeURIComponent(first.next_cursor))).json();
    expect(second.bots.map((bot: { bot_id: string }) => bot.bot_id)).toEqual(['demo-blocked', 'demo-active']);
  });

  it('filters each triage category to match its summary count', async () => {
    await arrange();
    const all = await (await list()).json();
    const cases = [
      ['active_now', 'active_now'],
      ['needs_operator', 'needs_andre'],
      ['blocked', 'blocked'],
      ['stale_or_offline', 'stale_or_offline'],
    ] as const;
    for (const [triage, count] of cases) {
      const res = await list('?triage=' + triage);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.bots).toHaveLength(all.summary[count]);
      expect(body.summary.total).toBe(all.summary[count]);
      expect(body.kpi_summary).toEqual(all.kpi_summary);
    }
    expect(await ids('?triage=needs_operator')).toEqual(['demo-z-offline', 'demo-z-stale']);
    expect((await list('?triage=unknown')).status).toBe(400);
    expect((await list('?triage=blocked&triage=active_now')).status).toBe(400);
  });

  it('keeps operator waiting state out of public triage filters and ordering', async () => {
    await team('demo-z-waiting', 'waiting', true);
    await team('demo-a-active', 'working', false);
    expect((await post({ ...base, bot_id: 'demo-z-waiting', name: 'Z Waiting', visibility: 'public' })).status).toBe(201);
    expect((await post({ ...base, bot_id: 'demo-a-active', name: 'A Active', visibility: 'public' })).status).toBe(201);

    expect((await list('?visibility=public&triage=needs_operator')).status).toBe(400);
    const body = await (await list('?visibility=public')).json();
    expect(body.bots.map((bot: { bot_id: string }) => bot.bot_id)).toEqual(['demo-a-active', 'demo-z-waiting']);
    expect(body.kpi_summary).not.toHaveProperty('needs_andre');
    expect(await ids('?visibility=public&triage=active_now')).toEqual(['demo-a-active']);
  });
});
