import type { BotProfileRecord } from '@/lib/storage/repositories/bot-profiles';
import { TEAM_AGENT_STATES, type TeamStatusRecord } from '@/lib/team/schema';
import {
  formatDigestTime,
  formatElapsed,
  type Digest,
  type DigestCategory,
  type DigestItem,
  type DigestKind,
  type DigestWindow,
} from './digest-format';
import { isBotId, scanBotText, type BotProfile } from './schema';

export const DIGEST_ITEM_LIMIT = 200;
const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export type DigestInput = {
  profiles: readonly BotProfileRecord[];
  team?: readonly TeamStatusRecord[];
  since: string;
  now: Date;
  window?: DigestWindow;
  projection?: 'operator' | 'public';
};

type Tracked = DigestItem & { condition: string | null; order: number };
type Event =
  | { source: 'profile'; bot: string; at: number; seq: number; record: BotProfileRecord }
  | { source: 'team_status'; bot: string; at: number; seq: number; record: TeamStatusRecord };

const CATEGORY_ORDER: Record<DigestCategory, number> = {
  needs_operator: 0,
  issues: 1,
  progress: 2,
  changes: 3,
};

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function safe(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  return scanBotText(value) === null ? value : null;
}

function shown(value: string | null | undefined, fallback = 'not reported'): string {
  return value === null || value === undefined || value === '' ? fallback : '“' + value + '”';
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function trophyKey(t: BotProfile['recent_trophies'][number]): string {
  return JSON.stringify([t.label, t.ref.type, t.ref.type === 'github_pr' ? t.ref.repo : null,
    t.ref.type === 'github_pr' ? t.ref.number : null, t.completed_at]);
}

function prKey(pr: { repo: string; number: number }): string {
  return pr.repo + '#' + pr.number;
}

function failed(state: string | undefined): boolean {
  return state === 'failure' || state === 'error';
}

function profileContent(p: BotProfile): string {
  const { last_seen_at: _seen, ...rest } = p;
  void _seen;
  return JSON.stringify(rest);
}

function teamState(t: TeamStatusRecord): string | null {
  return t.state !== null && (TEAM_AGENT_STATES as readonly string[]).includes(t.state) ? t.state : null;
}

function isBlocked(t: TeamStatusRecord | undefined): boolean {
  return Boolean(t && (t.state === 'blocked' || safe(t.blocker)));
}

function waiting(t: TeamStatusRecord | undefined): boolean {
  return t?.waiting_on_andre?.flag === true;
}

type Condition = {
  key: string;
  kind: DigestKind;
  category: DigestCategory;
  title: string;
  cause: string;
  value: string;
};

function profileConditions(p: BotProfile): Map<string, Condition> {
  const out = new Map<string, Condition>();
  for (const a of p.pending_approvals) {
    const key = 'approval:' + a.id;
    const policy = a.kind === 'noca_gate' || a.kind === 'routine_budget';
    out.set(key, {
      key,
      kind: 'needs_operator',
      category: 'needs_operator',
      title: policy ? 'Policy decision needs operator' : 'Waiting on operator',
      cause: 'Pending approval: ' + shown(a.summary) + '. Operator decides.',
      value: JSON.stringify([a.kind, a.summary, a.target]),
    });
  }
  for (const pr of p.open_prs) {
    if (!failed(pr.ci_state)) continue;
    const key = 'ci:' + prKey(pr);
    out.set(key, {
      key,
      kind: 'failure',
      category: 'issues',
      title: 'Pull request checks failed',
      cause: 'Checks for ' + prKey(pr) + ' reported ' + pr.ci_state + '.',
      value: pr.ci_state,
    });
  }
  return out;
}

function teamConditions(t: TeamStatusRecord): Map<string, Condition> {
  const out = new Map<string, Condition>();
  if (waiting(t)) {
    const ask = safe(t.waiting_on_andre?.ask);
    out.set('waiting', {
      key: 'waiting',
      kind: 'needs_operator',
      category: 'needs_operator',
      title: 'Waiting on operator',
      cause: ask ? 'Operator decision requested: ' + shown(ask) + '.' : 'Team status reports that the operator is needed.',
      value: JSON.stringify([true, ask]),
    });
  }
  if (t.state === 'blocked' || (typeof t.blocker === 'string' && t.blocker.length > 0)) {
    const blocker = safe(t.blocker);
    out.set('blocked', {
      key: 'blocked',
      kind: 'blocked',
      category: 'issues',
      title: 'Blocked',
      cause: blocker ? 'Blocker reported: ' + shown(blocker) + '.' : 'Team status reports a blocker without displayable details.',
      value: JSON.stringify([t.state === 'blocked', blocker]),
    });
  }
  return out;
}

/** Pure, deterministic digest. Uses server receipt times and never infers unrecorded actions. */
export function buildDigest(input: DigestInput): Digest {
  const until = input.now.getTime();
  const since = Date.parse(input.since);
  if (!Number.isFinite(until) || !Number.isFinite(since) || since > until) {
    throw new Error('invalid digest interval');
  }
  const projection = input.projection ?? 'operator';
  const cutoff = until - RETENTION_MS;
  const events: Event[] = [];

  for (const record of input.profiles) {
    const at = Date.parse(record.received_at);
    if (!Number.isFinite(at) || at < cutoff || at > until || !isBotId(record.bot_id)) continue;
    events.push({ source: 'profile', bot: record.bot_id, at, seq: record.seq, record });
  }
  for (const record of input.team ?? []) {
    const at = Date.parse(record.updated_at);
    if (!Number.isFinite(at) || at > until || !isBotId(record.agent_id)) continue;
    events.push({ source: 'team_status', bot: record.agent_id, at, seq: record.seq, record });
  }
  events.sort((a, b) =>
    a.at - b.at ||
    compare(a.source, b.source) ||
    a.seq - b.seq ||
    compare(a.record.id, b.record.id),
  );

  const profiles = new Map<string, BotProfile>();
  const teams = new Map<string, TeamStatusRecord>();
  const seen = new Set<string>();
  const seenTrophies = new Map<string, Set<string>>();
  const invalid = new Set<string>();
  const items: Tracked[] = [];
  const routine = { total: 0, repeated_heartbeats: 0, minor_updates: 0 };
  let baselineCaptured = false;

  type Baseline = { event: Event; condition: Condition };
  let baseline: Baseline[] = [];

  function captureBaseline() {
    if (baselineCaptured) return;
    baselineCaptured = true;
    const latest = new Map<string, Event>();
    for (const e of events) {
      if (e.at > since) break;
      latest.set(e.source + ':' + e.bot, e);
    }
    baseline = [];
    latest.forEach((e) => {
      if (e.source === 'profile') {
        const p = profiles.get(e.bot);
        if (p) profileConditions(p).forEach((condition) => baseline.push({ event: e, condition }));
      } else {
        const t = teams.get(e.bot);
        if (t) teamConditions(t).forEach((condition) => baseline.push({ event: e, condition }));
      }
    });
  }

  function nameOf(e: Event): string {
    const p = profiles.get(e.bot);
    if (p) return p.name;
    if (e.source === 'team_status') return safe(e.record.name) ?? e.bot;
    return safe(teams.get(e.bot)?.name) ?? e.bot;
  }

  function make(
    e: Event,
    kind: DigestKind,
    category: DigestCategory,
    title: string,
    cause: string,
    condition: string | null = null,
    carried = false,
  ): Tracked {
    const at = new Date(e.at).toISOString();
    return {
      id: String(items.length + 1),
      bot_id: e.bot,
      name: nameOf(e),
      source: e.source,
      kind,
      category,
      title,
      cause,
      recorded_at: at,
      recorded_at_ct: formatDigestTime(e.at),
      provenance: profiles.get(e.bot)?.provenance ?? null,
      carried_over: carried,
      resolved: false,
      condition: condition === null ? null : e.source + ':' + e.bot + ':' + condition,
      order: items.length,
    };
  }

  for (const e of events) {
    if (e.at > since) captureBaseline();
    const inWindow = e.at > since;
    const startCount = items.length;
    const add = (
      kind: DigestKind,
      category: DigestCategory,
      title: string,
      cause: string,
      condition: string | null = null,
    ) => {
      if (inWindow) items.push(make(e, kind, category, title, cause, condition));
    };

    let minor = false;
    let repeated = false;

    if (e.source === 'profile') {
      const p = e.record.profile;
      if (!p) {
        if (!invalid.has(e.bot)) {
          add('health', 'issues', 'Unreadable profile record', 'A stored profile failed validation; its contents are not shown.');
        }
        invalid.add(e.bot);
        if (inWindow && items.length === startCount) {
          routine.repeated_heartbeats++;
        }
        continue;
      }
      if (invalid.has(e.bot)) {
        add('recovered', 'progress', 'Profile readable again', 'A later profile record passed validation.');
        invalid.delete(e.bot);
      }
      const prev = profiles.get(e.bot);
      profiles.set(e.bot, p);
      const first = !seen.has(e.bot);
      seen.add(e.bot);

      if (first) {
        add(
          'new_bot',
          'changes',
          projection === 'public' ? 'Public profile recorded' : 'New bot',
          projection === 'public'
            ? 'First available public profile in the ' + p.lane + ' lane.'
            : 'First retained profile recorded in the ' + p.lane + ' lane' +
              (p.current_work ? '; working on ' + shown(p.current_work) : '') + '.',
        );
      } else if (!prev) {
        if (p.current_work && p.current_work !== safe(teams.get(e.bot)?.task)) {
          add('task_changed', 'changes', 'Task recorded', 'Profile recorded current work: ' + shown(p.current_work) + '.');
        }
      } else {
        if (prev.current_work !== p.current_work) {
          add(
            'task_changed',
            'changes',
            'Task changed',
            p.current_work
              ? 'Current work changed from ' + shown(prev.current_work) + ' to ' + shown(p.current_work) + '.'
              : 'Current work ' + shown(prev.current_work) + ' was cleared; no replacement task was reported.',
          );
        }
        if (prev.lane !== p.lane) {
          add('status_changed', 'changes', 'Lane changed', 'Profile lane changed from ' + prev.lane + ' to ' + p.lane + '.');
        }
        if (prev.visibility !== p.visibility) {
          add(
            'status_changed',
            'issues',
            'Visibility changed',
            'Profile visibility changed from ' + prev.visibility + ' to ' + p.visibility + '.',
          );
        }
        if (prev.provenance !== p.provenance) {
          add(
            'status_changed',
            'changes',
            'Data source changed',
            'Profile provenance changed from ' + prev.provenance + ' to ' + p.provenance + '.',
          );
        }
      }

      const before = prev ? profileConditions(prev) : new Map<string, Condition>();
      const after = profileConditions(p);
      after.forEach((c, key) => {
        const old = before.get(key);
        if (!old || old.value !== c.value) add(c.kind, c.category, c.title, c.cause, key);
      });
      if (prev) {
        for (const a of prev.pending_approvals) {
          if (!p.pending_approvals.some((next) => next.id === a.id)) {
            add(
              'status_changed',
              'changes',
              'Request no longer pending',
              'The approval request ' + shown(a.summary) + ' is absent from the later profile. The outcome was not recorded.',
            );
          }
        }
        for (const pr of prev.open_prs) {
          if (!failed(pr.ci_state)) continue;
          const next = p.open_prs.find((n) => prKey(n) === prKey(pr));
          if (next?.ci_state === 'success') {
            add('recovered', 'progress', 'Checks recovered', 'Checks for ' + prKey(pr) + ' changed from ' + pr.ci_state + ' to success.');
          }
        }
      }

      let trophies = seenTrophies.get(e.bot);
      if (!trophies) {
        trophies = new Set<string>();
        seenTrophies.set(e.bot, trophies);
      }
      for (const trophy of p.recent_trophies) {
        const key = trophyKey(trophy);
        if (trophies.has(key)) continue;
        trophies.add(key);
        add(
          'completed',
          'progress',
          'Completed milestone',
          'Profile recorded the trophy ' + shown(trophy.label) + ', completed ' + formatDigestTime(trophy.completed_at) + '.',
        );
      }

      if (prev) {
        repeated = profileContent(prev) === profileContent(p);
        minor = !repeated;
      } else {
        minor = !first;
      }
    } else {
      const t = e.record;
      const prev = teams.get(e.bot);
      teams.set(e.bot, t);
      const first = !seen.has(e.bot);
      seen.add(e.bot);
      const task = safe(t.task);
      const state = teamState(t);

      if (first) {
        add(
          'new_bot',
          'changes',
          projection === 'public' ? 'Public profile recorded' : 'New bot',
          'First available team status recorded' +
            (state ? ' with state ' + state : '') +
            (task ? '; task ' + shown(task) : '') + '.',
        );
      } else if (!prev) {
        if (task && task !== profiles.get(e.bot)?.current_work) {
          add('task_changed', 'changes', 'Task recorded', 'Team status recorded task: ' + shown(task) + '.');
        }
      } else if (safe(prev.task) !== task) {
        add(
          'task_changed',
          'changes',
          'Task changed',
          task
            ? 'Team task changed from ' + shown(safe(prev.task)) + ' to ' + shown(task) + '.'
            : 'Team task ' + shown(safe(prev.task)) + ' was cleared; no replacement task was reported.',
        );
      }

      const before = prev ? teamConditions(prev) : new Map<string, Condition>();
      const after = teamConditions(t);
      after.forEach((c, key) => {
        const old = before.get(key);
        if (!old || old.value !== c.value) {
          const transition =
            key === 'blocked' && prev && teamState(prev) !== state
              ? ' State changed from ' + (teamState(prev) ?? 'unknown') + ' to ' + (state ?? 'unknown') + '.'
              : '';
          add(c.kind, c.category, c.title, c.cause + transition, key);
        }
      });

      if (prev) {
        const previousState = teamState(prev);
        const wasBlocked = before.has('blocked');
        if (wasBlocked && !after.has('blocked')) {
          add(
            'recovered',
            'progress',
            'Recovered',
            'Blocker cleared; team state changed from ' + (previousState ?? 'unknown') + ' to ' + (state ?? 'unknown') + '.',
          );
        } else if (previousState !== state && !after.has('blocked')) {
          add(
            'status_changed',
            'changes',
            'Status changed',
            'Team state changed from ' + (previousState ?? 'unknown') + ' to ' + (state ?? 'unknown') + '.',
          );
        } else if (previousState !== state && after.has('blocked') && before.has('blocked') &&
                   before.get('blocked')?.value === after.get('blocked')?.value) {
          add(
            'status_changed',
            'changes',
            'Status changed',
            'Team state changed from ' + (previousState ?? 'unknown') + ' to ' + (state ?? 'unknown') + '.',
          );
        }
        if (waiting(prev) && !waiting(t)) {
          add(
            'status_changed',
            'changes',
            'Operator request cleared',
            'Team status no longer reports waiting on the operator. The decision itself was not recorded.',
          );
        }
        const content = (r: TeamStatusRecord) => [
          r.name, r.topic, r.task, r.state, r.blocker,
          r.waiting_on_andre?.flag ?? null, r.waiting_on_andre?.ask ?? null,
        ];
        repeated = same(content(prev), content(t));
        minor = !repeated;
      } else {
        minor = !first;
      }
    }

    if (inWindow && items.length === startCount) {
      if (repeated) routine.repeated_heartbeats++;
      else if (minor) routine.minor_updates++;
    }
  }
  captureBaseline();

  function active(item: Tracked): boolean {
    if (!item.condition) return true;
    let conditions: Map<string, Condition>;
    if (item.source === 'profile') {
      const p = profiles.get(item.bot_id);
      conditions = p ? profileConditions(p) : new Map();
    } else {
      const t = teams.get(item.bot_id);
      conditions = t ? teamConditions(t) : new Map();
    }
    let found = false;
    conditions.forEach((_c, key) => {
      if (item.source + ':' + item.bot_id + ':' + key === item.condition) found = true;
    });
    return found;
  }

  const recorded = items.length;
  const emitted = new Set(items.map((i) => i.condition).filter((c): c is string => c !== null));
  for (const b of baseline) {
    const c = b.condition;
    const item = make(b.event, c.kind, c.category, c.title, c.cause, c.key, true);
    if (item.condition && !emitted.has(item.condition) && active(item)) items.push(item);
  }

  // Keep only the latest occurrence of the same still-active condition in the priority groups.
  const latestCondition = new Map<string, number>();
  items.forEach((item, index) => {
    if (item.condition) latestCondition.set(item.condition, index);
  });

  const result: Tracked[] = [];
  items.forEach((item, index) => {
    const copy = { ...item };
    if (copy.condition) {
      if (!active(copy)) {
        copy.resolved = true;
        copy.category = 'changes';
      } else if (latestCondition.get(copy.condition) !== index) {
        copy.resolved = true;
        copy.category = 'changes';
      }
    }
    // Use the latest available name so a renamed bot is consistent across the digest.
    const p = profiles.get(copy.bot_id);
    if (p) {
      copy.name = p.name;
      copy.provenance = p.provenance;
    }
    result.push(copy);
  });

  // The same request is often reported by both a profile and team status. Show it once.
  const deduped: Tracked[] = [];
  const decisionText = (item: Tracked): string | null => {
    if (item.category !== 'needs_operator') return null;
    const match = /“(.*)”/.exec(item.cause);
    return match ? item.bot_id + ':' + match[1] : null;
  };
  for (const item of result) {
    const text = decisionText(item);
    const duplicate = text === null ? -1 : deduped.findIndex(
      (other) => other.source !== item.source && decisionText(other) === text,
    );
    if (duplicate >= 0) {
      const other = deduped[duplicate];
      if (Date.parse(item.recorded_at) > Date.parse(other.recorded_at)) deduped[duplicate] = item;
      continue;
    }
    deduped.push(item);
  }

  deduped.sort((a, b) =>
    CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category] ||
    Date.parse(b.recorded_at) - Date.parse(a.recorded_at) ||
    compare(a.bot_id, b.bot_id) ||
    a.order - b.order,
  );

  const counts: Record<DigestCategory, number> = { needs_operator: 0, issues: 0, progress: 0, changes: 0 };
  deduped.forEach((item) => { counts[item.category]++; });
  routine.total = routine.repeated_heartbeats + routine.minor_updates;

  const output = deduped.slice(0, DIGEST_ITEM_LIMIT).map((item, index): DigestItem => ({
    id: String(index + 1),
    bot_id: item.bot_id,
    name: item.name,
    source: item.source,
    kind: item.kind,
    category: item.category,
    title: item.title,
    cause: item.cause,
    recorded_at: item.recorded_at,
    recorded_at_ct: item.recorded_at_ct,
    provenance: item.provenance,
    carried_over: item.carried_over,
    resolved: item.resolved,
  }));

  return {
    schema_version: 1,
    projection,
    generated_at: input.now.toISOString(),
    interval: {
      window: input.window ?? 'since',
      since: new Date(since).toISOString(),
      until: input.now.toISOString(),
      timezone: 'America/Chicago',
      since_ct: formatDigestTime(since),
      until_ct: formatDigestTime(until),
      elapsed_ms: until - since,
      elapsed: formatElapsed(until - since),
      retention_gap: since < cutoff,
    },
    recorded_changes: recorded,
    counts,
    routine,
    items: output,
    truncated: deduped.length > output.length,
    coverage: {
      has_records: events.length > 0,
      team_status_available: events.some((e) => e.source === 'team_status'),
      note: 'Recorded changes are derived from stored profiles and team status, not every agent action. Identical profile heartbeats may be discarded at intake, and routine runs are not fully collected.',
    },
  };
}
