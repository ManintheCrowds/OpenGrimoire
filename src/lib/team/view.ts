import { TEAM_SCHEMA_VERSION, type TeamAgentState, type TeamStatusRecord } from './schema';
import type { TeamStatusSource } from './source';

/**
 * Why a value is null. Missing data is never guessed: the field stays null and this map says why.
 * - not_reported: the agent's latest record left the field out (or sent null).
 * - no_status_records: nothing has been posted yet.
 * - handoffs_not_collected: graph edges arrive with piece 3 (handoffs); none are built in v1.
 */
export type TeamSourceMissingReason = 'not_reported' | 'no_status_records' | 'handoffs_not_collected';

export type TeamAgentRow = {
  agent_id: string;
  name: string;
  topic: string | null;
  task: string | null;
  state: TeamAgentState | null;
  blocker: string | null;
  waiting_on_andre: { flag: boolean; ask: string | null } | null;
  last_activity_at: string | null;
  updated_at: string;
  source: TeamStatusSource;
  source_missing: Record<string, TeamSourceMissingReason> | null;
};

export type TeamStateResponse = {
  schema_version: typeof TEAM_SCHEMA_VERSION;
  generated_at: string;
  agents: TeamAgentRow[];
  source_missing: Record<string, TeamSourceMissingReason> | null;
};

export type TeamGraphResponse = {
  schema_version: typeof TEAM_SCHEMA_VERSION;
  generated_at: string;
  nodes: { id: string; label: string; type: 'agent'; state: TeamAgentState | null }[];
  edges: { source: string; target: string; type: string }[];
  source_missing: Record<string, TeamSourceMissingReason> | null;
};

/** Fields that may be null; each null one gets a source_missing entry. */
const NULLABLE_FIELDS = ['topic', 'task', 'state', 'blocker', 'waiting_on_andre', 'last_activity_at'] as const;

/**
 * `blocker` is null when there is no blocker, which is normal for a working agent, so it is
 * only marked missing when the agent says it is blocked and gave no reason.
 */
function missingFor(record: TeamStatusRecord): Record<string, TeamSourceMissingReason> | null {
  const missing: Record<string, TeamSourceMissingReason> = {};
  for (const field of NULLABLE_FIELDS) {
    if (record[field] !== null) continue;
    if (field === 'blocker' && record.state !== 'blocked') continue;
    missing[field] = 'not_reported';
  }
  if (record.waiting_on_andre?.flag && record.waiting_on_andre.ask === null) {
    missing['waiting_on_andre.ask'] = 'not_reported';
  }
  return Object.keys(missing).length ? missing : null;
}

export function toAgentRow(record: TeamStatusRecord): TeamAgentRow {
  return {
    agent_id: record.agent_id,
    name: record.name,
    topic: record.topic,
    task: record.task,
    state: record.state,
    blocker: record.blocker,
    waiting_on_andre: record.waiting_on_andre,
    last_activity_at: record.last_activity_at,
    updated_at: record.updated_at,
    source: record.source,
    source_missing: missingFor(record),
  };
}

export function buildTeamState(latest: TeamStatusRecord[], now: Date = new Date()): TeamStateResponse {
  return {
    schema_version: TEAM_SCHEMA_VERSION,
    generated_at: now.toISOString(),
    agents: latest.map(toAgentRow),
    source_missing: latest.length ? null : { agents: 'no_status_records' },
  };
}

/** Nodes are keyed by agent_id and labelled by name. Edges stay empty until handoffs (piece 3). */
export function buildTeamGraph(latest: TeamStatusRecord[], now: Date = new Date()): TeamGraphResponse {
  const missing: Record<string, TeamSourceMissingReason> = { edges: 'handoffs_not_collected' };
  if (!latest.length) missing.nodes = 'no_status_records';
  return {
    schema_version: TEAM_SCHEMA_VERSION,
    generated_at: now.toISOString(),
    nodes: latest.map((r) => ({ id: r.agent_id, label: r.name, type: 'agent', state: r.state })),
    edges: [],
    source_missing: missing,
  };
}
