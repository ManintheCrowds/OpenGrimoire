import { randomUUID } from 'crypto';
import { getSqlite } from '@/db/client';
import { TEAM_SCHEMA_VERSION } from '@/lib/team/schema';
import type { TeamHandoffInput, TeamHandoffKind, TeamHandoffRecord } from '@/lib/team/handoff-schema';
import type { TeamStatusSource } from '@/lib/team/source';

/**
 * Append-only store for team handoff records (table team_handoff_records, piece 3).
 *
 * Like the status repository, this module exports no update or delete function, and the table
 * carries BEFORE UPDATE / BEFORE DELETE / BEFORE INSERT (REPLACE) triggers that abort.
 */

type Row = {
  seq: number;
  id: string;
  schema_version: number;
  from_agent_id: string;
  to_agent_id: string;
  kind: string;
  label: string | null;
  occurred_at: string;
  source: string;
  received_at: string;
};

function rowToRecord(row: Row): TeamHandoffRecord {
  return {
    id: row.id,
    seq: row.seq,
    schema_version: TEAM_SCHEMA_VERSION,
    from_agent_id: row.from_agent_id,
    to_agent_id: row.to_agent_id,
    kind: row.kind as TeamHandoffKind,
    label: row.label,
    at: row.occurred_at,
    source: row.source as TeamStatusSource,
    received_at: row.received_at,
  };
}

/** Append one handoff. `source` comes from the route map, `received_at` from the server clock. */
export function appendTeamHandoffRecord(
  input: TeamHandoffInput,
  source: TeamStatusSource,
  now: Date = new Date(),
): TeamHandoffRecord {
  const sqlite = getSqlite();
  const id = randomUUID();
  const info = sqlite
    .prepare(
      `INSERT INTO team_handoff_records
        (id, schema_version, from_agent_id, to_agent_id, kind, label, occurred_at, source, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      TEAM_SCHEMA_VERSION,
      input.from_agent_id,
      input.to_agent_id,
      input.kind,
      input.label,
      input.at,
      source,
      now.toISOString(),
    );
  const row = sqlite
    .prepare(`SELECT * FROM team_handoff_records WHERE seq = ?`)
    .get(Number(info.lastInsertRowid)) as Row;
  return rowToRecord(row);
}

/** One graph edge: all handoffs with the same (from, to, kind). */
export type TeamHandoffEdge = {
  source: string;
  target: string;
  type: TeamHandoffKind;
  count: number;
  last_at: string;
};

/**
 * Handoffs aggregated per (from_agent_id, to_agent_id, kind): how many, and the latest handoff
 * time (`at`, not receive time). Ordered by source, target, then kind. Labels are not included.
 */
export function listTeamHandoffEdges(): TeamHandoffEdge[] {
  const rows = getSqlite()
    .prepare(
      `SELECT from_agent_id, to_agent_id, kind, COUNT(*) AS n, MAX(occurred_at) AS last_at
       FROM team_handoff_records
       GROUP BY from_agent_id, to_agent_id, kind
       ORDER BY from_agent_id, to_agent_id, kind`,
    )
    .all() as { from_agent_id: string; to_agent_id: string; kind: string; n: number; last_at: string }[];
  return rows.map((r) => ({
    source: r.from_agent_id,
    target: r.to_agent_id,
    type: r.kind as TeamHandoffKind,
    count: r.n,
    last_at: r.last_at,
  }));
}
