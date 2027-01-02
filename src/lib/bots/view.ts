import { mapAgentStateToSpriteState } from '@/components/agent-sprite/spriteStateMappers';
import {
  isPersonalBot,
  listBotProfileHistory,
  listPersonalBotIds,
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
import { loadDesignOverrideMap, resolveBotDesignSpec } from './design-resolve';
import type { BotDesignSpec } from './design-schema';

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
  designOverride: BotDesignSpec | null = null,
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
    design_spec: resolveBotDesignSpec(
      {
        bot_id: botId,
        name: profile?.name ?? (team ? safeTeamText(team.name) : null) ?? botId,
        lane: profile?.lane ?? 'other',
        skills: presented?.skills ?? null,
        sprite_ref: sprite.sprite_ref,
        sprite_fallback: sprite.sprite_fallback,
      },
      designOverride,
    ),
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

export const BOT_TRIAGE = ['active_now', 'needs_operator', 'blocked', 'stale_or_offline'] as const;
export type BotTriage = (typeof BOT_TRIAGE)[number];

function matchesTriage(e: BotEntry, triage: BotTriage): boolean {
  switch (triage) {
    case 'active_now':
      return e.active_now;
    case 'needs_operator':
      return e.needs_andre;
    case 'blocked':
      return e.effective_status === 'blocked';
    case 'stale_or_offline':
      return e.effective_status === 'stale' || e.effective_status === 'offline';
  }
}

export type BotFilters = {
  triage?: BotTriage;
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
      case 'triage':
        if (!includes(BOT_TRIAGE, v)) return { ok: false };
        value.triage = v as BotTriage;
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

function protectEntry(entry: BotEntry, personal: boolean): BotEntry {
  if ((personal || entry.lane === 'personal') && entry.visibility !== 'private') {
    return { ...entry, visibility: 'private' };
  }
  return entry;
}

/** Allowlisted display fields only. Never spread an operator entry into this projection. */
export function toPublicBot(entry: BotEntry) {
  const effective = entry.effective_status;
  let spriteState = 'standby';
  if (effective !== 'offline') {
    if (entry.status === 'blocked') spriteState = 'fracture';
    else if (entry.status === 'active') spriteState = 'conduit';
    else if (entry.team_state === 'waiting') spriteState = 'threshold';
  }
  const spriteRef =
    entry.sprite_ref === '/sprites/opengrimoire-agent/' || entry.sprite_ref.startsWith('sigil:')
      ? entry.sprite_ref
      : 'sigil:fallback';
  return {
    schema_version: 1 as const,
    projection: 'public' as const,
    bot_id: entry.bot_id,
    name: entry.name,
    lane: entry.lane,
    visibility: 'public' as const,
    effective_status: effective,
    status_label: entry.status_label,
    freshness: entry.freshness,
    active_now: entry.active_now,
    sprite_ref: spriteRef,
    sprite_fallback: entry.sprite_fallback,
    sprite_state: spriteState,
    sprite_static: entry.sprite_static,
    state_known: ['working', 'waiting', 'blocked', 'idle'].includes(entry.team_state ?? ''),
    provenance: entry.provenance,
  };
}

export type PublicBotEntry = ReturnType<typeof toPublicBot>;

function allEntries(now: Date): BotEntry[] {
  const profiles = new Map(listLatestBotProfiles(now).map((p) => [p.bot_id, p]));
  const teams = new Map(listLatestTeamStatus().map((t) => [t.agent_id, t]));
  const personal = listPersonalBotIds();
  const overrides = loadDesignOverrideMap();
  const ids = new Set<string>();
  profiles.forEach((_v, k) => ids.add(k));
  teams.forEach((_v, k) => ids.add(k));
  const entries: BotEntry[] = [];
  ids.forEach((id) => {
    if (isBotId(id)) {
      entries.push(
        protectEntry(
          buildBotEntry(id, profiles.get(id), teams.get(id), now, overrides.get(id) ?? null),
          personal.has(id),
        ),
      );
    }
  });
  return entries;
}

function rank(e: BotEntry): number {
  // Bots waiting on the operator come first, even when their data is stale or offline.
  if (e.needs_andre) return 0;
  if (e.effective_status === 'stale' || e.effective_status === 'offline') return 4;
  if (e.effective_status === 'blocked') return 1;
  if (e.effective_status === 'active') return 2;
  return 3;
}

/** Public ordering must not reveal whether a bot is waiting on the operator. */
function publicRank(e: BotEntry): number {
  if (e.effective_status === 'stale' || e.effective_status === 'offline') return 4;
  if (e.effective_status === 'blocked') return 1;
  if (e.effective_status === 'active') return 2;
  return 3;
}

export const BOTS_LIST_DEFAULT_LIMIT = 50;
export const BOTS_LIST_MAX_LIMIT = 200;

type Position = { rank: number; name: string; id: string };
export type BotPagination = { limit: number; cursor: Position | null };

function comparePositions(a: Position, b: Position): number {
  return a.rank - b.rank || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

function position(e: BotEntry, isPublic: boolean): Position {
  return { rank: isPublic ? publicRank(e) : rank(e), name: e.name, id: e.bot_id };
}

function encodeCursor(p: Position): string {
  return Buffer.from(JSON.stringify([p.rank, p.name, p.id]), 'utf8').toString('base64url');
}

function decodeCursor(value: string): Position | null {
  if (!value || value.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 3) return null;
    const [r, name, id] = parsed as unknown[];
    if (typeof r !== 'number' || !Number.isInteger(r) || r < 0 || r > 4) return null;
    if (typeof name !== 'string' || name.length > 500) return null;
    if (typeof id !== 'string' || !isBotId(id)) return null;
    const result = { rank: r, name, id };
    return encodeCursor(result) === value ? result : null;
  } catch {
    return null;
  }
}

export function parseBotListQuery(
  params: URLSearchParams,
):
  | { ok: true; filters: BotFilters; pagination: BotPagination }
  | { ok: false; error: 'invalid_filter' | 'invalid_pagination'; field?: string } {
  const filterParams = new URLSearchParams();
  params.forEach((value, key) => {
    if (key !== 'limit' && key !== 'cursor') filterParams.append(key, value);
  });
  const filters = parseBotFilters(filterParams);
  if (!filters.ok) return { ok: false, error: 'invalid_filter' };
  // Approval state is not part of the public projection, so it cannot be used as a public filter.
  if (filters.value.visibility === 'public' && filters.value.has_pending_approvals !== undefined) {
    return { ok: false, error: 'invalid_filter', field: 'has_pending_approvals' };
  }

  if (filters.value.visibility === 'public' && filters.value.triage === 'needs_operator') {
    return { ok: false, error: 'invalid_filter', field: 'triage' };
  }

  let limit = BOTS_LIST_DEFAULT_LIMIT;
  const limits = params.getAll('limit');
  if (limits.length > 1) return { ok: false, error: 'invalid_pagination', field: 'limit' };
  if (limits.length === 1) {
    const raw = limits[0];
    if (!/^\d{1,4}$/.test(raw)) return { ok: false, error: 'invalid_pagination', field: 'limit' };
    limit = Number(raw);
    if (limit < 1 || limit > BOTS_LIST_MAX_LIMIT) {
      return { ok: false, error: 'invalid_pagination', field: 'limit' };
    }
  }
  let cursor: Position | null = null;
  const cursors = params.getAll('cursor');
  if (cursors.length > 1) return { ok: false, error: 'invalid_pagination', field: 'cursor' };
  if (cursors.length === 1) {
    cursor = decodeCursor(cursors[0]);
    if (!cursor) return { ok: false, error: 'invalid_pagination', field: 'cursor' };
  }
  return { ok: true, filters: filters.value, pagination: { limit, cursor } };
}

export function listBots(
  filters: BotFilters,
  now: Date = new Date(),
  pagination: BotPagination = { limit: BOTS_LIST_DEFAULT_LIMIT, cursor: null },
) {
  const isPublic = filters.visibility === 'public';
  const matching = allEntries(now).filter((e) => {
    if (filters.lane !== undefined && e.lane !== filters.lane) return false;
    if (filters.status !== undefined) {
      // Sleeping is a derived display state whose effective status remains stale.
      if (filters.status === 'sleeping') {
        if (e.status !== 'sleeping' || e.effective_status !== 'stale') return false;
      } else if (e.effective_status !== filters.status) return false;
    }
    if (filters.visibility !== undefined && e.visibility !== filters.visibility) return false;
    if (isPublic && (e.visibility !== 'public' || e.lane === 'personal')) return false;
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
  const triage = filters.triage;
  const bots = triage
    ? matching.filter((e) => !(isPublic && triage === 'needs_operator') && matchesTriage(e, triage))
    : matching;
  bots.sort((a, c) => comparePositions(position(a, isPublic), position(c, isPublic)));

  const limit = Number.isInteger(pagination.limit)
    ? Math.max(1, Math.min(BOTS_LIST_MAX_LIMIT, pagination.limit))
    : BOTS_LIST_DEFAULT_LIMIT;
  const cursor = pagination.cursor;
  const remaining = cursor
    ? bots.filter((e) => comparePositions(position(e, isPublic), cursor) > 0)
    : bots;
  const page = remaining.slice(0, limit);
  const next_cursor =
    remaining.length > page.length && page.length > 0
      ? encodeCursor(position(page[page.length - 1], isPublic))
      : null;

  const summary = {
    total: bots.length,
    active_now: bots.filter((e) => e.active_now).length,
    blocked: bots.filter((e) => e.effective_status === 'blocked').length,
    stale_or_offline: bots.filter((e) => e.effective_status === 'stale' || e.effective_status === 'offline').length,
    contains_non_live: bots.some((e) => e.provenance === 'seed' || e.provenance === 'synthetic'),
  };
  // Triage controls keep the counts from before the selected triage filter.
  const kpi = {
    total: matching.length,
    active_now: matching.filter((e) => e.active_now).length,
    blocked: matching.filter((e) => e.effective_status === 'blocked').length,
    stale_or_offline: matching.filter((e) => e.effective_status === 'stale' || e.effective_status === 'offline').length,
    contains_non_live: matching.some((e) => e.provenance === 'seed' || e.provenance === 'synthetic'),
  };
  const provenance = {
    live: bots.filter((e) => e.provenance === 'live').length,
    seed: bots.filter((e) => e.provenance === 'seed').length,
    synthetic: bots.filter((e) => e.provenance === 'synthetic').length,
  };
  if (isPublic) {
    return {
      schema_version: 1,
      generated_at: now.toISOString(),
      projection: 'public' as const,
      summary,
      kpi_summary: kpi,
      provenance_counts: provenance,
      bots: page.map(toPublicBot),
      limit,
      next_cursor,
    };
  }
  return {
    schema_version: 1,
    generated_at: now.toISOString(),
    summary: {
      ...summary,
      needs_andre: bots.filter((e) => e.needs_andre).length,
    },
    kpi_summary: {
      ...kpi,
      needs_andre: matching.filter((e) => e.needs_andre).length,
    },
    provenance_counts: provenance,
    bots: page,
    limit,
    next_cursor,
  };
}

export function getBot(botId: string, now: Date = new Date()) {
  const profiles = listBotProfileHistory(botId, 20, now);
  const teams = listTeamStatusHistory({ limit: 20, before: null, agentId: botId }).records;
  if (profiles.length === 0 && teams.length === 0) return null;
  const bot = protectEntry(
    buildBotEntry(botId, profiles[0], teams[0], now, loadDesignOverrideMap().get(botId) ?? null),
    isPersonalBot(botId),
  );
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

/** Public detail view: no history and no internal fields. Private or missing bots are indistinguishable. */
export function getPublicBot(botId: string, now: Date = new Date()) {
  const result = getBot(botId, now);
  if (!result || result.bot.visibility !== 'public' || result.bot.lane === 'personal') return null;
  return {
    schema_version: 1,
    generated_at: result.generated_at,
    projection: 'public' as const,
    bot: toPublicBot(result.bot),
  };
}
