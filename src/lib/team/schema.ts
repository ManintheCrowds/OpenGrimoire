import type { TeamErrorClass } from './errors';
import type { TeamStatusSource } from './source';
import { scanTeamAgentId, scanTeamText } from './text-guard';

/** Version of the team status wire format. Bump only with a migration note in docs/TEAM_COLLECTOR.md. */
export const TEAM_SCHEMA_VERSION = 1 as const;

export const TEAM_AGENT_STATES = ['working', 'waiting', 'blocked', 'idle'] as const;
export type TeamAgentState = (typeof TEAM_AGENT_STATES)[number];

/** Largest accepted POST body. A full record with every field at its cap is well under 2 KiB. */
export const TEAM_STATUS_MAX_BODY_BYTES = 4096;

/** Lowercase slug or UUID: letters, digits and hyphens, 1-64 chars, starting with a letter or digit. */
const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * True for a team `agent_id`: the lowercase slug/UUID format above, including a canonical
 * lowercase 8-4-4-4-12 hex UUID, and clear of the agent-id scanners (hyphenated IPs, secrets).
 */
export function isTeamAgentId(value: string): boolean {
  return AGENT_ID.test(value) && scanTeamAgentId(value) === null;
}

/** ISO 8601 date-time with an explicit offset (`Z` or `+hh:mm` / `-hh:mm`). Naive times are refused. */
const ISO_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** What a client may send to POST /api/team/v1/status. */
export type TeamStatusInput = {
  agent_id: string;
  name: string;
  topic: string | null;
  task: string | null;
  state: TeamAgentState | null;
  blocker: string | null;
  waiting_on_andre: { flag: boolean; ask: string | null } | null;
  last_activity_at: string | null;
};

/** One stored, append-only record. `source` and `updated_at` are set by the server. */
export type TeamStatusRecord = TeamStatusInput & {
  id: string;
  seq: number;
  schema_version: typeof TEAM_SCHEMA_VERSION;
  source: TeamStatusSource;
  updated_at: string;
};

const ALLOWED_KEYS = new Set([
  'schema_version',
  'agent_id',
  'name',
  'topic',
  'task',
  'state',
  'blocker',
  'waiting_on_andre',
  'last_activity_at',
]);

/**
 * Fields that are deliberately not part of schema_version 1. `source` is server-set; approvals
 * (`resolved_by_andre_at`) are a later piece and must not be writable through this route.
 */
const SERVER_ONLY_KEYS: Record<string, TeamErrorClass> = {
  source: 'source_not_allowed',
  resolved_by_andre_at: 'field_not_allowed',
};

export type TeamValidationResult =
  | { ok: true; value: TeamStatusInput }
  | { ok: false; errorClass: TeamErrorClass; field?: string };

function fail(errorClass: TeamErrorClass, field?: string): TeamValidationResult {
  return { ok: false, errorClass, field };
}

/**
 * Find a forbidden key anywhere in the body, including nested objects. Only the fixed key name is
 * returned (never the path), because parent keys are caller-chosen text.
 */
function findServerOnlyKey(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== 'object' || depth > 8) return null;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (Object.prototype.hasOwnProperty.call(SERVER_ONLY_KEYS, key)) return key;
    const nested = findServerOnlyKey(child, depth + 1);
    if (nested) return nested;
  }
  return null;
}

type TextResult = { ok: true; value: string | null } | { ok: false; errorClass: TeamErrorClass };

function readText(raw: unknown, { required }: { required: boolean }): TextResult {
  if (raw === undefined || raw === null) {
    return required ? { ok: false, errorClass: 'missing_field' } : { ok: true, value: null };
  }
  if (typeof raw !== 'string') return { ok: false, errorClass: 'invalid_type' };
  const trimmed = raw.trim();
  if (!trimmed) {
    return required ? { ok: false, errorClass: 'missing_field' } : { ok: true, value: null };
  }
  const problem = scanTeamText(trimmed);
  if (problem) return { ok: false, errorClass: problem };
  return { ok: true, value: trimmed };
}

/** Normalise an accepted timestamp to UTC ISO 8601 (`...Z`). */
function readTimestamp(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string' || !ISO_WITH_OFFSET.test(raw)) return { ok: false };
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return { ok: false };
  return { ok: true, value: new Date(ms).toISOString() };
}

/**
 * Validate one status record body. Order of checks: shape, server-only keys, unknown keys, then
 * each field. Errors carry a fixed class and the field name only, never the value.
 */
export function validateTeamStatusInput(body: unknown): TeamValidationResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('invalid_body');
  const record = body as Record<string, unknown>;

  const forbidden = findServerOnlyKey(record);
  if (forbidden) return fail(SERVER_ONLY_KEYS[forbidden], forbidden);

  for (const key of Object.keys(record)) {
    if (!ALLOWED_KEYS.has(key)) return fail('unknown_field');
  }

  if (record.schema_version !== undefined && record.schema_version !== TEAM_SCHEMA_VERSION) {
    return fail('invalid_body', 'schema_version');
  }

  if (typeof record.agent_id !== 'string') {
    return fail(record.agent_id === undefined ? 'missing_field' : 'invalid_type', 'agent_id');
  }
  if (!AGENT_ID.test(record.agent_id)) return fail('invalid_agent_id', 'agent_id');
  const agentIdProblem = scanTeamAgentId(record.agent_id);
  if (agentIdProblem) return fail(agentIdProblem, 'agent_id');

  const textFields = {} as Record<'name' | 'topic' | 'task' | 'blocker', string | null>;
  for (const field of ['name', 'topic', 'task', 'blocker'] as const) {
    const result = readText(record[field], { required: field === 'name' });
    if (!result.ok) return fail(result.errorClass, field);
    textFields[field] = result.value;
  }

  let state: TeamAgentState | null = null;
  if (record.state !== undefined && record.state !== null) {
    if (typeof record.state !== 'string' || !(TEAM_AGENT_STATES as readonly string[]).includes(record.state)) {
      return fail('invalid_state', 'state');
    }
    state = record.state as TeamAgentState;
  }

  let waiting: TeamStatusInput['waiting_on_andre'] = null;
  const rawWaiting = record.waiting_on_andre;
  if (rawWaiting !== undefined && rawWaiting !== null) {
    if (typeof rawWaiting !== 'object' || Array.isArray(rawWaiting)) {
      return fail('invalid_type', 'waiting_on_andre');
    }
    const w = rawWaiting as Record<string, unknown>;
    for (const key of Object.keys(w)) {
      if (key !== 'flag' && key !== 'ask') return fail('unknown_field', 'waiting_on_andre');
    }
    if (typeof w.flag !== 'boolean') {
      return fail(w.flag === undefined ? 'missing_field' : 'invalid_type', 'waiting_on_andre.flag');
    }
    const ask = readText(w.ask, { required: false });
    if (!ask.ok) return fail(ask.errorClass, 'waiting_on_andre.ask');
    waiting = { flag: w.flag, ask: ask.value };
  }

  const lastActivity = readTimestamp(record.last_activity_at);
  if (!lastActivity.ok) return fail('invalid_timestamp', 'last_activity_at');

  return {
    ok: true,
    value: {
      agent_id: record.agent_id,
      name: textFields.name as string,
      topic: textFields.topic,
      task: textFields.task,
      state,
      blocker: textFields.blocker,
      waiting_on_andre: waiting,
      last_activity_at: lastActivity.value,
    },
  };
}
