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
    expect(pub.items.length).toBe(2);
    expect(new Set(pub.items.map((i) => i.bot_id))).toEqual(new Set(['demo-builder']));
    const text = JSON.stringify(pub);
    for (const hidden of [
      'Hidden', 'hidden', 'Private Bot', 'private-bot', 'Personal Bot', 'personal-bot',
      'team-only', 'withdrawn-bot', 'clarification-one', 'session-one', 'alignment-one', 'waiting_on_andre',
    ]) expect(text).not.toContain(hidden);

    for (const id of ['private-bot', 'personal-bot', 'team-only', 'withdrawn-bot', 'missing-bot']) {
      expect((await one(id, '?visibility=public')).status).toBe(404);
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
});
