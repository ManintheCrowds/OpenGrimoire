import { z } from 'zod';
import {
  botProfileRetentionCutoff,
  listPersonalBotIds,
  readBotProfilesForDigest,
  type BotProfileRecord,
} from '@/lib/storage/repositories/bot-profiles';
import { readTeamStatusForDigest } from '@/lib/storage/repositories/team-status';
import type { TeamStatusRecord } from '@/lib/team/schema';
import { HISTORY_SCAN_LIMIT } from '@/lib/storage/history-bounds';
import { buildDigest } from './digest';
import type { Digest, DigestWindow } from './digest-format';
import { isBotId, type BotErrorClass, type BotProfile } from './schema';

const WINDOWS: Record<'8h' | '24h' | '7d', number> = {
  '8h': 8 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
};

const timestamp = z
  .string()
  .max(40)
  .datetime({ offset: true })
  .refine((v) => /(?:Z|[+-]\d{2}:\d{2})$/.test(v) && Number.isFinite(Date.parse(v)));

export type DigestQuery = {
  since: string;
  window: DigestWindow;
  visibility?: 'public' | 'private';
};

export function parseDigestQuery(
  params: URLSearchParams,
  now: Date,
): { ok: true; value: DigestQuery } | { ok: false; error: BotErrorClass; field?: string } {
  for (const key of Array.from(params.keys())) {
    if (!['since', 'window', 'visibility'].includes(key)) return { ok: false, error: 'invalid_filter' };
    if (params.getAll(key).length !== 1) return { ok: false, error: 'invalid_filter', field: key };
  }
  if (params.has('since') && params.has('window')) return { ok: false, error: 'invalid_filter' };

  let visibility: DigestQuery['visibility'];
  if (params.has('visibility')) {
    const v = params.get('visibility');
    if (v !== 'public' && v !== 'private') return { ok: false, error: 'invalid_filter', field: 'visibility' };
    visibility = v;
  }

  if (params.has('since')) {
    const parsed = timestamp.safeParse(params.get('since'));
    if (!parsed.success) return { ok: false, error: 'invalid_timestamp', field: 'since' };
    const ms = Date.parse(parsed.data);
    if (ms > now.getTime()) return { ok: false, error: 'invalid_timestamp', field: 'since' };
    return { ok: true, value: { since: new Date(ms).toISOString(), window: 'since', visibility } };
  }

  const window = params.get('window') ?? '24h';
  if (window !== '8h' && window !== '24h' && window !== '7d') {
    return { ok: false, error: 'invalid_filter', field: 'window' };
  }
  return {
    ok: true,
    value: { since: new Date(now.getTime() - WINDOWS[window]).toISOString(), window, visibility },
  };
}

function publishable(p: BotProfile | null | undefined): p is BotProfile {
  return Boolean(p && p.visibility === 'public' && p.lane !== 'personal');
}

function group<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = out.get(k);
    if (list) list.push(row);
    else out.set(k, [row]);
  }
  return out;
}

function latestProfile(rows: readonly BotProfileRecord[]): BotProfileRecord | undefined {
  let latest: BotProfileRecord | undefined;
  for (const row of rows) if (!latest || row.seq > latest.seq) latest = row;
  return latest;
}

/**
 * Build a separate public input. Only currently public, non-personal bots are eligible, and only
 * records made while that bot was public contribute. Private fields are removed before aggregation.
 */
export function publicDigestInput(
  profiles: readonly BotProfileRecord[],
  team: readonly TeamStatusRecord[],
  personal: ReadonlySet<string>,
): { profiles: BotProfileRecord[]; team: TeamStatusRecord[] } {
  const outProfiles: BotProfileRecord[] = [];
  const outTeam: TeamStatusRecord[] = [];
  const profileGroups = group(profiles, (p) => p.bot_id);
  const teamGroups = group(team, (t) => t.agent_id);

  profileGroups.forEach((rows, id) => {
    const latest = latestProfile(rows);
    if (!isBotId(id) || personal.has(id) || !latest || !publishable(latest.profile)) return;

    const ordered = rows.slice().sort((a, b) =>
      Date.parse(a.received_at) - Date.parse(b.received_at) || a.seq - b.seq,
    );
    let previous: string | null = null;
    for (const row of ordered) {
      const p = row.profile;
      if (!publishable(p)) continue;
      const visible = JSON.stringify([p.name, p.lane, p.provenance]);
      // Drop updates that changed only fields unavailable to the public projection.
      if (previous === visible) continue;
      previous = visible;
      outProfiles.push({
        seq: row.seq,
        id: 'public-profile-' + outProfiles.length,
        bot_id: id,
        received_at: row.received_at,
        heartbeat_id: null,
        profile: {
          schema_version: 1,
          bot_id: id,
          name: p.name,
          lane: p.lane,
          current_work: null,
          active_routines_count: null,
          open_prs: [],
          pending_approvals: [],
          recent_trophies: [],
          skills: [],
          handoff_targets: [],
          usage_hint: null,
          sprite_ref: null,
          provenance: p.provenance,
          visibility: 'public',
          last_seen_at: null,
        },
      });
    }

    const statuses = (teamGroups.get(id) ?? []).slice().sort((a, b) =>
      Date.parse(a.updated_at) - Date.parse(b.updated_at) || a.seq - b.seq,
    );
    let previousState: string | null = null;
    let profileIndex = 0;
    let current: BotProfileRecord[] = [];
    for (const status of statuses) {
      const at = Date.parse(status.updated_at);
      // Require every profile at the applicable timestamp to be public, including ties.
      while (profileIndex < ordered.length && Date.parse(ordered[profileIndex].received_at) <= at) {
        const row = ordered[profileIndex];
        if (current.length === 0 || Date.parse(current[0].received_at) !== Date.parse(row.received_at)) {
          current = [row];
        } else {
          current.push(row);
        }
        profileIndex++;
      }
      if (current.length === 0 || !current.every((row) => publishable(row.profile))) continue;
      const state = status.state;
      const signature = String(state);
      if (previousState === signature) continue;
      previousState = signature;
      const publicProfile = latestProfile(current)!.profile!;
      outTeam.push({
        id: 'public-status-' + outTeam.length,
        seq: status.seq,
        schema_version: status.schema_version,
        agent_id: id,
        name: publicProfile.name,
        topic: null,
        task: null,
        state,
        blocker: null,
        waiting_on_andre: null,
        last_activity_at: null,
        source: 'manual',
        updated_at: status.updated_at,
      });
    }
  });

  return { profiles: outProfiles, team: outTeam };
}

export function getDigest(query: DigestQuery, now: Date = new Date()): Digest {
  const until = now.toISOString();
  const cutoff = botProfileRetentionCutoff(now);
  const clamped = Date.parse(query.since) < Date.parse(cutoff);
  const since = clamped ? cutoff : query.since;
  const publicOnly = query.visibility === 'public';
  const teamPage = readTeamStatusForDigest(query.since, until, publicOnly);
  const profilePage = readBotProfilesForDigest(query.since, now, publicOnly);
  const truncated = teamPage.truncated || profilePage.truncated;

  let digest: Digest;
  if (publicOnly) {
    const safe = publicDigestInput(profilePage.records, teamPage.records, listPersonalBotIds());
    digest = buildDigest({ ...safe, since, now, window: query.window, projection: 'public' });
  } else {
    let profiles = profilePage.records;
    let statuses = teamPage.records;
    if (query.visibility === 'private') {
      const personal = listPersonalBotIds();
      const groups = group(profiles, (p) => p.bot_id);
      const isPrivate = (id: string) => {
        const latest = latestProfile(groups.get(id) ?? []);
        return personal.has(id) || !latest || !publishable(latest.profile);
      };
      profiles = profiles.filter((p) => isPrivate(p.bot_id));
      statuses = statuses.filter((t) => isPrivate(t.agent_id));
    }
    digest = buildDigest({ profiles, team: statuses, since, now, window: query.window });
  }
  return {
    ...digest,
    interval: {
      ...digest.interval,
      retention_gap: digest.interval.retention_gap || clamped,
      since_clamped: clamped,
      requested_since: query.since,
    },
    truncated: digest.truncated || truncated,
    coverage: {
      ...digest.coverage,
      truncated,
      row_limit: HISTORY_SCAN_LIMIT,
    },
  };
}
