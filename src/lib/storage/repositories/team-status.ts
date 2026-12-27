import { randomUUID } from 'crypto';
import { getSqlite } from '@/db/client';
import {
  TEAM_SCHEMA_VERSION,
  type TeamAgentState,
  type TeamStatusInput,
  type TeamStatusRecord,
} from '@/lib/team/schema';
import type { TeamStatusSource } from '@/lib/team/source';

/**
 * Append-only store for team status records (table team_status_records).
 *
 * This module deliberately exports no update or delete function, and the table carries
 * BEFORE UPDATE / BEFORE DELETE triggers that abort, so history can't be rewritten even by a
 * future caller that reaches for raw SQL.
 */

type Row = {
  seq: number;
  id: string;
  schema_version: number;
  agent_id: string;
  name: string;
  topic: string | null;
  task: string | null;
  state: string | null;
  blocker: string | null;
  waiting_flag: number | null;
  waiting_ask: string | null;
  last_activity_at: string | null;
  source: string;
  received_at: string;
};

function rowToRecord(row: Row): TeamStatusRecord {
  return {
    id: row.id,
    seq: row.seq,
    schema_version: TEAM_SCHEMA_VERSION,
    agent_id: row.agent_id,
    name: row.name,
    topic: row.topic,
    task: row.task,
    state: row.state as TeamAgentState | null,
    blocker: row.blocker,
    waiting_on_andre:
      row.waiting_flag === null ? null : { flag: row.waiting_flag === 1, ask: row.waiting_ask },
    last_activity_at: row.last_activity_at,
    source: row.source as TeamStatusSource,
    updated_at: row.received_at,
  };
}

/** Append one record. `source` comes from the route map, `updated_at` from the server clock. */
export function appendTeamStatusRecord(
  input: TeamStatusInput,
  source: TeamStatusSource,
  now: Date = new Date(),
): TeamStatusRecord {
  const sqlite = getSqlite();
  const id = randomUUID();
  const receivedAt = now.toISOString();
  const info = sqlite
    .prepare(
      `INSERT INTO team_status_records
        (id, schema_version, agent_id, name, topic, task, state, blocker,
         waiting_flag, waiting_ask, last_activity_at, source, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      TEAM_SCHEMA_VERSION,
      input.agent_id,
      input.name,
      input.topic,
      input.task,
      input.state,
      input.blocker,
      input.waiting_on_andre === null ? null : input.waiting_on_andre.flag ? 1 : 0,
      input.waiting_on_andre?.ask ?? null,
      input.last_activity_at,
      source,
      receivedAt,
    );
  const row = sqlite
    .prepare(`SELECT * FROM team_status_records WHERE seq = ?`)
    .get(Number(info.lastInsertRowid)) as Row;
  return rowToRecord(row);
}

/** Latest record per agent (the "current row"), ordered by name then agent_id. */
export function listLatestTeamStatus(): TeamStatusRecord[] {
  const rows = getSqlite()
    .prepare(
      `SELECT t.* FROM team_status_records t
       JOIN (SELECT agent_id, MAX(seq) AS max_seq FROM team_status_records GROUP BY agent_id) latest
         ON latest.agent_id = t.agent_id AND latest.max_seq = t.seq
       ORDER BY t.name COLLATE NOCASE, t.agent_id`,
    )
    .all() as Row[];
  return rows.map(rowToRecord);
}

export type TeamHistoryPage = { records: TeamStatusRecord[]; next_cursor: string | null };

/**
 * History, newest first. `before` is the opaque cursor from a previous page (a seq number);
 * `agentId` optionally narrows to one agent.
 */
export function listTeamStatusHistory(options: {
  limit: number;
  before: number | null;
  agentId: string | null;
}): TeamHistoryPage {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (options.before !== null) {
    where.push('seq < ?');
    params.push(options.before);
  }
  if (options.agentId !== null) {
    where.push('agent_id = ?');
    params.push(options.agentId);
  }
  const sql = `SELECT * FROM team_status_records ${
    where.length ? `WHERE ${where.join(' AND ')}` : ''
  } ORDER BY seq DESC LIMIT ?`;
  const rows = getSqlite()
    .prepare(sql)
    .all(...params, options.limit + 1) as Row[];
  const hasMore = rows.length > options.limit;
  const page = rows.slice(0, options.limit).map(rowToRecord);
  return {
    records: page,
    next_cursor: hasMore && page.length ? String(page[page.length - 1].seq) : null,
  };
}

/**
 * Team status records in (since, until], plus the latest earlier record per agent as a baseline.
 * Returns an empty list on databases that predate the team status table.
 */
export function listTeamStatusForDigest(since: string, until: string): TeamStatusRecord[] {
  const sqlite = getSqlite();
  const exists = sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'team_status_records'")
    .get();
  if (!exists) return [];
  const rows = sqlite
    .prepare(
      `SELECT * FROM team_status_records
       WHERE received_at <= ?
         AND (received_at > ?
           OR seq IN (
             SELECT MAX(seq) FROM team_status_records
             WHERE received_at <= ?
             GROUP BY agent_id
           ))
       ORDER BY seq ASC`,
    )
    .all(until, since, since) as Row[];
  return rows.map(rowToRecord);
}
