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

describe('bot authentication and transport', () => {
  it('enforces the write gate', async () => {
    expect((await post(base, {})).status).toBe(401);
    expect((await post(base, { 'x-alignment-context-key': 'wrong' })).status).toBe(401);
    expect((await post(base, { 'x-brain-map-key': READ_KEY })).status).toBe(401);
    expect(
      (await post(base, { 'x-alignment-context-key': WRITE_KEY, 'x-dashboard-read-key': 'placeholder-dashboard-key' })).status,
    ).toBe(403);
    const query = await checked(
      await routes.write.POST(
        new Request('http://localhost/api/bots/heartbeat?x-alignment-context-key=' + WRITE_KEY, {
          method: 'POST',
          body: JSON.stringify(base),
        }),
      ),
    );
    expect(query.status).toBe(401);
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', '');
    expect((await post(base)).status).toBe(503);
    expect(await rows()).toHaveLength(0);
  });

  it('enforces the read gate and accepts an operator session', async () => {
    await post(base);
    const denied: Record<string, string>[] = [{}, { 'x-brain-map-key': 'wrong' }, { 'x-alignment-context-key': WRITE_KEY }];
    for (const headers of denied) {
      expect((await list('', headers)).status).toBe(401);
      expect((await detail('demo-builder', headers)).status).toBe(401);
    }
    const dashboard = { 'x-dashboard-read-key': 'placeholder-dashboard-key' };
    expect((await list('', dashboard)).status).toBe(403);
    expect((await detail('demo-builder', dashboard)).status).toBe(403);

    mocks.cookies.mockResolvedValue({ get: () => ({ value: 'placeholder-session' }) });
    mocks.verifyAdminSessionToken.mockResolvedValue({ sub: 'operator-placeholder' });
    expect((await list('', {})).status).toBe(200);
    expect((await detail('demo-builder', {})).status).toBe(200);

    vi.stubEnv('BRAIN_MAP_SECRET', '');
    expect((await list()).status).toBe(503);
    expect((await detail('demo-builder')).status).toBe(503);
  });

  it('refuses non-loopback hosts unless the existing opt-in is set', async () => {
    const req = () => new Request('http://example.invalid/api/bots', { headers: { 'x-brain-map-key': READ_KEY } });
    expect((await checked(await routes.list.GET(req()))).status).toBe(403);
    expect((await post(base, { 'x-alignment-context-key': WRITE_KEY, host: 'example.invalid' })).status).toBe(403);
    vi.stubEnv('OPENGRIMOIRE_ALLOW_NONLOOPBACK', '1');
    expect((await checked(await routes.list.GET(req()))).status).toBe(200);
  });

  it('sets private no-store on unsupported methods and middleware refusals', async () => {
    await checked(await routes.write.GET(new Request('http://localhost/api/bots/heartbeat')));
    await checked(await routes.list.DELETE(new Request('http://localhost/api/bots', { method: 'DELETE' })));
    const { middleware } = await import('@/middleware');
    const res = middleware(
      new NextRequest('http://localhost/api/bots', {
        headers: { 'x-dashboard-read-key': 'placeholder-dashboard-key' },
      }),
    );
    expect(res.status).toBe(403);
    await checked(res);
  });

  it('accepts exactly 16 KiB and rejects larger raw bodies before parsing', async () => {
    const json = JSON.stringify(base);
    const exact = json + ' '.repeat(16384 - Buffer.byteLength(json));
    expect((await post(exact)).status).toBe(201);

    const oversized = await post('x'.repeat(16385));
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toEqual({ error: 'body_too_large' });

    expect((await post(json, { 'x-alignment-context-key': WRITE_KEY, 'content-length': '16385' })).status).toBe(413);
    expect((await post(exact + ' ', { 'x-alignment-context-key': WRITE_KEY, 'content-length': '1' })).status).toBe(413);

    const multibyte = JSON.stringify({ ...base, name: 'é'.repeat(8200) });
    expect(multibyte.length).toBeLessThan(16384);
    expect((await post(multibyte)).status).toBe(413);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(10000).fill(32));
        controller.enqueue(new Uint8Array(10000).fill(32));
        controller.close();
      },
    });
    const streamed = await checked(
      await routes.write.POST(
        new Request('http://localhost/api/bots/heartbeat', {
          method: 'POST',
          headers: { 'x-alignment-context-key': WRITE_KEY },
          body: stream,
          duplex: 'half',
        } as RequestInit),
      ),
    );
    expect(streamed.status).toBe(413);
    expect(await rows()).toHaveLength(1);
  });

  it('rejects malformed JSON and invalid UTF-8', async () => {
    const res = await post('{');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_json' });
    expect((await post('[]')).status).toBe(400);
    const invalid = await checked(
      await routes.write.POST(
        new Request('http://localhost/api/bots/heartbeat', {
          method: 'POST',
          headers: { 'x-alignment-context-key': WRITE_KEY },
          body: new Uint8Array([0xff, 0xfe]),
        }),
      ),
    );
    expect(invalid.status).toBe(400);
    expect(await rows()).toHaveLength(0);
  });
});

describe('bot heartbeat validation and storage', () => {
  it('defaults visibility to private and uses the existing WAL database', async () => {
    const res = await post(base);
    expect(res.status).toBe(201);
    expect((await res.json()).record.profile.visibility).toBe('private');
    expect((await rows())[0].visibility).toBe('private');
    expect((await db()).pragma('journal_mode', { simple: true })).toBe('wal');
    await team('demo-team-only', 'working');
    expect(await ids('?visibility=public')).toEqual([]);
    expect(await ids('?visibility=private')).toEqual(['demo-builder', 'demo-team-only']);

    expect((await post({ ...base, bot_id: 'demo-personal', lane: 'personal', visibility: 'public' })).status).toBe(400);
    expect((await post({ ...base, visibility: 'everyone' })).status).toBe(400);
  });

  it('appends changes and deduplicates keyed and unkeyed replays', async () => {
    const keyed = { ...base, heartbeat_id: 'heartbeat-0001' };
    const first = await post(keyed);
    expect(first.status).toBe(201);
    const firstBody = await first.json();

    const replay = await post(keyed);
    expect(replay.status).toBe(200);
    expect((await replay.json()).record).toEqual(firstBody.record);

    expect((await post({ ...keyed, current_work: 'Different work' })).status).toBe(409);
    expect((await post(base)).status).toBe(200);
    expect((await post({ ...base, current_work: 'Second task' })).status).toBe(201);
    expect((await post({ ...base, current_work: 'Second task' })).status).toBe(200);
    expect((await post(keyed)).status).toBe(200);
    expect((await post({ ...keyed, bot_id: 'demo-scout' })).status).toBe(201);
    expect(await rows()).toHaveLength(3);
  });

  it('enforces append-only triggers', async () => {
    await post({ ...base, heartbeat_id: 'heartbeat-0001' });
    const sqlite = await db();
    expect(() => sqlite.prepare("UPDATE bot_profile_records SET name = 'Changed'").run()).toThrow(/append-only/);
    expect(() => sqlite.prepare('DELETE FROM bot_profile_records').run()).toThrow(/append-only/);
    expect(() =>
      sqlite.prepare('INSERT OR REPLACE INTO bot_profile_records SELECT * FROM bot_profile_records').run(),
    ).toThrow(/append-only/);
    expect(await rows()).toHaveLength(1);
  });

  it('prunes only records older than 90 days', async () => {
    const repo = await import('@/lib/storage/repositories/bot-profiles');
    expect(repo.BOT_PROFILE_RETENTION_DAYS).toBe(90);
    await team('demo-builder', 'working');
    await post({ ...base, heartbeat_id: 'heartbeat-old' });
    advance(1);
    await post({ ...base, bot_id: 'demo-scout', heartbeat_id: 'heartbeat-new' });

    advance(90 * DAY);
    expect(repo.pruneExpiredBotProfiles()).toBe(0);
    expect(await rows()).toHaveLength(2);

    advance(90 * DAY + 1);
    expect(repo.pruneExpiredBotProfiles()).toBe(1);
    expect((await rows()).map((r) => r.bot_id)).toEqual(['demo-scout']);
    expect((await db()).prepare('SELECT * FROM bot_profile_retention_guard').all()).toEqual([]);
    expect((await db()).prepare('SELECT * FROM team_status_records').all()).toHaveLength(1);
    const sqlite = await db();
    expect(() => sqlite.prepare('DELETE FROM bot_profile_records').run()).toThrow(/append-only/);

    advance(90 * DAY + 2);
    expect(await ids('')).toEqual(['demo-builder']);
    expect(await rows()).toHaveLength(0);
    expect((await detail('demo-scout')).status).toBe(404);
  });
});

describe('bot input guardrails', () => {
  it.each([
    ['unknown field', { extra: true }, 'unknown_field'],
    ['status', { status: 'active' }, 'unknown_field'],
    ['state', { state: 'working' }, 'unknown_field'],
    ['source', { source: 'manual' }, 'source_not_allowed'],
    ['seed provenance', { provenance: 'seed' }, 'source_not_allowed'],
    ['received_at', { received_at: START.toISOString() }, 'field_not_allowed'],
    ['seq', { seq: 1 }, 'field_not_allowed'],
    ['resolved approval', { resolved_by_andre_at: START.toISOString() }, 'field_not_allowed'],
    ['invalid id', { bot_id: '../bad' }, 'invalid_agent_id'],
    ['naive timestamp', { last_seen_at: '2026-06-01T12:00:00' }, 'invalid_timestamp'],
    ['future timestamp', { last_seen_at: new Date(START.getTime() + 5 * MIN + 1).toISOString() }, 'invalid_timestamp'],
    ['long text', { name: 'a'.repeat(81) }, 'field_too_long'],
    ['too many skills', { skills: Array.from({ length: 31 }, () => 'testing') }, 'field_too_long'],
    ['nested unknown', { usage_hint: { tier: 'low', extra: 1 } }, 'unknown_field'],
  ])('rejects %s without storing', async (_name, extra, error) => {
    const res = await post({ ...base, ...(extra as object) });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(error);
    expect(await rows()).toHaveLength(0);
  });

  const sensitive: Array<[string, string]> = [
    ['secret', ['gh', 'p_', 'A1b2C3d4E5f6G7h8I9j0'].join('')],
    ['email', ['person', 'example.invalid'].join('@')],
    ['ip', [192, 0, 2, 10].join('.')],
    ['phone', '555-123-4567'],
    ['ssn', '123-45-6789'],
    ['url', 'https://example.invalid/private'],
    ['path', '/home/demo/private'],
    ['hidden characters', 'hello\u200bworld'],
  ];

  it.each(sensitive)('rejects %s in free text without echoing or storing it', async (kind, value) => {
    const payloads = [
      { ...base, name: value },
      { ...base, current_work: value },
      {
        ...base,
        pending_approvals: [
          { id: 'approval-1', kind: 'other', summary: value, target: { type: 'none' }, created_at: START.toISOString() },
        ],
      },
      { ...base, recent_trophies: [{ label: value, ref: { type: 'none' }, completed_at: START.toISOString() }] },
    ];
    for (const payload of payloads) {
      const res = await post(payload);
      expect(res.status).toBe(400);
      const text = await res.text();
      expect(text).not.toContain(value);
      if (kind === 'secret') expect(JSON.parse(text).error).toBe('contains_secret');
    }
    expect(await rows()).toHaveLength(0);
    expect(JSON.stringify(infoSpy.mock.calls)).not.toContain(value);
  });

  it('rejects secrets and private data in identifiers', async () => {
    const secret = ['sk', '-', 'A1b2C3d4E5f6G7h8I9j0'].join('');
    for (const extra of [
      { skills: [secret] },
      { handoff_targets: ['ip-192-0-2-10'] },
      { sprite_ref: 'sigil:' + secret },
      { heartbeat_id: secret },
      { open_prs: [{ repo: secret, number: 1, draft: false, ci_state: 'none' }] },
    ]) {
      expect((await post({ ...base, ...extra })).status).toBe(400);
    }
    expect(await rows()).toHaveLength(0);
  });

  it.each([
    '/sprites/../secret/',
    '/sprites/demo/../../secret/',
    '/sprites//example.invalid/',
    '//example.invalid/sprites/demo/',
    'https://example.invalid/sprites/demo/',
    'data:image/png;base64,AAAA',
    '/sprites/%2e%2e/demo/',
    '/sprites/demo\\other/',
    '/sprites/demo/?x=1',
    '/sprites/demo/#x',
    '/sprites/demo',
    'sigil:../demo',
    'sigil:',
    '/sprites/demo/\n',
  ])('rejects unsafe sprite reference %j', async (sprite_ref) => {
    expect((await post({ ...base, sprite_ref })).status).toBe(400);
    expect(await rows()).toHaveLength(0);
  });

  it('accepts local sprites and falls back to a lane sigil for unknown sets', async () => {
    await post({ ...base, sprite_ref: '/sprites/opengrimoire-agent/' });
    await post({ ...base, bot_id: 'demo-scout', sprite_ref: 'sigil:scout' });
    await post({ ...base, bot_id: 'demo-other', sprite_ref: '/sprites/unknown-set/' });
    expect((await (await detail('demo-builder')).json()).bot).toMatchObject({
      sprite_ref: '/sprites/opengrimoire-agent/',
      sprite_fallback: false,
    });
    expect((await (await detail('demo-scout')).json()).bot.sprite_ref).toBe('sigil:scout');
    expect((await (await detail('demo-other')).json()).bot).toMatchObject({
      sprite_ref: 'sigil:builder',
      sprite_fallback: true,
    });
  });

  it('constructs GitHub links on the server and keeps approvals display-only', async () => {
    const created_at = '2026-06-01T07:00:00-05:00';
    const payload = {
      ...base,
      open_prs: [{ repo: 'OpenGrimoire', number: 12, draft: true, ci_state: 'pending' }],
      pending_approvals: [
        { id: 'approval-1', kind: 'pr_merge', summary: 'Review sample', target: { type: 'github_pr', repo: 'DemoRepo', number: 3 }, created_at },
        { id: 'approval-2', kind: 'clarification', summary: 'Answer sample', target: { type: 'clarification', id: 'question-1' }, created_at },
      ],
      recent_trophies: [
        { label: 'Finished sample', ref: { type: 'github_pr', repo: 'OpenGrimoire', number: 2 }, completed_at: created_at },
      ],
    };
    expect((await post(payload)).status).toBe(201);
    const bot = (await (await detail('demo-builder')).json()).bot;
    expect(bot.open_prs[0].url).toBe('https://github.com/ManintheCrowds/OpenGrimoire/pull/12');
    expect(bot.pending_approvals[0].target.url).toBe('https://github.com/ManintheCrowds/DemoRepo/pull/3');
    expect(bot.pending_approvals[0].created_at).toBe(START.toISOString());
    expect(bot.pending_approvals[1].target.url).toBe('/admin/clarification-queue#question-1');
    expect(bot.recent_trophies[0].ref.url).toBe('https://github.com/ManintheCrowds/OpenGrimoire/pull/2');
    expect(String((await rows())[0].open_prs_json)).not.toContain('https://');

    const badPrs = [
      { repo: 'OpenGrimoire', number: 0 },
      { repo: 'OpenGrimoire', number: -1 },
      { repo: 'OpenGrimoire', number: 1.5 },
      { repo: 'OpenGrimoire', number: '1' },
      { repo: '..', number: 1 },
      { repo: '.', number: 1 },
      { repo: 'other/OpenGrimoire', number: 1 },
      { repo: 'OpenGrimoire', number: 1, url: 'https://example.invalid' },
    ];
    for (const pr of badPrs) {
      expect((await post({ ...base, open_prs: [{ ...pr, draft: false, ci_state: 'none' }] })).status).toBe(400);
    }
    const approval = payload.pending_approvals[0];
    expect((await post({ ...base, pending_approvals: [{ ...approval, callback_url: 'callback' }] })).status).toBe(400);
    expect(
      (await post({ ...base, pending_approvals: [{ ...approval, target: { ...approval.target, action_url: 'action' } }] })).status,
    ).toBe(400);
    expect(await rows()).toHaveLength(1);
  });

  it('fails closed when a stored record is invalid', async () => {
    const sqlite = await db();
    sqlite
      .prepare(
        "INSERT INTO bot_profile_records (id, schema_version, bot_id, name, lane, open_prs_json, provenance, visibility, payload_hash, received_at) VALUES ('demo-corrupt', 1, 'demo-corrupt', 'Demo Corrupt', 'builder', 'not-json', 'live', 'public', 'x', ?)",
      )
      .run(START.toISOString());
    const bot = (await (await detail('demo-corrupt')).json()).bot;
    expect(bot.source_missing).toBe('stored_record_invalid');
    expect(bot.open_prs).toBeNull();
    expect(bot.visibility).toBe('private');
    expect(await ids('?visibility=public')).toEqual([]);
  });

  it('loads generic seed fixtures explicitly and marks them as seed', async () => {
    const repo = await import('@/lib/storage/repositories/bot-profiles');
    const seed = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'docs/examples/bot-profiles.seed.json'), 'utf8'));
    expect(await rows()).toHaveLength(0);
    expect(repo.seedBotProfiles(seed)).toBe(seed.length);
    expect(repo.seedBotProfiles(seed)).toBe(0);
    const body = await (await list('?provenance=seed')).json();
    expect(body.bots).toHaveLength(seed.length);
    expect(body.summary.contains_non_live).toBe(true);
    expect(body.bots.every((bot: { bot_id: string }) => bot.bot_id.startsWith('demo-'))).toBe(true);
  });
});

describe('derived bot status and reads', () => {
  it('joins the latest team status and returns summary history', async () => {
    await team('demo-builder', 'working');
    await post(base);
    advance(MIN);
    await team('demo-builder', 'waiting', true);
    const res = await detail('demo-builder');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.bot).toMatchObject({
      bot_id: 'demo-builder',
      name: 'Demo Builder',
      status: 'idle',
      effective_status: 'idle',
      team_state: 'waiting',
      needs_andre: true,
      task: 'Sample task',
      waiting_on_andre: { flag: true, ask: 'Review sample' },
      sprite_state: 'threshold',
      source_missing: null,
    });
    expect(body.history).toHaveLength(3);
    expect(body.history[0]).toMatchObject({ type: 'status', state: 'waiting' });
    expect(JSON.stringify(body.history)).not.toContain('Sample task');
  });

  it('includes team-only and profile-only bots with missing-source reasons', async () => {
    await team('demo-team-only', 'working');
    await post(base);
    const teamOnly = (await (await detail('demo-team-only')).json()).bot;
    expect(teamOnly).toMatchObject({
      lane: 'other',
      visibility: 'private',
      effective_status: 'active',
      current_work: null,
      source_missing: 'no_profile_record',
    });
    expect(teamOnly.source_missing_fields.current_work).toBe('no_profile_record');
    const profileOnly = (await (await detail('demo-builder')).json()).bot;
    expect(profileOnly).toMatchObject({ effective_status: 'offline', source_missing: 'no_status_record' });
    expect((await detail('demo-missing')).status).toBe(404);
    expect((await detail('../bad')).status).toBe(400);
  });

  it('limits detail history to the latest 20 summaries', async () => {
    for (let i = 0; i < 22; i++) {
      advance(i * 1000);
      await post({ ...base, active_routines_count: i });
    }
    const body = await (await detail('demo-builder')).json();
    expect(body.history).toHaveLength(20);
    expect(body.history[0].seq).toBe(22);
  });

  it.each([
    [0, 'fresh', 'active'],
    [15 * MIN, 'fresh', 'active'],
    [15 * MIN + 1, 'aging', 'active'],
    [60 * MIN, 'aging', 'active'],
    [60 * MIN + 1, 'aging', 'active'],
    [120 * MIN, 'aging', 'active'],
    [120 * MIN + 1, 'stale', 'stale'],
    [24 * 60 * MIN, 'stale', 'stale'],
    [24 * 60 * MIN + 1, 'offline', 'offline'],
  ])('derives freshness at %i ms', async (age, freshness, effective) => {
    await team('demo-builder', 'working');
    await post({ ...base, last_seen_at: new Date(START.getTime() + 5 * MIN).toISOString() });
    advance(age as number);
    const bot = (await (await detail('demo-builder')).json()).bot;
    expect(bot.freshness).toBe(freshness);
    expect(bot.effective_status).toBe(effective);
    expect(bot.active_now).toBe((age as number) <= 60 * MIN);
    expect(bot.sprite_static).toBe(freshness === 'stale' || freshness === 'offline');
  });

  it('uses the newest server receipt and fails closed on bad timestamps', async () => {
    const { computeBotFreshness } = await import('@/lib/bots/freshness');
    expect(computeBotFreshness([], START).freshness).toBe('offline');
    expect(computeBotFreshness([null], START).freshness).toBe('offline');
    expect(computeBotFreshness(['not a time'], START).freshness).toBe('offline');
    expect(computeBotFreshness([new Date(START.getTime() + 1).toISOString()], START).freshness).toBe('offline');

    await team('demo-builder', 'idle');
    advance(3 * 60 * MIN);
    let bot = (await (await detail('demo-builder')).json()).bot;
    expect(bot).toMatchObject({ status: 'sleeping', effective_status: 'stale' });
    expect(await ids('?status=sleeping')).toEqual(['demo-builder']);

    await post(base);
    bot = (await (await detail('demo-builder')).json()).bot;
    expect(bot).toMatchObject({ status: 'idle', effective_status: 'idle', freshness: 'fresh' });
  });

  it('filters by lane, effective status, pending approvals, visibility and provenance', async () => {
    await team('demo-builder', 'working');
    await team('demo-scout', 'blocked');
    await post({
      ...base,
      visibility: 'public',
      pending_approvals: [
        { id: 'approval-1', kind: 'other', summary: 'Review sample', target: { type: 'none' }, created_at: START.toISOString() },
      ],
    });
    await post({ ...base, bot_id: 'demo-scout', name: 'Demo Scout', lane: 'scout', provenance: 'synthetic' });
    await post({ ...base, bot_id: 'demo-offline', name: 'Demo Offline', lane: 'scout' });

    expect(await ids('?lane=scout')).toEqual(['demo-offline', 'demo-scout']);
    expect(await ids('?status=active')).toEqual(['demo-builder']);
    expect(await ids('?status=blocked')).toEqual(['demo-scout']);
    expect(await ids('?status=offline')).toEqual(['demo-offline']);
    expect(await ids('?has_pending_approvals=true')).toEqual(['demo-builder']);
    expect(await ids('?has_pending_approvals=false')).toEqual(['demo-offline', 'demo-scout']);
    expect(await ids('?visibility=public')).toEqual(['demo-builder']);
    expect(await ids('?visibility=private')).toEqual(['demo-offline', 'demo-scout']);
    expect(await ids('?provenance=synthetic')).toEqual(['demo-scout']);
    expect(await ids('?lane=scout&status=blocked&visibility=private')).toEqual(['demo-scout']);

    const body = await (await list()).json();
    expect(body.schema_version).toBe(1);
    expect(body.generated_at).toBe(START.toISOString());
    expect(body.summary).toMatchObject({ total: 3, active_now: 1, blocked: 1, stale_or_offline: 1 });
  });

  it.each([
    '?lane=unknown',
    '?status=working',
    '?has_pending_approvals=yes',
    '?visibility=',
    '?provenance=other',
    '?unknown=1',
    '?lane=builder&lane=scout',
  ])('rejects invalid filter %s', async (query) => {
    const res = await list(query);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_filter' });
  });
});

describe('published heartbeat schema', () => {
  it('matches the Zod fields and the MCP schema and forbids extra properties', async () => {
    const { familiarHeartbeatV1 } = await import('@/lib/bots/schema');
    const published = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'docs/schemas/familiar-heartbeat.v1.json'), 'utf8'),
    );
    const modulePath = path.join(process.cwd(), 'scripts/mcp-opengrimoire/bots-schema.mjs');
    const mcp = await import(/* @vite-ignore */ modulePath);
    const { $schema, title, description, ...rest } = published;
    expect([$schema, title, description].every((v) => typeof v === 'string')).toBe(true);
    expect(mcp.BOTS_HEARTBEAT_SCHEMA).toEqual(rest);
    expect(Object.keys(published.properties).sort()).toEqual(Object.keys(familiarHeartbeatV1.shape).sort());
    expect(published.required.sort()).toEqual(['bot_id', 'lane', 'name']);

    const walk = (node: unknown) => {
      if (!node || typeof node !== 'object') return;
      const obj = node as Record<string, unknown>;
      if (obj.type === 'object') expect(obj.additionalProperties).toBe(false);
      Object.values(obj).forEach(walk);
    };
    walk(published);
  });
});
