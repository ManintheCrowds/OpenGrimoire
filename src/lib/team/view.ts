import type { TeamHandoffEdge } from '@/lib/storage/repositories/team-handoffs';
import type { TeamHandoffKind } from './handoff-schema';
import { TEAM_SCHEMA_VERSION, type TeamAgentState, type TeamStatusRecord } from './schema';
import type { TeamStatusSource } from './source';

/**
 * Why a value is null. Missing data is never guessed: the field stays null and this map says why.
 * - not_reported: the agent's latest record left the field out (or sent null).
 * - no_status_records: nothing has been posted yet.
 * - no_handoff_records: the graph has no edges because no handoff has been posted yet.
 * - no_status_record: a graph node that only appears as a handoff endpoint; it has no status
 *   record, so its label falls back to its agent_id and its state is null.
 */
export type TeamSourceMissingReason =
  | 'not_reported'
  | 'no_status_records'
  | 'no_handoff_records'
  | 'no_status_record';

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
  nodes: {
    id: string;
    label: string;
    type: 'agent';
    state: TeamAgentState | null;
    /** Present only for a node with no status record (`no_status_record`). */
    source_missing?: { status: 'no_status_record' };
  }[];
  edges: { source: string; target: string; type: TeamHandoffKind; count: number; last_at: string }[];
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

/**
 * Nodes are keyed by agent_id and labelled by name. Every agent with a status record is a node.
 * An agent that appears only as a handoff endpoint (from or to) is added as a node with
 * `label = agent_id`, `state: null` and `source_missing.status = 'no_status_record'`, so every
 * edge endpoint is a node. Nodes with a status record keep the status-list order; endpoint-only
 * nodes follow, sorted by agent_id.
 *
 * Edges come from handoff records, aggregated per (from, to, kind) with `count` and `last_at`
 * (latest handoff time). With no handoffs, edges is [] and source_missing.edges is
 * 'no_handoff_records'.
 */
export function buildTeamGraph(
  latest: TeamStatusRecord[],
  handoffEdges: TeamHandoffEdge[] = [],
  now: Date = new Date(),
): TeamGraphResponse {
  const nodes: TeamGraphResponse['nodes'] = latest.map((r) => ({
    id: r.agent_id,
    label: r.name,
    type: 'agent',
    state: r.state,
  }));
  const known = new Set(nodes.map((n) => n.id));
  const endpointOnly = new Set<string>();
  for (const edge of handoffEdges) {
    for (const id of [edge.source, edge.target]) {
      if (!known.has(id)) endpointOnly.add(id);
    }
  }
  nodes.push(...Array.from(endpointOnly).sort().map((id) => ({
    id,
    label: id,
    type: 'agent' as const,
    state: null,
    source_missing: { status: 'no_status_record' as const },
  })));

  const missing: Record<string, TeamSourceMissingReason> = {};
  if (!handoffEdges.length) missing.edges = 'no_handoff_records';
  if (!nodes.length) missing.nodes = 'no_status_records';
  return {
    schema_version: TEAM_SCHEMA_VERSION,
    generated_at: now.toISOString(),
    nodes,
    edges: handoffEdges.map((e) => ({
      source: e.source,
      target: e.target,
      type: e.type,
      count: e.count,
      last_at: e.last_at,
    })),
    source_missing: Object.keys(missing).length ? missing : null,
  };
}
