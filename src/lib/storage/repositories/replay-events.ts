import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { getSqlite } from '@/db/client';
import { HISTORY_SCAN_LIMIT } from '@/lib/storage/history-bounds';

export type SupplementalReplayRow = {
  table: 'survey_responses' | 'clarification_requests' | 'alignment_context_items' | 'autoresearch_events';
  id: string;
  bot_id: string | null;
  time: string;
  actor_kind: 'human' | 'agent';
  summary: string;
  cause: string | null;
};

export type SupplementalReplaySource = {
  source: SupplementalReplayRow['table'];
  status: 'available' | 'unavailable' | 'excluded';
  truncated: boolean;
  records: SupplementalReplayRow[];
};

type Options = { since: string; until: string; botId?: string };

function exists(table: string): boolean {
  return getSqlite()
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) !== undefined;
}

function linked(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  if (value.startsWith('bot:')) return value.slice(4);
  if (value.startsWith('agent:')) return value.slice(6);
  return value;
}

type Raw = {
  id: string;
  time: string;
  link: unknown;
  source?: string | null;
  status?: string | null;
};

/** Metadata-only reads. Attendee identities, answers and free-text decision content are not copied. */
export function readReplayDecisions(options: Options): SupplementalReplaySource[] {
  const sqlite = getSqlite();
  const clarificationLink =
    "COALESCE(CASE WHEN json_valid(c.agent_metadata) THEN " +
    "COALESCE(json_extract(c.agent_metadata, '$.agent_id'), json_extract(c.agent_metadata, '$.bot_id')) END, c.linked_node_id)";
  const definitions = [
    {
      table: 'survey_responses' as const,
      from: 'survey_responses c',
      time: 'c.created_at',
      link: 'NULL',
      extra: '',
      where: '',
    },
    {
      table: 'clarification_requests' as const,
      from: 'clarification_requests c',
      time: 'c.resolved_at',
      link: clarificationLink,
      extra: '',
      where: " AND c.status = 'answered' AND c.resolved_at IS NOT NULL",
    },
    {
      table: 'alignment_context_items' as const,
      from: 'alignment_context_items c',
      time: 'c.updated_at',
      link: 'c.linked_node_id',
      extra: ', c.source AS source, c.status AS status',
      where: " AND c.status IN ('active', 'archived')",
    },
  ];

  return definitions.map((d): SupplementalReplaySource => {
    if (!exists(d.table)) return { source: d.table, status: 'unavailable', truncated: false, records: [] };
    const params: (string | number)[] = [options.since, options.until];
    let filter = '';
    if (options.botId !== undefined) {
      filter = ' AND (' + d.link + ') IN (?, ?, ?)';
      params.push(options.botId, 'bot:' + options.botId, 'agent:' + options.botId);
    }
    const rows = sqlite.prepare(
      'SELECT c.id AS id, ' + d.time + ' AS time, ' + d.link + ' AS link' + d.extra +
      ' FROM ' + d.from +
      ' WHERE ' + d.time + ' >= ? AND ' + d.time + ' <= ?' + d.where + filter +
      ' ORDER BY ' + d.time + ' DESC, c.id DESC LIMIT ?',
    ).all(...params, HISTORY_SCAN_LIMIT + 1) as Raw[];

    const records = rows.slice(0, HISTORY_SCAN_LIMIT).map((r): SupplementalReplayRow => {
      const base = { table: d.table, id: String(r.id), bot_id: linked(r.link), time: r.time };
      if (d.table === 'survey_responses') {
        return {
          ...base, actor_kind: 'human',
          summary: 'Sync Session submitted',
          cause: 'A participant submitted a Sync Session. Session answers are not included in replay.',
        };
      }
      if (d.table === 'clarification_requests') {
        return {
          ...base, actor_kind: 'human',
          summary: 'Operator decision: clarification resolved',
          cause: 'Clarification changed from pending to answered. The resolution is advisory.',
        };
      }
      const human = r.source === 'ui';
      return {
        ...base,
        actor_kind: human ? 'human' : 'agent',
        summary: human ? 'Operator decision: alignment context recorded' : 'Alignment context recorded',
        cause: 'Intent ledger alignment item is ' + (r.status === 'archived' ? 'archived' : 'active') +
          '. This entry reflects the latest stored version of that item.',
      };
    });
    return {
      source: d.table,
      status: 'available',
      truncated: rows.length > HISTORY_SCAN_LIMIT,
      records,
    };
  });
}

const AUTORESEARCH_EVENTS = new Set([
  'experiment_started', 'iteration_scored', 'keep', 'revert', 'tier_a_complete',
  'tier_b_complete', 'merge_eligible', 'merge_applied', 'merge_blocked',
  'policy_violation', 'critic_scored', 'preflight_pass', 'preflight_fail',
]);
export const REPLAY_AUTORESEARCH_MAX_BYTES = 256 * 1024;

/** Read a bounded tail of the existing autoresearch log. Missing logs produce no synthetic events. */
export function readReplayAutoresearch(options: Options): SupplementalReplaySource {
  const source = 'autoresearch_events' as const;
  const unavailable: SupplementalReplaySource = { source, status: 'unavailable', truncated: false, records: [] };
  if (process.env.OG_AUTORESEARCH_PANEL === '0') return unavailable;
  const file = process.env.OPENGRIMOIRE_AUTORESEARCH_EVENTS_LOG ??
    path.join(process.cwd(), '..', 'MiscRepos', '.cursor', 'state', 'autoresearch_events.jsonl');
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return unavailable;
    const start = Math.max(0, stat.size - REPLAY_AUTORESEARCH_MAX_BYTES);
    const buffer = Buffer.alloc(stat.size - start);
    let read = 0;
    while (read < buffer.length) {
      const n = fs.readSync(fd, buffer, read, buffer.length - read, start + read);
      if (n === 0) break;
      read += n;
    }
    const data = buffer.subarray(0, read);
    let offset = 0;
    if (start > 0) {
      const newline = data.indexOf(10);
      offset = newline < 0 ? data.length : newline + 1;
    }
    const records: SupplementalReplayRow[] = [];
    while (offset < data.length) {
      const newline = data.indexOf(10, offset);
      const end = newline < 0 ? data.length : newline;
      const line = data.subarray(offset, end);
      const position = start + offset;
      offset = end + 1;
      if (!line.length) continue;
      try {
        const value = JSON.parse(line.toString('utf8')) as Record<string, unknown>;
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        if (typeof value.event !== 'string' || !AUTORESEARCH_EVENTS.has(value.event)) continue;
        if (typeof value.ts !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/.test(value.ts)) continue;
        const at = Date.parse(value.ts);
        if (!Number.isFinite(at) || at < Date.parse(options.since) || at > Date.parse(options.until)) continue;
        const bot = linked(value.bot_id ?? value.agent_id);
        if (options.botId !== undefined && bot !== options.botId) continue;
        const hash = createHash('sha256').update(line).digest('hex').slice(0, 16);
        records.push({
          table: source,
          id: 'log-' + position + '-' + hash,
          bot_id: bot,
          time: new Date(at).toISOString(),
          actor_kind: 'agent',
          summary: 'Autoresearch: ' + value.event.replace(/_/g, ' '),
          cause: typeof value.pass === 'boolean'
            ? 'Recorded experiment event reported ' + (value.pass ? 'a passing result.' : 'a failing result.')
            : 'Recorded in the autoresearch event log. The log timestamp is shown; replay does not run the experiment.',
        });
      } catch {
        /* Ignore malformed log lines. */
      }
    }
    records.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
    return {
      source,
      status: 'available',
      truncated: start > 0 || records.length > HISTORY_SCAN_LIMIT,
      records: records.slice(0, HISTORY_SCAN_LIMIT),
    };
  } catch {
    return unavailable;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
