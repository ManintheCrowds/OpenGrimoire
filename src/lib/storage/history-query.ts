
import type Database from 'better-sqlite3';
import {
  clampHistorySince,
  daysBefore,
  historyLimit,
  publicHistoryFilter,
  type HistoryPage,
  type HistoryReadOptions,
} from './history-bounds';

type Kind = 'profile' | 'team';

function tableInfo(kind: Kind) {
  return kind === 'profile'
    ? { table: 'bot_profile_records', id: 'bot_id' }
    : { table: 'team_status_records', id: 'agent_id' };
}

/** Newest matching rows, returned in insertion order. */
export function readHistoryRows<T>(
  sqlite: Database.Database,
  kind: Kind,
  options: HistoryReadOptions,
  lowerBound: string,
): HistoryPage<T> {
  const { table, id } = tableInfo(kind);
  const limit = historyLimit(options.limit);
  const requested = Date.parse(options.since);
  const lower = Date.parse(lowerBound);
  const clamped = requested < lower;
  const since = clampHistorySince(options.since, lowerBound);
  const inclusive = options.inclusive || clamped;
  const where = [
    't.received_at ' + (inclusive ? '>=' : '>') + ' ?',
    't.received_at <= ?',
  ];
  const params: (string | number)[] = [since, options.until];
  if (options.botId !== undefined) {
    where.push('t.' + id + ' = ?');
    params.push(options.botId);
  }
  if (options.publicOnly) {
    const filter = publicHistoryFilter(kind, 't', options.now);
    where.push(filter.sql);
    params.push(...filter.params);
  }
  const rows = sqlite.prepare(
    'SELECT t.* FROM ' + table + ' t WHERE ' + where.join(' AND ') +
    ' ORDER BY t.received_at DESC, t.seq DESC LIMIT ?',
  ).all(...params, limit + 1) as (T & { seq: number })[];
  return {
    records: rows.slice(0, limit).sort((a, b) => a.seq - b.seq),
    truncated: rows.length > limit,
  };
}

/**
 * Latest earlier record per bot, using indexed lookups. Enumerating distinct identifiers walks
 * the identifier index rather than grouping every historical row.
 */
export function readBaselineRows<T>(
  sqlite: Database.Database,
  kind: Kind,
  options: HistoryReadOptions,
  lowerBound: string,
): HistoryPage<T> {
  const { table, id } = tableInfo(kind);
  const limit = historyLimit(options.limit);
  const params: (string | number)[] = [];
  let ids: string;
  if (options.botId !== undefined) {
    ids = 'SELECT ? AS id';
    params.push(options.botId);
  } else {
    ids =
      'WITH RECURSIVE ids(id) AS (' +
      ' SELECT (SELECT ' + id + ' FROM ' + table + ' ORDER BY ' + id + ' LIMIT 1)' +
      ' UNION ALL' +
      ' SELECT (SELECT b.' + id + ' FROM ' + table + ' b WHERE b.' + id + ' > ids.id ORDER BY b.' + id + ' LIMIT 1)' +
      ' FROM ids WHERE ids.id IS NOT NULL' +
      (options.publicOnly ? '' : ' LIMIT ?') +
      ') SELECT id FROM ids WHERE id IS NOT NULL';
    if (options.publicOnly) {
      // Apply public eligibility before capping identifiers so private bots do not affect
      // the public truncation flag.
      const cutoff = daysBefore(options.now, 90);
      ids +=
        " AND EXISTS (SELECT 1 FROM bot_profile_records cur WHERE cur.seq = (" +
        "SELECT c.seq FROM bot_profile_records c WHERE c.bot_id = ids.id" +
        " AND c.received_at >= ? AND c.received_at <= ? ORDER BY c.seq DESC LIMIT 1)" +
        " AND cur.visibility = 'public' AND cur.lane <> 'personal')" +
        " AND NOT EXISTS (SELECT 1 FROM bot_personal_classifications pc WHERE pc.bot_id = ids.id)" +
        " LIMIT ?";
      params.push(cutoff, options.now.toISOString(), limit + 1);
    } else {
      params.push(limit + 1);
    }
  }

  const conditions = ['t.received_at >= ?', 't.received_at <= ?'];
  const inner: (string | number)[] = [lowerBound, options.since];
  if (options.publicOnly) {
    const filter = publicHistoryFilter(kind, 't', options.now);
    conditions.push(filter.sql);
    inner.push(...filter.params);
  }
  const query =
    'SELECT * FROM (' +
    ' SELECT t.* FROM (' + ids + ') i JOIN ' + table + ' t ON t.seq = (' +
    ' SELECT t.seq FROM ' + table + ' t WHERE t.' + id + ' = i.id AND ' +
    conditions.join(' AND ') +
    ' ORDER BY t.received_at DESC, t.seq DESC LIMIT 1)' +
    ') LIMIT ?';
  const rows = sqlite.prepare(query).all(...params, ...inner, limit + 1) as (T & { seq: number })[];
  let enumerationTruncated = false;
  if (options.botId === undefined) {
    const count = sqlite.prepare('SELECT COUNT(*) AS n FROM (' + ids + ')').get(...params) as { n: number };
    enumerationTruncated = count.n > limit;
  }
  return {
    records: rows.slice(0, limit).sort((a, b) => a.seq - b.seq),
    truncated: rows.length > limit || enumerationTruncated,
  };
}

export function mergeHistoryPages<T extends { seq: number }>(
  ...pages: HistoryPage<T>[]
): HistoryPage<T> {
  const map = new Map<number, T>();
  for (const page of pages) for (const row of page.records) map.set(row.seq, row);
  return {
    records: Array.from(map.values()).sort((a, b) => a.seq - b.seq),
    truncated: pages.some((p) => p.truncated),
  };
}
