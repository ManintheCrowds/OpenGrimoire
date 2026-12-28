import { z } from 'zod';
import { getSqlite } from '@/db/client';
import {
  botProfileRetentionCutoff,
  isPersonalBot,
  readBotProfileBaselines,
  readBotProfileHistory,
  readCurrentBotProfile,
  botHasReplayRecords,
  type BotProfileRecord,
} from '@/lib/storage/repositories/bot-profiles';
import { readTeamStatusBaselines, readTeamStatusHistory } from '@/lib/storage/repositories/team-status';
import {
  readReplayAutoresearch,
  readReplayDecisions,
  type SupplementalReplaySource,
} from '@/lib/storage/repositories/replay-events';
import {
  HISTORY_DAY_MS,
  HISTORY_SCAN_LIMIT,
  REPLAY_HISTORY_DAYS,
  daysBefore,
  type HistoryReadOptions,
} from '@/lib/storage/history-bounds';
import { TEAM_AGENT_STATES, type TeamStatusRecord } from '@/lib/team/schema';
import { formatDigestTime } from './digest-format';
import { sanitizeReplayText, type Replay, type ReplayGap, type ReplayItem, type ReplayWindow } from './replay-format';
import { isBotId, scanBotText, type BotErrorClass, type BotProfile } from './schema';

const WINDOWS: Record<Exclude<ReplayWindow, 'since'>, number> = {
  '24h': HISTORY_DAY_MS,
  '7d': 7 * HISTORY_DAY_MS,
  '30d': 30 * HISTORY_DAY_MS,
  '90d': 90 * HISTORY_DAY_MS,
  '180d': 180 * HISTORY_DAY_MS,
  '365d': 365 * HISTORY_DAY_MS,
};

const timestamp = z.string().max(40).datetime({ offset: true })
  .refine((v) => /(?:Z|[+-]\d{2}:\d{2})$/.test(v) && Number.isFinite(Date.parse(v)));

export type ReplayQuery = {
  since: string;
  until: string;
  window: ReplayWindow;
  visibility?: 'public' | 'private';
  botId?: string;
  limit: number;
};

type Parsed = { ok: true; value: ReplayQuery } | { ok: false; error: BotErrorClass; field?: string };

export function parseReplayQuery(params: URLSearchParams, now: Date, pathBotId?: string): Parsed {
  const allowed = ['since', 'until', 'window', 'visibility', 'limit'];
  if (pathBotId === undefined) allowed.push('bot_id');
  for (const key of Array.from(params.keys())) {
    if (!allowed.includes(key)) return { ok: false, error: 'invalid_filter' };
    if (params.getAll(key).length !== 1) return { ok: false, error: 'invalid_filter', field: key };
  }
  if (params.has('since') && params.has('window')) return { ok: false, error: 'invalid_filter' };

  let botId = pathBotId;
  if (params.has('bot_id')) botId = params.get('bot_id') ?? '';
  if (botId !== undefined && !isBotId(botId)) return { ok: false, error: 'invalid_agent_id', field: 'bot_id' };

  let visibility: ReplayQuery['visibility'];
  if (params.has('visibility')) {
    const v = params.get('visibility');
    if (v !== 'public' && v !== 'private') return { ok: false, error: 'invalid_filter', field: 'visibility' };
    visibility = v;
  }

  let limit = 200;
  if (params.has('limit')) {
    const raw = params.get('limit') ?? '';
    if (!/^[1-9]\d{0,2}$/.test(raw) || Number(raw) > 200) {
      return { ok: false, error: 'invalid_filter', field: 'limit' };
    }
    limit = Number(raw);
  }

  let until = now.getTime();
  if (params.has('until')) {
    const parsed = timestamp.safeParse(params.get('until'));
    if (!parsed.success) return { ok: false, error: 'invalid_timestamp', field: 'until' };
    until = Date.parse(parsed.data);
    if (until > now.getTime() || until < now.getTime() - REPLAY_HISTORY_DAYS * HISTORY_DAY_MS) {
      return { ok: false, error: 'invalid_timestamp', field: 'until' };
    }
  }

  let since: number;
  let window: ReplayWindow;
  if (params.has('since')) {
    const parsed = timestamp.safeParse(params.get('since'));
    if (!parsed.success) return { ok: false, error: 'invalid_timestamp', field: 'since' };
    since = Date.parse(parsed.data);
    if (since > until) return { ok: false, error: 'invalid_timestamp', field: 'since' };
    window = 'since';
  } else {
    const raw = params.get('window') ?? '7d';
    if (!Object.prototype.hasOwnProperty.call(WINDOWS, raw)) {
      return { ok: false, error: 'invalid_filter', field: 'window' };
    }
    window = raw as Exclude<ReplayWindow, 'since'>;
    since = until - WINDOWS[window as Exclude<ReplayWindow, 'since'>];
  }
  return {
    ok: true,
    value: {
      since: new Date(since).toISOString(),
      until: new Date(until).toISOString(),
      window,
      visibility,
      botId,
      limit,
    },
  };
}

function publishable(p: BotProfile | null | undefined): p is BotProfile {
  return Boolean(p && p.visibility === 'public' && p.lane !== 'personal');
}

function safe(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || value.length === 0 || scanBotText(value) !== null) return null;
  const cleaned = sanitizeReplayText(value);
  return cleaned.length > 0 && scanBotText(cleaned) === null ? cleaned : null;
}

function nullableText(value: string | null): string | null {
  return value === null ? null : sanitizeReplayText(value);
}

function sanitizeItem(item: ReplayItem): ReplayItem {
  return {
    ...item,
    id: sanitizeReplayText(item.id),
    bot_id: nullableText(item.bot_id),
    name: sanitizeReplayText(item.name),
    source_record_id: sanitizeReplayText(item.source_record_id),
    server_time_ct: sanitizeReplayText(item.server_time_ct),
    provenance: sanitizeReplayText(item.provenance),
    summary: sanitizeReplayText(item.summary),
    cause: nullableText(item.cause),
    transition: item.transition
      ? { from: nullableText(item.transition.from), to: nullableText(item.transition.to) }
      : null,
    snapshot: {
      state: nullableText(item.snapshot.state),
      task: nullableText(item.snapshot.task),
      lane: nullableText(item.snapshot.lane),
      visibility: nullableText(item.snapshot.visibility),
    },
    ...(item.related_event_ids ? { related_event_ids: item.related_event_ids.map(sanitizeReplayText) } : {}),
  };
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function stateOf(t: TeamStatusRecord): string | null {
  return t.state !== null && (TEAM_AGENT_STATES as readonly string[]).includes(t.state) ? t.state : null;
}

type Ordered = { item: ReplayItem; order: number; seq: number };
const SOURCE_ORDER = { bot_profile: 0, team_status: 1, human_decision: 2, autoresearch: 3 };

function chronological(a: Ordered, b: Ordered): number {
  return Date.parse(a.item.server_time) - Date.parse(b.item.server_time) ||
    a.order - b.order || a.seq - b.seq || compare(a.item.id, b.item.id);
}

/** Read-only reconstruction from stored records. This function never executes or changes anything. */
export function getReplay(query: ReplayQuery, now: Date = new Date()): Replay | null {
  const sqlite = getSqlite();
  return sqlite.transaction(() => buildReplay(query, now))();
}

function buildReplay(query: ReplayQuery, now: Date): Replay | null {
  const publicOnly = query.visibility === 'public';
  const cutoff = botProfileRetentionCutoff(now);
  const lower = daysBefore(now, REPLAY_HISTORY_DAYS);
  const sinceClamped = Date.parse(query.since) < Date.parse(lower);
  const since = sinceClamped ? lower : query.since;
  const until = query.until;

  const currentCache = new Map<string, BotProfileRecord | null>();
  const current = (id: string) => {
    if (!currentCache.has(id)) currentCache.set(id, readCurrentBotProfile(id, now));
    return currentCache.get(id) ?? null;
  };
  const isPublic = (id: string) =>
    isBotId(id) && !isPersonalBot(id) && publishable(current(id)?.profile);

  if (query.botId !== undefined) {
    if (publicOnly ? !isPublic(query.botId) : !botHasReplayRecords(query.botId, now)) return null;
  }

  const options: HistoryReadOptions = {
    since, until, now, inclusive: true, publicOnly, botId: query.botId,
  };
  // Baselines are strictly earlier than the inclusive replay start.
  const baselineOptions: HistoryReadOptions = {
    ...options,
    since: new Date(Date.parse(since) - 1).toISOString(),
  };

  const profilePage = readBotProfileHistory(options);
  const profileBaseline = readBotProfileBaselines(baselineOptions);
  // Public replay never reads or joins team status.
  const teamPage = publicOnly
    ? { records: [] as TeamStatusRecord[], truncated: false }
    : readTeamStatusHistory(options, REPLAY_HISTORY_DAYS);
  const teamBaseline = publicOnly
    ? { records: [] as TeamStatusRecord[], truncated: false }
    : readTeamStatusBaselines(baselineOptions, REPLAY_HISTORY_DAYS);

  const eligible = (id: string): boolean => {
    if (!isBotId(id)) return false;
    if (publicOnly) return isPublic(id);
    if (query.visibility === 'private') return !isPublic(id);
    return true;
  };

  const events: Ordered[] = [];
  const make = (
    source: ReplayItem['source_type'],
    recordId: string,
    time: string,
    bot: string | null,
    name: string,
    rest: Pick<ReplayItem, 'actor_kind' | 'provenance' | 'provenance_mode' | 'summary' | 'cause' | 'transition' | 'snapshot'>,
  ): ReplayItem => {
    const iso = new Date(time).toISOString();
    return {
      id: source + ':' + recordId,
      bot_id: bot,
      name,
      source_type: source,
      source_record_id: recordId,
      server_time: iso,
      server_time_ct: formatDigestTime(iso),
      ...rest,
    };
  };

  const previousProfiles = new Map<string, BotProfileRecord>();
  for (const row of profileBaseline.records) previousProfiles.set(row.bot_id, row);
  const previousTeam = new Map<string, TeamStatusRecord>();
  for (const row of teamBaseline.records) previousTeam.set(row.agent_id, row);

  const profiles = profilePage.records.slice().sort((a, b) =>
    Date.parse(a.received_at) - Date.parse(b.received_at) || a.seq - b.seq);
  const visibleProfiles: BotProfileRecord[] = [];
  for (const row of profiles) {
    if (!eligible(row.bot_id)) continue;
    const p = row.profile;
    if (publicOnly && !publishable(p)) continue;
    visibleProfiles.push(row);
    const prev = previousProfiles.get(row.bot_id)?.profile ?? null;
    previousProfiles.set(row.bot_id, row);
    const publicId = 'public-profile-' + visibleProfiles.length;
    const changes: string[] = [];
    if (!p) {
      changes.push('A stored profile failed validation; its contents are not shown.');
    } else if (!prev) {
      changes.push('First available profile in this replay context.');
    } else {
      if (prev.name !== p.name) changes.push('Name changed.');
      if (prev.lane !== p.lane) changes.push('Lane changed from ' + prev.lane + ' to ' + p.lane + '.');
      if (prev.provenance !== p.provenance) changes.push('Data source changed from ' + prev.provenance + ' to ' + p.provenance + '.');
      if (!publicOnly) {
        if (prev.visibility !== p.visibility) changes.push('Visibility changed from ' + prev.visibility + ' to ' + p.visibility + '.');
        if (prev.current_work !== p.current_work) {
          changes.push(p.current_work ? 'Current work changed to “' + p.current_work + '”.' : 'Current work was cleared.');
        }
        if (JSON.stringify(prev.pending_approvals) !== JSON.stringify(p.pending_approvals)) {
          changes.push('Pending approvals changed from ' + prev.pending_approvals.length + ' to ' + p.pending_approvals.length + '.');
        }
        if (JSON.stringify(prev.recent_trophies) !== JSON.stringify(p.recent_trophies)) changes.push('Recorded milestones changed.');
        if (JSON.stringify(prev.open_prs) !== JSON.stringify(p.open_prs)) changes.push('Pull request status changed.');
        if (JSON.stringify(prev.skills) !== JSON.stringify(p.skills)) changes.push('Skills changed.');
        if (JSON.stringify(prev.handoff_targets) !== JSON.stringify(p.handoff_targets)) changes.push('Declared handoff targets changed.');
      }
      if (changes.length === 0) changes.push('Profile snapshot recorded with no displayed changes.');
    }
    const item = make(
      'bot_profile',
      publicOnly ? publicId : row.id,
      row.received_at,
      row.bot_id,
      p?.name ?? row.bot_id,
      {
        actor_kind: 'agent',
        provenance: p ? 'bot_profile_records · ' + p.provenance : 'bot_profile_records · unreadable',
        provenance_mode: p?.provenance === 'live' ? 'live' : 'synthetic',
        summary: !p ? 'Unreadable profile record' : prev ? 'Profile updated' : 'Profile recorded',
        cause: changes.join(' '),
        transition: p && prev && prev.lane !== p.lane ? { from: prev.lane, to: p.lane } : null,
        snapshot: {
          state: null,
          task: publicOnly ? null : p?.current_work ?? null,
          lane: p?.lane ?? null,
          visibility: p?.visibility ?? null,
        },
      },
    );
    events.push({ item, order: SOURCE_ORDER.bot_profile, seq: row.seq });
  }

  const teams = teamPage.records.slice().sort((a, b) =>
    Date.parse(a.updated_at) - Date.parse(b.updated_at) || a.seq - b.seq);
  for (const row of teams) {
    if (!eligible(row.agent_id)) continue;
    const prev = previousTeam.get(row.agent_id);
    previousTeam.set(row.agent_id, row);
    const state = stateOf(row);
    const previousState = prev ? stateOf(prev) : null;
    const causes: string[] = [];
    if (!prev) causes.push('First available team status in this replay context.');
    else if (previousState !== state) {
      causes.push('Team state changed from ' + (previousState ?? 'unknown') + ' to ' + (state ?? 'unknown') + '.');
    }
    const task = safe(row.task);
    if (task && (!prev || safe(prev.task) !== task)) causes.push('Task reported: “' + task + '”.');
    const blocker = safe(row.blocker);
    if (blocker) causes.push('Blocker reported: “' + blocker + '”.');
    if (row.waiting_on_andre?.flag) {
      const ask = safe(row.waiting_on_andre.ask);
      causes.push(ask ? 'Waiting on operator: “' + ask + '”.' : 'Waiting on operator.');
    }
    if (causes.length === 0) causes.push('Team status snapshot recorded.');
    const profileName = previousProfiles.get(row.agent_id)?.profile?.name;
    const item = make(
      'team_status',
      row.id,
      row.updated_at,
      row.agent_id,
      safe(row.name) ?? profileName ?? row.agent_id,
      {
        actor_kind: 'agent',
        provenance: 'team_status_records · ' + (row.source === 'routine' ? 'routine' : 'manual'),
        provenance_mode: 'live',
        summary: 'Team status: ' + (state ?? 'unknown'),
        cause: causes.join(' '),
        transition: { from: previousState, to: state },
        snapshot: {
          state,
          task: safe(row.task),
          lane: null,
          visibility: null,
        },
      },
    );
    events.push({ item, order: SOURCE_ORDER.team_status, seq: row.seq });
  }

  const supplemental: SupplementalReplaySource[] = publicOnly
    ? (['survey_responses', 'clarification_requests', 'alignment_context_items', 'autoresearch_events'] as const)
      .map((source) => ({ source, status: 'excluded', truncated: false, records: [] }))
    : [
        ...readReplayDecisions({ since, until, botId: query.botId }),
        readReplayAutoresearch({ since, until, botId: query.botId }),
      ];

  for (const source of supplemental) {
    for (const row of source.records) {
      const at = Date.parse(row.time);
      if (!Number.isFinite(at) || at < Date.parse(since) || at > Date.parse(until)) continue;
      let bot = row.bot_id;
      if (bot !== null && !isBotId(bot)) {
        // Links to other kinds of nodes are not attributed to a bot.
        if (query.botId !== undefined) continue;
        bot = null;
      }
      if (bot !== null && !eligible(bot)) continue;
      const type = row.table === 'autoresearch_events' ? 'autoresearch' : 'human_decision';
      const name = bot ? current(bot)?.profile?.name ?? bot : 'Workspace';
      const item = make(type, row.table + ':' + row.id, row.time, bot, name, {
        actor_kind: row.actor_kind,
        provenance: row.table === 'autoresearch_events'
          ? 'autoresearch_events.jsonl · recorded experiment event'
          : row.table + (row.table === 'alignment_context_items' ? ' · intent ledger' : ''),
        provenance_mode: 'live',
        summary: row.summary,
        cause: row.cause,
        transition: row.table === 'clarification_requests' ? { from: 'pending', to: 'answered' } : null,
        snapshot: { state: null, task: null, lane: null, visibility: null },
      });
      events.push({ item, order: SOURCE_ORDER[type], seq: 0 });
    }
  }

  events.sort(chronological);

  // Other sources do not store their own data mode. Use the associated bot's
  // latest available profile at the time of the event so seeded bots stay synthetic.
  const profileModes = new Map<string, { time: number; mode: ReplayItem['provenance_mode'] }[]>();
  for (const row of [...profileBaseline.records, ...profiles]) {
    if (!eligible(row.bot_id)) continue;
    if (publicOnly && !publishable(row.profile)) continue;
    const list = profileModes.get(row.bot_id) ?? [];
    list.push({
      time: Date.parse(row.received_at),
      mode: row.profile?.provenance === 'live' ? 'live' : 'synthetic',
    });
    profileModes.set(row.bot_id, list);
  }
  profileModes.forEach((list) => list.sort((a, b) => a.time - b.time));
  const modeCursors = new Map<string, number>();
  for (const { item } of events) {
    if (item.source_type === 'bot_profile' || item.bot_id === null) continue;
    const list = profileModes.get(item.bot_id);
    if (!list) continue;
    const at = Date.parse(item.server_time);
    let cursor = modeCursors.get(item.bot_id) ?? 0;
    while (cursor < list.length && list[cursor].time <= at) cursor++;
    modeCursors.set(item.bot_id, cursor);
    if (cursor > 0) item.provenance_mode = list[cursor - 1].mode;
  }

  const selected = events.slice(Math.max(0, events.length - query.limit));
  const items = selected.map((e, index) => {
    const item = sanitizeItem(e.item);
    if (!publicOnly) return item;
    // Public identifiers are local to the returned timeline.
    return { ...item, id: 'public-replay-' + (index + 1) };
  });

  const truncated = profilePage.truncated || teamPage.truncated ||
    profileBaseline.truncated || teamBaseline.truncated ||
    supplemental.some((s) => s.truncated) || events.length > items.length;

  const requestedBeyond = Date.parse(query.since) < Date.parse(cutoff);
  const gaps: ReplayGap[] = [];
  if (sinceClamped) {
    gaps.push({
      start: query.since,
      end: lower,
      reason: 'query_limit',
      message: 'Replay reads at most the last 365 days. The requested start was moved forward to that boundary.',
    });
  }
  if (requestedBeyond) {
    gaps.push({
      start: query.since,
      end: Date.parse(until) < Date.parse(cutoff) ? until : cutoff,
      reason: 'profile_retention',
      message: publicOnly
            ? 'Profile records expire after 90 days.'
            : 'Profile records expire after 90 days. Team status has no expiration and may still be available for this period.',
    });
  }

  const baselineProfiles = profileBaseline.records.filter((r) => eligible(r.bot_id) && (!publicOnly || publishable(r.profile)));
  const earliestProfile = visibleProfiles.length ? visibleProfiles[0].received_at : null;
  const availableStart = Math.max(Date.parse(since), Date.parse(cutoff));
  let earlierAbsent = false;
  if (availableStart <= Date.parse(until) && baselineProfiles.length === 0 && !profilePage.truncated && !profileBaseline.truncated) {
    const end = earliestProfile ? Date.parse(earliestProfile) : Date.parse(until);
    if (end > availableStart || earliestProfile === null) {
      earlierAbsent = true;
      gaps.push({
        start: new Date(availableStart).toISOString(),
        end: new Date(end).toISOString(),
        reason: 'earlier_records_absent',
        message: earliestProfile
          ? 'No earlier profile record is available before the first profile shown. Absence does not mean that nothing happened.'
          : 'No profile records are available for this interval. Absence does not mean that nothing happened.',
      });
    }
  }

  const human = items.filter((i) => i.actor_kind === 'human').length;
  return {
    schema_version: 1,
    read_only: true,
    projection: publicOnly ? 'public' : 'operator',
    bot_id: query.botId ?? null,
    generated_at: now.toISOString(),
    interval: {
      window: query.window,
      requested_since: query.since,
      since,
      until,
      since_clamped: sinceClamped,
      timezone: 'America/Chicago',
    },
    items,
    counts: { total: items.length, human, agent: items.length - human },
    truncated,
    limits: { items: query.limit, rows_per_source: HISTORY_SCAN_LIMIT },
    retention: {
      bot_profile_retention_days: 90,
      bot_profile_cutoff: cutoff,
      team_status_ttl_days: null,
      max_query_days: REPLAY_HISTORY_DAYS,
      gap: gaps.length > 0,
      requested_beyond_retention: requestedBeyond,
      earlier_records_absent: earlierAbsent,
      earliest_profile_at: earliestProfile,
      gaps,
      note: publicOnly
        ? 'Bot profiles expire after 90 days. Replay does not preserve or extend expired profile data.'
        : 'Bot profiles expire after 90 days. Team status has no TTL. Replay does not preserve or extend expired profile data.',
    },
    sources: [
      { source: 'bot_profile_records', status: 'available', truncated: profilePage.truncated || profileBaseline.truncated },
      publicOnly
        ? { source: 'team_status_records', status: 'excluded', truncated: false }
        : {
            source: 'team_status_records',
            status: sqliteExists('team_status_records') ? 'available' : 'unavailable',
            truncated: teamPage.truncated || teamBaseline.truncated,
          },
      ...supplemental.map((s) => ({ source: s.source, status: s.status, truncated: s.truncated })),
    ],
    note: 'Replay shows recorded changes only. It is read-only and never re-executes actions.',
  };
}

function sqliteExists(table: string): boolean {
  return getSqlite().prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
}
