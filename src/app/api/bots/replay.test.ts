import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HISTORY_SCAN_LIMIT } from '@/lib/storage/history-bounds';
import { sanitizeReplayText } from '@/lib/bots/replay-format';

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

let route: typeof import('./replay/route');
let detail: typeof import('./[id]/replay/route');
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
  route = await import('./replay/route');
  detail = await import('./[id]/replay/route');
  vi.stubEnv('OPENGRIMOIRE_AUTORESEARCH_EVENTS_LOG', path.join(tempDir, 'autoresearch.jsonl'));
  vi.stubEnv('OG_AUTORESEARCH_PANEL', '1');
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
  const response = await route.GET(new Request(host + '/api/bots/replay' + query, { headers }));
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  return response;
}

import type { Replay } from '@/lib/bots/replay-format';

const iso = (hoursAgo: number) => new Date(START.getTime() - hoursAgo * HOUR).toISOString();

async function replay(query = '?window=7d') {
  const response = await get(query);
  expect(response.status).toBe(200);
  return (await response.json()) as Replay;
}

async function one(id: string, query = '', headers: Record<string, string> = { 'x-brain-map-key': READ_KEY }) {
  return detail.GET(new Request('http://localhost/api/bots/' + id + '/replay' + query, { headers }), {
    params: Promise.resolve({ id }),
  });
}

async function humanEvents() {
  const sqlite = await db();
  sqlite.prepare(
    "INSERT INTO attendees (id, first_name, created_at, updated_at) VALUES ('attendee-one', 'Private Attendee', ?, ?)",
  ).run(iso(6), iso(6));
  sqlite.prepare(
    "INSERT INTO survey_responses (id, attendee_id, created_at, updated_at) VALUES ('session-one', 'attendee-one', ?, ?)",
  ).run(iso(6), iso(6));
  sqlite.prepare(
    "INSERT INTO clarification_requests (id, question_spec, status, resolution, agent_metadata, created_at, updated_at, resolved_at) VALUES ('clarification-one', '{}', 'answered', '{}', ?, ?, ?, ?)",
  ).run(JSON.stringify({ agent_id: 'demo-builder' }), iso(5), iso(3), iso(3));
  sqlite.prepare(
    "INSERT INTO alignment_context_items (id, title, status, linked_node_id, source, created_at, updated_at) VALUES ('alignment-one', 'Private alignment', 'active', 'bot:demo-builder', 'ui', ?, ?)",
  ).run(iso(2), iso(2));
}

describe('GET Bestiary temporal replay', () => {
  it('returns an empty read-only timeline for empty stores', async () => {
    const r = await replay('');
    expect(r.read_only).toBe(true);
    expect(r.items).toEqual([]);
    expect(r.interval.window).toBe('7d');
    expect(r.truncated).toBe(false);
    expect(r.retention.earlier_records_absent).toBe(true);
  });

  it('merges sources chronologically with provenance and distinct human anchors', async () => {
    const first = profile(8);
    const later = status(1, { state: 'working', task: 'Continue work' });
    const middle = status(4, { state: 'blocked', blocker: 'Dependency unavailable' });
    await humanEvents();
    fs.writeFileSync(path.join(tempDir, 'autoresearch.jsonl'), [
      JSON.stringify({ event: 'keep', ts: iso(2.5), experiment_id: 'exp-one', asset: 'sample', branch: 'sample', source: 'agent', bot_id: 'demo-builder' }),
      '{malformed',
    ].join('\n'));
    profile(1, { bot_id: 'other-bot', name: 'Other Bot' });

    const r = await replay();
    expect(r.items.map((i) => i.server_time)).toEqual(
      r.items.map((i) => i.server_time).slice().sort(),
    );
    expect(r.items[0].source_record_id).toBe(first.record.id);
    expect(r.items[r.items.length - 1].source_record_id).toBe(later.id);

    const decision = r.items.find((i) => i.source_record_id === 'clarification_requests:clarification-one')!;
    expect(decision).toMatchObject({
      source_type: 'human_decision',
      actor_kind: 'human',
      bot_id: 'demo-builder',
      server_time: iso(3),
      transition: { from: 'pending', to: 'answered' },
    });
    expect(decision.server_time_ct).toContain('CT');
    const blocked = r.items.find((i) => i.source_record_id === middle.id)!;
    expect(blocked).toMatchObject({
      source_type: 'team_status',
      actor_kind: 'agent',
      provenance: 'team_status_records · manual',
      transition: { from: null, to: 'blocked' },
    });
    expect(blocked.cause).toContain('Dependency unavailable');
    expect(r.items.find((i) => i.source_record_id === later.id)?.transition).toEqual({ from: 'blocked', to: 'working' });
    expect(r.items.find((i) => i.source_type === 'autoresearch')?.actor_kind).toBe('agent');
    expect(r.counts.human).toBe(3);
    for (const item of r.items) {
      expect(item.source_record_id).toBeTruthy();
      expect(item.provenance).toBeTruthy();
      expect(new Date(item.server_time).toISOString()).toBe(item.server_time);
    }
    expect(JSON.stringify(r)).not.toContain('Private Attendee');
    expect(JSON.stringify(r)).not.toContain(tempDir);

    const single = (await (await one('demo-builder')).json()) as Replay;
    expect(single.bot_id).toBe('demo-builder');
    expect(single.items.every((i) => i.bot_id === 'demo-builder')).toBe(true);
    expect(single.items.some((i) => i.source_record_id.includes('session-one'))).toBe(false);
    const filtered = await replay('?bot_id=demo-builder');
    expect(filtered.items).toEqual(single.items);
  });

  it('reports the 90-day profile boundary while retaining older team status', async () => {
    status(24 * 120, { agent_id: 'demo-builder', state: 'idle' });
    profile(24 * 91, { current_work: 'Expired profile' });
    profile(2, { current_work: 'Current profile' });
    const sqlite = await db();

    const r = await replay('?window=180d');
    expect(r.retention).toMatchObject({
      bot_profile_retention_days: 90,
      team_status_ttl_days: null,
      gap: true,
      requested_beyond_retention: true,
      bot_profile_cutoff: iso(24 * 90),
    });
    expect(r.retention.gaps.map((g) => g.reason)).toContain('profile_retention');
    expect(r.items.map((i) => i.source_type)).toEqual(['team_status', 'bot_profile']);
    expect(JSON.stringify(r)).not.toContain('Expired profile');

    const clamped = await replay('?since=1970-01-01T00:00:00Z');
    expect(clamped.interval.since_clamped).toBe(true);
    expect(clamped.interval.since).toBe(iso(24 * 365));

    const recent = await replay('?window=24h');
    expect(recent.retention.requested_beyond_retention).toBe(false);
    expect(recent.retention.earlier_records_absent).toBe(true);

    profile(30, { bot_id: 'covered-bot', name: 'Covered Bot' });
    const covered = (await (await one('covered-bot', '?window=24h')).json()) as Replay;
    expect(covered.retention.gap).toBe(false);
    expect((sqlite.prepare('SELECT COUNT(*) AS n FROM bot_profile_records').get() as { n: number }).n).toBe(2);
  });

  it('does not write or prune during any replay request', async () => {
    profile(1);
    profile(24 * 91, { current_work: 'Expired profile' });
    const sqlite = await db();
    const before = sqlite.prepare('SELECT total_changes() AS n').get();
    await replay('');
    await replay('?visibility=public');
    expect((await one('demo-builder')).status).toBe(200);
    expect(sqlite.prepare('SELECT total_changes() AS n').get()).toEqual(before);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM bot_profile_records').get()).toEqual({ n: 2 });
  });

  it('isolates public projections from private and personal history and human decisions', async () => {
    profile(10, { name: 'Hidden Earlier Name', visibility: 'private' });
    status(9, { state: 'blocked', blocker: 'Hidden earlier blocker' });
    profile(8, { visibility: 'public', current_work: 'Hidden work' });
    status(7, { state: 'working', task: 'Hidden task' });
    profile(6, { bot_id: 'private-bot', name: 'Private Bot' });
    profile(5, { bot_id: 'personal-bot', name: 'Personal Bot', lane: 'personal' });
    status(4, { agent_id: 'team-only', name: 'Team Only Bot' });
    profile(3, { bot_id: 'withdrawn-bot', name: 'Withdrawn Bot', visibility: 'public' });
    profile(2, { bot_id: 'withdrawn-bot', name: 'Withdrawn Bot', visibility: 'private' });
    await humanEvents();
    fs.writeFileSync(path.join(tempDir, 'autoresearch.jsonl'), JSON.stringify({
      event: 'revert', ts: iso(1), experiment_id: 'hidden-exp', asset: 'sample', branch: 'sample', source: 'agent',
    }));

    const pub = await replay('?window=180d&visibility=public');
    expect(pub.projection).toBe('public');
    expect(pub.items.length).toBe(1);
    expect(pub.items.every((i) => i.source_type === 'bot_profile')).toBe(true);
    expect(pub.counts).toEqual({ total: 1, human: 0, agent: 1 });
    expect(pub.sources.find((s) => s.source === 'team_status_records')).toEqual({
      source: 'team_status_records', status: 'excluded', truncated: false,
    });
    expect(new Set(pub.items.map((i) => i.bot_id))).toEqual(new Set(['demo-builder']));
    const text = JSON.stringify(pub);
    for (const hidden of [
      'Hidden', 'hidden', 'Private Bot', 'private-bot', 'Personal Bot', 'personal-bot',
      'team-only', 'withdrawn-bot', 'clarification-one', 'session-one', 'alignment-one', 'waiting_on_andre',
    ]) expect(text).not.toContain(hidden);

    const missing = await one('missing-bot', '?visibility=public');
    expect(missing.status).toBe(404);
    const missingBody = await missing.text();
    expect(missing.headers.get('Cache-Control')).toBe('private, no-store');
    for (const id of ['private-bot', 'personal-bot', 'team-only', 'withdrawn-bot']) {
      const response = await one(id, '?visibility=public');
      expect(response.status).toBe(404);
      expect(await response.text()).toBe(missingBody);
      expect(Array.from(response.headers.entries()).sort()).toEqual(Array.from(missing.headers.entries()).sort());
    }
    expect((await one('demo-builder', '?visibility=public')).status).toBe(200);

    profile(0.5, { visibility: 'public', current_work: 'Another hidden change' });
    expect(await replay('?window=180d&visibility=public')).toEqual(pub);

    const priv = await replay('?visibility=private');
    expect(priv.items.some((i) => i.bot_id === 'demo-builder')).toBe(false);
    expect(priv.items.some((i) => i.bot_id === 'private-bot')).toBe(true);

    (await db()).prepare('INSERT INTO bot_personal_classifications (bot_id) VALUES (?)').run('demo-builder');
    expect((await replay('?visibility=public')).items).toEqual([]);
  });

  it('caps returned items and database rows and marks truncation', async () => {
    profile(5);
    status(4, { state: 'working' });
    status(3, { state: 'blocked' });
    const limited = await replay('?limit=2');
    expect(limited.items).toHaveLength(2);
    expect(limited.truncated).toBe(true);
    expect(limited.items.map((i) => i.summary)).toEqual(['Team status: working', 'Team status: blocked']);

    const sqlite = await db();
    const insert = sqlite.prepare(
      "INSERT INTO team_status_records (id, schema_version, agent_id, name, state, source, received_at) VALUES (?, 1, 'demo-builder', 'Demo Builder', 'idle', 'manual', ?)",
    );
    sqlite.transaction(() => {
      for (let i = 0; i < 1005; i++) insert.run('bulk-' + i, new Date(START.getTime() - HOUR + i).toISOString());
    })();
    const r = await replay('?limit=200');
    expect(r.items).toHaveLength(200);
    expect(r.truncated).toBe(true);
    expect(r.sources.find((s) => s.source === 'team_status_records')?.truncated).toBe(true);
    expect(r.items[r.items.length - 1].source_record_id).toBe('bulk-1004');
  });

  it('handles missing optional tables and bounds autoresearch log reads', async () => {
    profile(1);
    const sqlite = await db();
    sqlite.exec('DROP TABLE clarification_requests; DROP TABLE alignment_context_items; DROP TABLE team_status_records;');
    const r = await replay();
    expect(r.items).toHaveLength(1);
    expect(r.sources.find((s) => s.source === 'clarification_requests')?.status).toBe('unavailable');
    expect(r.sources.find((s) => s.source === 'team_status_records')?.status).toBe('unavailable');

    const line = JSON.stringify({ event: 'keep', ts: iso(1), experiment_id: 'e', asset: 'a', branch: 'b', source: 'agent' });
    fs.writeFileSync(path.join(tempDir, 'autoresearch.jsonl'), (line + '\n').repeat(4000));
    const large = await replay();
    expect(large.truncated).toBe(true);
    expect(large.sources.find((s) => s.source === 'autoresearch_events')?.truncated).toBe(true);
  });

  it.each([
    '?window=1h', '?window=', '?window=toString', '?window=7d&window=24h',
    '?since=2026-05-01T00:00:00Z&window=7d', '?since=invalid',
    '?since=2026-06-01T00:00:00', '?since=2026-06-02T00:00:00Z',
    '?since=2026-02-30T00:00:00Z', '?until=2026-06-02T00:00:00Z',
    '?until=2020-01-01T00:00:00Z', '?since=2026-05-31T00:00:00Z&until=2026-05-30T00:00:00Z',
    '?visibility=secret', '?limit=0', '?limit=201', '?limit=1.5', '?limit=-1',
    '?limit=01', '?unknown=value', '?bot_id=digest', '?bot_id=replay', '?bot_id=',
  ])('rejects invalid query %s', async (query) => {
    expect((await get(query)).status).toBe(400);
  });

  it('supports explicit bounded intervals and rejects conflicting detail filters', async () => {
    profile(5);
    profile(3, { current_work: 'Later task' });
    const r = await replay('?since=' + encodeURIComponent(iso(4)) + '&until=' + encodeURIComponent(iso(2)));
    expect(r.items).toHaveLength(1);
    expect(r.items[0].summary).toBe('Profile updated');
    expect((await one('demo-builder', '?bot_id=demo-builder')).status).toBe(400);
    expect((await one('missing-bot')).status).toBe(404);
  });

  it('uses fail-closed authentication and refuses write methods', async () => {
    expect((await get('', {})).status).toBe(401);
    expect((await get('?window=invalid', {})).status).toBe(401);
    expect((await get('', { 'x-brain-map-key': 'wrong' })).status).toBe(401);
    expect((await get('', { 'x-dashboard-read-key': 'placeholder-dashboard-key' })).status).toBe(403);
    expect((await get('', { 'x-brain-map-key': READ_KEY }, 'http://example.com')).status).toBe(403);
    expect((await one('demo-builder', '', {})).status).toBe(401);
    vi.stubEnv('BRAIN_MAP_SECRET', '');
    expect((await get()).status).toBe(503);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const) {
      const request = new Request('http://localhost/api/bots/replay', { method });
      expect((await route[method](request)).status).toBe(405);
      expect((await detail[method](request)).status).toBe(405);
    }
  });

  it('never queries team status for public replay and exposes only public profile snapshots', async () => {
    profile(8, { name: 'Earlier Private', visibility: 'private' });
    profile(7, { name: 'Public Builder', visibility: 'public' });
    profile(6, { name: 'Middle Private', visibility: 'private' });
    profile(5, { name: 'Current Public', visibility: 'public' });
    profile(4, { bot_id: 'personal-bot', name: 'Personal Bot', lane: 'personal' });
    profile(3, { bot_id: 'private-bot', name: 'Private Bot' });
    status(2, { task: 'Internal team task' });
    const sqlite = await db();

    const queries: string[] = [];
    const prepare = sqlite.prepare.bind(sqlite);
    const spy = vi.spyOn(sqlite, 'prepare').mockImplementation(((sql: string) => {
      queries.push(sql);
      return prepare(sql);
    }) as typeof sqlite.prepare);
    try {
      const pub = await replay('?window=180d&visibility=public');
      const single = await one('demo-builder', '?window=180d&visibility=public');
      expect(single.status).toBe(200);
      const detailBody = (await single.json()) as Replay;
      for (const result of [pub, detailBody]) {
        expect(result.items.map((i) => i.name)).toEqual(['Public Builder', 'Current Public']);
        expect(result.items.every((i) =>
          i.source_type === 'bot_profile' && i.snapshot.visibility === 'public' && i.snapshot.lane !== 'personal',
        )).toBe(true);
        expect(result.truncated).toBe(false);
        expect(result.sources.find((s) => s.source === 'team_status_records')).toEqual({
          source: 'team_status_records', status: 'excluded', truncated: false,
        });
        expect(JSON.stringify(result)).not.toContain('Internal team task');
      }
      expect((await one('private-bot', '?visibility=public')).status).toBe(404);
      expect((await one('personal-bot', '?visibility=public')).status).toBe(404);
      expect(queries.length).toBeGreaterThan(0);
      expect(queries.filter((q) => /team_status/i.test(q))).toEqual([]);
    } finally {
      spy.mockRestore();
    }

    const before = await replay('?window=180d&visibility=public');
    sqlite.exec('DROP TABLE team_status_records;');
    expect(await replay('?window=180d&visibility=public')).toEqual(before);
    expect((await replay()).sources.find((s) => s.source === 'team_status_records')?.status).toBe('unavailable');
  });

  it('strips directional and control characters from projected replay text', async () => {
    const unsafe = [
      0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
      0x200e, 0x200f, 0x061c, 0x00, 0x01, 0x08, 0x0b, 0x0c, 0x0d, 0x1b, 0x1f, 0x7f,
    ].map((c) => String.fromCharCode(c)).join('');
    expect(sanitizeReplayText('A' + unsafe + 'B\nC\tD')).toBe('AB\nC\tD');
    expect(sanitizeReplayText('Café · 日本語 ◆')).toBe('Café · 日本語 ◆');

    profile(4, { visibility: 'public', current_work: 'Initial work' });
    const stored = profile(3, { visibility: 'public', current_work: 'Later work' });
    const sqlite = await db();
    sqlite.prepare(
      "INSERT INTO team_status_records (id, schema_version, agent_id, name, task, state, source, received_at) VALUES (?, 1, 'demo-builder', 'Demo Builder', 'Safe task', 'working', 'manual', ?)",
    ).run('team\u202e-id\u0007', iso(2));
    await humanEvents();

    const originalProfiles = profiles.readBotProfileHistory;
    const decisions = await import('@/lib/storage/repositories/replay-events');
    const originalDecisions = decisions.readReplayDecisions;
    const profileSpy = vi.spyOn(profiles, 'readBotProfileHistory').mockImplementation((...args) => {
      const page = originalProfiles(...args);
      return {
        ...page,
        records: page.records.map((row) => row.profile && row.id === stored.record.id ? {
          ...row,
          id: row.id + '\u202e',
          profile: {
            ...row.profile,
            name: 'Demo\u202e Builder',
            current_work: 'Task\u0000 one\nline\ttwo',
          },
        } : row),
      };
    });
    const decisionSpy = vi.spyOn(decisions, 'readReplayDecisions').mockImplementation((...args) =>
      originalDecisions(...args).map((source) => ({
        ...source,
        records: source.records.map((row) => ({
          ...row,
          summary: 'Decision\u2067 recorded\u0007',
          cause: 'Cause\u061c recorded\nsecond line\u007f',
        })),
      })),
    );
    try {
      const result = await replay();
      const single = (await (await one('demo-builder')).json()) as Replay;
      const pub = await replay('?visibility=public');
      for (const r of [result, single]) {
        const p = r.items.find((i) => i.source_record_id === stored.record.id)!;
        expect(p).toMatchObject({
          id: 'bot_profile:' + stored.record.id,
          name: 'Demo Builder',
          snapshot: { task: 'Task one\nline\ttwo' },
        });
        expect(p.cause).toContain('Task one\nline\ttwo');
        expect(r.items.find((i) => i.source_type === 'team_status')?.source_record_id).toBe('team-id');
        expect(r.items.find((i) => i.source_type === 'human_decision')).toMatchObject({
          summary: 'Decision recorded',
          cause: 'Cause recorded\nsecond line',
        });
      }
      expect(pub.items.length).toBeGreaterThan(0);
      for (const r of [result, single, pub]) {
        const check = (value: unknown): void => {
          if (typeof value === 'string') expect(sanitizeReplayText(value)).toBe(value);
          else if (Array.isArray(value)) value.forEach(check);
          else if (value && typeof value === 'object') Object.values(value).forEach(check);
        };
        check(r);
      }
      expect(pub.items[0].name).toBe('Demo Builder');
      expect(pub.items[0].snapshot.task).toBeNull();
    } finally {
      profileSpy.mockRestore();
      decisionSpy.mockRestore();
    }
  });

  it('tags live and synthetic records from stored provenance', async () => {
    profile(5, { bot_id: 'live-bot', name: 'Live Bot', visibility: 'public' });
    profile(4, { bot_id: 'synthetic-bot', name: 'Synthetic Bot', visibility: 'public', provenance: 'synthetic' });
    profile(3, { bot_id: 'seed-bot', name: 'Seed Bot', visibility: 'public', provenance: 'seed' });
    status(2, { agent_id: 'seed-bot', name: 'Seed Bot' });
    status(1, { agent_id: 'team-only', name: 'Team Only' });
    await humanEvents();

    for (const r of [await replay(), await replay('?visibility=public')]) {
      const modes = Object.fromEntries(
        r.items.filter((i) => i.source_type === 'bot_profile').map((i) => [i.bot_id, i.provenance_mode]),
      );
      expect(modes).toEqual({ 'live-bot': 'live', 'synthetic-bot': 'synthetic', 'seed-bot': 'synthetic' });
      for (const item of r.items) expect(item).not.toHaveProperty('related_event_ids');
    }
    const r = await replay();
    expect(r.items.find((i) => i.source_type === 'team_status' && i.bot_id === 'seed-bot')?.provenance_mode).toBe('synthetic');
    expect(r.items.find((i) => i.source_type === 'team_status' && i.bot_id === 'team-only')?.provenance_mode).toBe('live');
    expect(r.items.filter((i) => i.actor_kind === 'human').every((i) => i.provenance_mode === 'live')).toBe(true);
  });

  it('performs no database writes for any digest or replay GET', async () => {
    profile(3, { visibility: 'public' });
    profile(24 * 91, { bot_id: 'expired-bot', name: 'Expired Bot' });
    status(2);
    await humanEvents();
    const digest = await import('./digest/route');
    const sqlite = await db();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const snapshot = () => {
      const tables = sqlite.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      ).all() as { name: string }[];
      return Object.fromEntries(tables.map(({ name }) => {
        const rows = sqlite.prepare('SELECT * FROM "' + name.replace(/"/g, '""') + '"').all();
        return [name, { count: rows.length, rows }];
      }));
    };
    const before = snapshot();
    const changes = sqlite.prepare('SELECT total_changes() AS n').get();
    const schemaBefore = sqlite.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all();

    const headers = { 'x-brain-map-key': READ_KEY };
    const queries = ['', '?visibility=public', '?visibility=private', '?window=invalid'];
    sqlite.pragma('query_only = ON');
    try {
      for (const query of queries) {
        const responses = [
          await digest.GET(new Request('http://localhost/api/bots/digest' + query, { headers })),
          await route.GET(new Request('http://localhost/api/bots/replay' + query, { headers })),
          await one('demo-builder', query),
        ];
        for (const response of responses) {
          expect(response.status).toBe(query === '?window=invalid' ? 400 : 200);
          expect(response.headers.get('Cache-Control')).toBe('private, no-store');
        }
      }
      expect((await one('missing-bot', '?visibility=public')).status).toBe(404);
      for (const response of [
        await digest.GET(new Request('http://localhost/api/bots/digest')),
        await route.GET(new Request('http://localhost/api/bots/replay')),
        await one('demo-builder', '', {}),
      ]) {
        expect(response.status).toBe(401);
        expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      }
    } finally {
      sqlite.pragma('query_only = OFF');
    }
    expect(snapshot()).toEqual(before);
    expect(sqlite.prepare('SELECT total_changes() AS n').get()).toEqual(changes);
    expect(sqlite.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all()).toEqual(schemaBefore);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM bot_profile_records WHERE bot_id = 'expired-bot'").get()).toEqual({ n: 1 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(['heartbeat', 'digest', 'replay'].flatMap((id) => [
    id, id.toUpperCase(), id[0].toUpperCase() + id.slice(1), ' ' + id.toUpperCase() + ' ',
  ]))('rejects reserved identifier %j for creation and replay lookup', async (id) => {
    const body = { bot_id: id, name: 'Reserved Bot', lane: 'builder' };
    expect(schema.isReservedBotId(id)).toBe(true);
    expect(schema.isBotId(id)).toBe(false);
    expect(schema.validateBotHeartbeat(body).ok).toBe(false);
    expect(schema.validateStoredBotProfile(body).ok).toBe(false);
    expect((await one(id)).status).toBe(400);
    expect((await one(id, '?visibility=public')).status).toBe(400);
    expect((await get('?bot_id=' + encodeURIComponent(id))).status).toBe(400);
  });

});
