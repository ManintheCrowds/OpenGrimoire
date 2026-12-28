import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotProfileRecord } from '@/lib/storage/repositories/bot-profiles';
import type { TeamStatusRecord } from '@/lib/team/schema';
import { buildDigest } from './digest';
import { formatDigestTime, formatElapsed } from './digest-format';
import { validateStoredBotProfile } from './schema';

const NOW = new Date('2026-06-10T18:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR);

function fixture() {
  const profiles: BotProfileRecord[] = [];
  const team: TeamStatusRecord[] = [];
  let seq = 0;
  return {
    profiles,
    team,
    profile(hoursAgo: number, extra: Record<string, unknown> = {}) {
      const parsed = validateStoredBotProfile({
        bot_id: 'demo-builder', name: 'Demo Builder', lane: 'builder', ...extra,
      });
      if (!parsed.ok) throw new Error('invalid fixture');
      seq++;
      profiles.push({
        seq, id: 'profile-' + seq, bot_id: parsed.value.profile.bot_id,
        received_at: at(hoursAgo).toISOString(), heartbeat_id: null, profile: parsed.value.profile,
      });
      return this;
    },
    status(hoursAgo: number, extra: Partial<TeamStatusRecord> = {}) {
      seq++;
      team.push({
        id: 'team-' + seq, seq, schema_version: 1, agent_id: 'demo-builder',
        name: 'Demo Builder', topic: null, task: 'First task', state: 'working',
        blocker: null, waiting_on_andre: null, last_activity_at: null,
        source: 'manual', updated_at: at(hoursAgo).toISOString(), ...extra,
      });
      return this;
    },
    digest(hoursAgo = 24) {
      return buildDigest({ profiles, team, since: at(hoursAgo).toISOString(), now: NOW });
    },
  };
}

const approval = {
  id: 'approval-one', kind: 'pr_merge', summary: 'Review sample change',
  target: { type: 'none' }, created_at: '2026-06-10T10:00:00Z',
};
const trophy = { label: 'Finished sample task', ref: { type: 'none' }, completed_at: '2026-06-10T12:00:00Z' };

describe('Bestiary digest aggregation', () => {
  it('collapses repeated heartbeats and separates minor updates', () => {
    const f = fixture();
    f.profile(30, { current_work: 'First task' });
    f.profile(5, { current_work: 'First task', last_seen_at: at(5).toISOString() });
    f.profile(4, { current_work: 'First task', last_seen_at: at(4).toISOString() });
    f.profile(3, { current_work: 'First task', skills: ['testing'] });
    f.status(30);
    f.status(2, { last_activity_at: at(2).toISOString() });
    f.status(1, { last_activity_at: at(1).toISOString() });
    const d = f.digest();
    expect(d.recorded_changes).toBe(0);
    expect(d.items).toEqual([]);
    expect(d.routine).toEqual({ total: 5, repeated_heartbeats: 4, minor_updates: 1 });
  });

  it('explains new bots, task changes, blockers, recovery, and status changes', () => {
    const f = fixture();
    f.profile(6, { current_work: 'First task' });
    f.status(5);
    f.profile(4, { current_work: 'Second task' });
    f.status(3, { state: 'blocked', blocker: 'Dependency unavailable' });
    f.status(2, { state: 'working' });
    f.status(1, { state: 'idle', task: 'Third task' });
    const d = f.digest();
    expect(d.items.filter((i) => i.kind === 'new_bot')).toHaveLength(1);
    expect(d.items.find((i) => i.title === 'Blocked')?.cause).toContain('Dependency unavailable');
    expect(d.items.find((i) => i.title === 'Blocked')?.resolved).toBe(true);
    expect(d.items.find((i) => i.kind === 'recovered')?.cause).toContain('blocked to working');
    expect(d.items.some((i) => i.kind === 'task_changed' && i.cause.includes('First task') && i.cause.includes('Second task'))).toBe(true);
    expect(d.items.some((i) => i.kind === 'task_changed' && i.cause.includes('Third task'))).toBe(true);
    expect(d.items.some((i) => i.kind === 'status_changed' && i.cause.includes('working to idle'))).toBe(true);
    expect(d.items.every((i) => i.cause.length > 0)).toBe(true);
  });

  it('orders operator decisions, issues, completed work, and other changes', () => {
    const f = fixture();
    f.profile(30);
    f.status(30);
    f.profile(5, { recent_trophies: [trophy] });
    f.profile(4, {
      recent_trophies: [trophy],
      open_prs: [{ repo: 'OpenGrimoire', number: 2, draft: false, ci_state: 'failure' }],
    });
    f.status(3, { state: 'blocked', blocker: 'Dependency unavailable' });
    f.profile(2, {
      recent_trophies: [trophy],
      pending_approvals: [approval],
      open_prs: [{ repo: 'OpenGrimoire', number: 2, draft: false, ci_state: 'failure' }],
    });
    f.profile(1, { bot_id: 'demo-scout', name: 'Demo Scout', lane: 'scout' });
    const d = f.digest();
    expect(d.items[0].category).toBe('needs_operator');
    const categories = d.items.map((i) => i.category);
    expect(categories).toEqual(['needs_operator', 'issues', 'issues', 'progress', 'changes']);
    expect(d.items.find((i) => i.kind === 'completed')?.cause).toContain('Finished sample task');
  });

  it('keeps unresolved decisions from before the interval without counting them as new', () => {
    const f = fixture();
    f.profile(48, { pending_approvals: [approval] });
    f.status(48, { state: 'blocked', blocker: 'Dependency unavailable' });
    const d = f.digest(8);
    expect(d.recorded_changes).toBe(0);
    expect(d.items.map((i) => [i.category, i.carried_over])).toEqual([
      ['needs_operator', true], ['issues', true],
    ]);
  });

  it('shows a request reported by both sources once and records when it clears', () => {
    const f = fixture();
    f.profile(5, { pending_approvals: [approval] });
    f.status(4, { waiting_on_andre: { flag: true, ask: 'Review sample change' } });
    expect(f.digest().items.filter((i) => i.category === 'needs_operator')).toHaveLength(1);
    f.profile(3);
    f.status(2, { waiting_on_andre: { flag: false, ask: null } });
    const d = f.digest();
    expect(d.counts.needs_operator).toBe(0);
    expect(d.items.some((i) => i.title === 'Operator request cleared')).toBe(true);
  });

  it('does not repeat a trophy that remains in later snapshots', () => {
    const f = fixture();
    f.profile(30, { recent_trophies: [trophy] });
    f.profile(3, { recent_trophies: [trophy], current_work: 'Another task' });
    f.profile(2, { recent_trophies: [] });
    f.profile(1, { recent_trophies: [trophy] });
    expect(f.digest().items.filter((i) => i.kind === 'completed')).toHaveLength(0);
  });

  it('uses an exclusive start and inclusive end and ignores future records', () => {
    const f = fixture();
    f.profile(8);
    f.profile(0, { current_work: 'At the end' });
    f.profile(-1, { current_work: 'Future task' });
    const d = f.digest(8);
    expect(d.items.map((i) => i.kind)).toEqual(['task_changed']);
    expect(d.items[0].cause).toContain('At the end');
  });

  it('is deterministic regardless of input order and does not mutate input', () => {
    const f = fixture();
    f.profile(4);
    f.status(3);
    f.profile(2, { current_work: 'Changed task' });
    const before = JSON.stringify([f.profiles, f.team]);
    const a = f.digest();
    const b = buildDigest({
      profiles: f.profiles.slice().reverse(), team: f.team.slice().reverse(),
      since: at(24).toISOString(), now: NOW,
    });
    expect(a).toEqual(b);
    expect(JSON.stringify([f.profiles, f.team])).toBe(before);
  });

  it('handles empty stores and absent team status', () => {
    const empty = buildDigest({ profiles: [], since: at(24).toISOString(), now: NOW });
    expect(empty.items).toEqual([]);
    expect(empty.recorded_changes).toBe(0);
    expect(empty.routine.total).toBe(0);
    expect(empty.coverage.has_records).toBe(false);
    const f = fixture();
    f.profile(1);
    expect(f.digest().coverage.team_status_available).toBe(false);
  });

  it('formats summer and winter times in Chicago and measures elapsed time across DST', () => {
    expect(formatDigestTime('2026-06-10T18:00:00Z')).toBe('Jun 10, 2026, 1:00 PM CT');
    expect(formatDigestTime('2026-12-10T18:00:00Z')).toBe('Dec 10, 2026, 12:00 PM CT');
    expect(formatElapsed(0)).toBe('Less than a minute');
    expect(formatElapsed(90 * 60_000)).toBe('1 hour 30 minutes');
    const d = buildDigest({
      profiles: [], since: '2026-03-07T18:00:00Z', now: new Date('2026-03-08T17:00:00Z'),
    });
    expect(d.interval.elapsed).toBe('23 hours');
    expect(d.interval.since_ct).toBe('Mar 7, 2026, 12:00 PM CT');
    expect(d.interval.until_ct).toBe('Mar 8, 2026, 12:00 PM CT');
    expect(d.interval.timezone).toBe('America/Chicago');
  });

  it('marks intervals that extend beyond profile retention', () => {
    const f = fixture();
    f.profile(91 * 24);
    const d = f.digest(100 * 24);
    expect(d.interval.retention_gap).toBe(true);
    expect(d.items).toEqual([]);
  });

  it('reports invalid stored profiles as health issues without exposing content', () => {
    const f = fixture();
    f.profile(3);
    f.profiles.push({ ...f.profiles[0], seq: 99, id: 'invalid', received_at: at(2).toISOString(), profile: null });
    f.profile(1, { current_work: 'Readable again' });
    const d = f.digest();
    expect(d.items.some((i) => i.kind === 'health')).toBe(true);
    expect(d.items.some((i) => i.title === 'Profile readable again')).toBe(true);
  });

  it('summarizes the existing seed profiles', () => {
    const seed = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'docs/examples/bot-profiles.seed.json'), 'utf8')) as Record<string, unknown>[];
    const f = fixture();
    for (const entry of seed) f.profile(1, { ...entry, provenance: 'seed' });
    const d = f.digest();
    expect(d.items.filter((i) => i.kind === 'new_bot')).toHaveLength(2);
    expect(d.counts.needs_operator).toBe(1);
    expect(d.items.some((i) => i.kind === 'completed')).toBe(true);
    expect(d.items.every((i) => i.provenance === 'seed')).toBe(true);
  });
});

describe('Bestiary local visit cursor', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('does nothing during server rendering', async () => {
    const cursor = await import('@/components/bestiary/bestiaryVisit');
    expect(cursor.readBestiaryVisit()).toBeNull();
    expect(cursor.writeBestiaryVisit(NOW.toISOString())).toBe(false);
  });

  it('stores only a timestamp under the Bestiary key and ignores invalid values', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });
    const cursor = await import('@/components/bestiary/bestiaryVisit');
    expect(cursor.writeBestiaryVisit(NOW.toISOString())).toBe(true);
    expect(Array.from(values.entries())).toEqual([[cursor.BESTIARY_VISIT_KEY, NOW.toISOString()]]);
    expect(cursor.readBestiaryVisit()).toBe(NOW.toISOString());
    values.set(cursor.BESTIARY_VISIT_KEY, 'invalid');
    expect(cursor.readBestiaryVisit()).toBeNull();
  });

  it('falls back to memory when browser storage throws', async () => {
    vi.stubGlobal('window', {
      get localStorage() { throw new Error('storage unavailable'); },
    });
    const cursor = await import('@/components/bestiary/bestiaryVisit');
    expect(cursor.readBestiaryVisit()).toBeNull();
    expect(cursor.writeBestiaryVisit(NOW.toISOString())).toBe(false);
    expect(cursor.readBestiaryVisit()).toBe(NOW.toISOString());
  });
});
