import { mapAgentStateToSpriteState } from '@/components/agent-sprite/spriteStateMappers';
import {
  listBotProfileHistory,
  listLatestBotProfiles,
  type BotProfileRecord,
} from '@/lib/storage/repositories/bot-profiles';
import { listLatestTeamStatus, listTeamStatusHistory } from '@/lib/storage/repositories/team-status';
import type { TeamStatusRecord } from '@/lib/team/schema';
import {
  BOT_EFFECTIVE_STATUSES,
  BOT_LANES,
  BOT_PROVENANCE,
  BOT_VISIBILITY,
  githubPrUrl,
  isBotId,
  scanBotText,
  type BotProfile,
} from './schema';
import { BESTIARY_ACTIVE_MAX_MIN, computeBotFreshness } from './freshness';

type MissingReason = 'not_reported' | 'no_profile_record' | 'no_status_record' | 'stored_record_invalid';
type ApprovalTarget = BotProfile['pending_approvals'][number]['target'];

function withLink<T extends ApprovalTarget>(target: T) {
  if (target.type === 'github_pr') {
    return { ...target, url: githubPrUrl(target.repo, target.number) };
  }
  if (target.type === 'clarification') {
    return { ...target, url: `/admin/clarification-queue#${encodeURIComponent(target.id)}` };
  }
  return { ...target };
}

export function presentBotProfile(profile: BotProfile) {
  return {
    ...profile,
    open_prs: profile.open_prs.map((pr) => ({ ...pr, url: githubPrUrl(pr.repo, pr.number) })),
    pending_approvals: profile.pending_approvals.map((a) => ({ ...a, target: withLink(a.target) })),
    recent_trophies: profile.recent_trophies.map((t) => ({ ...t, ref: withLink(t.ref) })),
  };
}

function safeTeamText(value: string | null): string | null {
  if (value === null) return null;
  return scanBotText(value) === null ? value : null;
}

function resolveSprite(profile: BotProfile | null): { sprite_ref: string; sprite_fallback: boolean } {
  const ref = profile?.sprite_ref ?? null;
  if (ref === '/sprites/opengrimoire-agent/') return { sprite_ref: ref, sprite_fallback: false };
  if (ref?.startsWith('sigil:')) return { sprite_ref: ref, sprite_fallback: false };
  return { sprite_ref: `sigil:${profile?.lane ?? 'other'}`, sprite_fallback: true };
}

export function buildBotEntry(
  botId: string,
  record: BotProfileRecord | undefined,
  team: TeamStatusRecord | undefined,
  now: Date,
) {
  const profile = record?.profile ?? null;
  const times: string[] = [];
  if (record) times.push(record.received_at);
  if (team) times.push(team.updated_at);
  const fresh = computeBotFreshness(times, now);

  const state = team?.state ?? null;
  const needsAndre = team?.waiting_on_andre?.flag === true;
  let status: 'active' | 'idle' | 'blocked' | 'sleeping' | 'offline';
  switch (state) {
    case 'working':
      status = 'active';
      break;
    case 'waiting':
    case 'idle':
      status = 'idle';
      break;
    case 'blocked':
      status = 'blocked';
      break;
    default:
      status = 'offline';
  }
  if (status === 'idle' && state === 'idle' && fresh.freshness === 'stale') status = 'sleeping';

  let effective: typeof status | 'stale' = status;
  if (!team || fresh.freshness === 'offline') effective = 'offline';
  else if (fresh.freshness === 'stale') effective = 'stale';

  let spriteState: string;
  if (effective === 'offline') spriteState = 'standby';
  else if (state === 'blocked') spriteState = 'fracture';
  else if (needsAndre) spriteState = 'threshold';
  else spriteState = mapAgentStateToSpriteState(state);

  const presented = profile ? presentBotProfile(profile) : null;
  const sprite = resolveSprite(profile);

  let sourceMissing: MissingReason | null = null;
  if (record && !profile) sourceMissing = 'stored_record_invalid';
  else if (!record) sourceMissing = 'no_profile_record';
  else if (!team) sourceMissing = 'no_status_record';

  const entry = {
    schema_version: 1 as const,
    bot_id: botId,
    name: profile?.name ?? (team ? safeTeamText(team.name) : null) ?? botId,
    lane: profile?.lane ?? ('other' as const),
    visibility: profile?.visibility ?? ('private' as const),
    status,
    status_label:
      effective === 'stale' ? 'STALE'
      : effective === 'offline' ? 'OFFLINE'
      : state === 'waiting' ? 'Waiting'
      : status,
    effective_status: effective,
    freshness: fresh.freshness,
    active_now:
      effective === 'active' &&
      fresh.age_ms !== null &&
      fresh.age_ms <= BESTIARY_ACTIVE_MAX_MIN * 60_000,
    needs_andre: needsAndre,
    team_state: state,
    task: team ? safeTeamText(team.task) : null,
    blocker: team ? safeTeamText(team.blocker) : null,
    waiting_on_andre: team?.waiting_on_andre
      ? { flag: team.waiting_on_andre.flag, ask: safeTeamText(team.waiting_on_andre.ask) }
      : null,
    last_activity_at: team?.last_activity_at ?? null,
    team_received_at: team?.updated_at ?? null,
    profile_received_at: record?.received_at ?? null,
    current_work: presented?.current_work ?? null,
    active_routines_count: presented?.active_routines_count ?? null,
    open_prs: presented?.open_prs ?? null,
    pending_approvals: presented?.pending_approvals ?? null,
    recent_trophies: presented?.recent_trophies ?? null,
    skills: presented?.skills ?? null,
    handoff_targets: presented?.handoff_targets ?? null,
    usage_hint: presented?.usage_hint ?? null,
    sprite_ref: sprite.sprite_ref,
    sprite_fallback: sprite.sprite_fallback,
    sprite_state: spriteState,
    sprite_static: effective === 'stale' || effective === 'offline',
    provenance: profile?.provenance ?? null,
    last_seen_at: profile?.last_seen_at ?? null,
    received_at: fresh.received_at,
    reported_by: 'shared key' as const,
    source_missing: sourceMissing,
    source_missing_fields: null as Record<string, MissingReason> | null,
  };

  const missing: Record<string, MissingReason> = {};
  const profileFields = [
    'current_work', 'active_routines_count', 'open_prs', 'pending_approvals', 'recent_trophies',
    'skills', 'handoff_targets', 'usage_hint', 'provenance', 'last_seen_at',
  ] as const;
  for (const field of profileFields) {
    if (entry[field] === null) {
      missing[field] = !record ? 'no_profile_record' : !profile ? 'stored_record_invalid' : 'not_reported';
    }
  }
  if (!profile || profile.sprite_ref === null) {
    missing.sprite_ref = !record ? 'no_profile_record' : !profile ? 'stored_record_invalid' : 'not_reported';
  }
  for (const field of ['team_state', 'task', 'blocker', 'waiting_on_andre', 'last_activity_at', 'team_received_at'] as const) {
    if (entry[field] === null) {
      if (field === 'blocker' && team && team.state !== 'blocked' && team.blocker === null) continue;
      missing[field] = team ? 'not_reported' : 'no_status_record';
    }
  }
  if (entry.waiting_on_andre?.flag && entry.waiting_on_andre.ask === null) {
    missing['waiting_on_andre.ask'] = 'not_reported';
  }
  if (entry.received_at === null) missing.received_at = 'not_reported';
  entry.source_missing_fields = Object.keys(missing).length ? missing : null;
  return entry;
}

export type BotEntry = ReturnType<typeof buildBotEntry>;

export type BotFilters = {
  lane?: string;
  status?: string;
  has_pending_approvals?: boolean;
  visibility?: string;
  provenance?: string;
};

function includes(values: readonly string[], value: string): boolean {
  return values.includes(value);
}

export function parseBotFilters(params: URLSearchParams): { ok: true; value: BotFilters } | { ok: false } {
  const value: BotFilters = {};
  for (const key of Array.from(params.keys())) {
    const all = params.getAll(key);
    if (all.length !== 1) return { ok: false };
    const v = all[0];
    switch (key) {
      case 'lane':
        if (!includes(BOT_LANES, v)) return { ok: false };
        value.lane = v;
        break;
      case 'status':
        if (!includes(BOT_EFFECTIVE_STATUSES, v)) return { ok: false };
        value.status = v;
        break;
      case 'has_pending_approvals':
        if (v !== 'true' && v !== 'false') return { ok: false };
        value.has_pending_approvals = v === 'true';
        break;
      case 'visibility':
        if (!includes(BOT_VISIBILITY, v)) return { ok: false };
        value.visibility = v;
        break;
      case 'provenance':
        if (!includes(BOT_PROVENANCE, v)) return { ok: false };
        value.provenance = v;
        break;
      default:
        return { ok: false };
    }
  }
  return { ok: true, value };
}

function allEntries(now: Date): BotEntry[] {
  const profiles = new Map(listLatestBotProfiles(now).map((p) => [p.bot_id, p]));
  const teams = new Map(listLatestTeamStatus().map((t) => [t.agent_id, t]));
  const ids = new Set<string>();
  profiles.forEach((_v, k) => ids.add(k));
  teams.forEach((_v, k) => ids.add(k));
  const entries: BotEntry[] = [];
  ids.forEach((id) => {
    if (isBotId(id)) entries.push(buildBotEntry(id, profiles.get(id), teams.get(id), now));
  });
  return entries;
}

function rank(e: BotEntry): number {
  if (e.effective_status === 'stale' || e.effective_status === 'offline') return 4;
  if (e.needs_andre) return 0;
  if (e.effective_status === 'blocked') return 1;
  if (e.effective_status === 'active') return 2;
  return 3;
}

export function listBots(filters: BotFilters, now: Date = new Date()) {
  const bots = allEntries(now).filter((e) => {
    if (filters.lane !== undefined && e.lane !== filters.lane) return false;
    if (filters.status !== undefined) {
      // Sleeping is a derived display state whose effective status remains stale.
      if (filters.status === 'sleeping') {
        if (e.status !== 'sleeping' || e.effective_status !== 'stale') return false;
      } else if (e.effective_status !== filters.status) return false;
    }
    if (filters.visibility !== undefined && e.visibility !== filters.visibility) return false;
    if (filters.provenance !== undefined && e.provenance !== filters.provenance) return false;
    if (filters.has_pending_approvals !== undefined) {
      if (e.pending_approvals === null && filters.has_pending_approvals === false) {
        // Unknown approval state must not be reported as having no pending approvals.
        return false;
      }
      const has = (e.pending_approvals?.length ?? 0) > 0;
      if (has !== filters.has_pending_approvals) return false;
    }
    return true;
  });
  bots.sort((a, c) => rank(a) - rank(c) || a.name.localeCompare(c.name) || a.bot_id.localeCompare(c.bot_id));
  return {
    schema_version: 1,
    generated_at: now.toISOString(),
    summary: {
      total: bots.length,
      active_now: bots.filter((e) => e.active_now).length,
      needs_andre: bots.filter((e) => e.needs_andre).length,
      blocked: bots.filter((e) => e.effective_status === 'blocked').length,
      stale_or_offline: bots.filter((e) => e.effective_status === 'stale' || e.effective_status === 'offline').length,
      contains_non_live: bots.some((e) => e.provenance === 'seed' || e.provenance === 'synthetic'),
    },
    bots,
  };
}

export function getBot(botId: string, now: Date = new Date()) {
  const profiles = listBotProfileHistory(botId, 20, now);
  const teams = listTeamStatusHistory({ limit: 20, before: null, agentId: botId }).records;
  if (profiles.length === 0 && teams.length === 0) return null;
  const bot = buildBotEntry(botId, profiles[0], teams[0], now);
  const history = [
    ...profiles.map((p) => ({
      type: 'profile' as const,
      seq: p.seq,
      received_at: p.received_at,
      lane: p.profile?.lane ?? null,
      visibility: p.profile?.visibility ?? 'private',
      provenance: p.profile?.provenance ?? null,
      source_missing: p.profile ? null : 'stored_record_invalid',
    })),
    ...teams.map((t) => ({
      type: 'status' as const,
      seq: t.seq,
      received_at: t.updated_at,
      state: t.state,
      needs_andre: t.waiting_on_andre?.flag === true,
    })),
  ];
  history.sort((a, c) => {
    const diff = Date.parse(c.received_at) - Date.parse(a.received_at);
    if (Number.isFinite(diff) && diff !== 0) return diff;
    return c.seq - a.seq;
  });
  return {
    schema_version: 1,
    generated_at: now.toISOString(),
    bot,
    history: history.slice(0, 20),
  };
}
