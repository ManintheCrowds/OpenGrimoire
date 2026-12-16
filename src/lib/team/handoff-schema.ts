import type { TeamErrorClass } from './errors';
import { TEAM_SCHEMA_VERSION } from './schema';
import type { TeamStatusSource } from './source';
import { scanTeamAgentId, scanTeamText } from './text-guard';

/**
 * Handoff records (piece 3). A handoff is metadata about one agent passing work to another:
 * who, to whom, what kind, when, and an optional short label. Message text is never accepted;
 * there is no field for it, and unknown fields are rejected.
 */

export const TEAM_HANDOFF_KINDS = ['brief', 'review', 'build', 'security', 'report', 'other'] as const;
export type TeamHandoffKind = (typeof TEAM_HANDOFF_KINDS)[number];

/** Largest accepted POST body. A handoff with every field at its cap is well under 1 KiB. */
export const TEAM_HANDOFF_MAX_BODY_BYTES = 4096;

/** Same agent_id rule as status records. */
const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** ISO 8601 date-time with an explicit offset (`Z` or `+hh:mm` / `-hh:mm`). Naive times are refused. */
const ISO_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** What a client may send to POST /api/team/v1/handoffs. */
export type TeamHandoffInput = {
  from_agent_id: string;
  to_agent_id: string;
  kind: TeamHandoffKind;
  /** When the handoff happened, UTC ISO 8601. */
  at: string;
  label: string | null;
};

/** One stored, append-only handoff. `source` and `received_at` are set by the server. */
export type TeamHandoffRecord = TeamHandoffInput & {
  id: string;
  seq: number;
  schema_version: typeof TEAM_SCHEMA_VERSION;
  source: TeamStatusSource;
  received_at: string;
};

const ALLOWED_KEYS = new Set(['schema_version', 'from_agent_id', 'to_agent_id', 'kind', 'at', 'label']);

/** Same server-only fields as status records: `source` is server-set, approvals are a later piece. */
const SERVER_ONLY_KEYS: Record<string, TeamErrorClass> = {
  source: 'source_not_allowed',
  resolved_by_andre_at: 'field_not_allowed',
};

export type TeamHandoffValidationResult =
  | { ok: true; value: TeamHandoffInput }
  | { ok: false; errorClass: TeamErrorClass; field?: string };

function fail(errorClass: TeamErrorClass, field?: string): TeamHandoffValidationResult {
  return { ok: false, errorClass, field };
}

/** Find a forbidden key anywhere in the body. Only the fixed key name is returned, never the path. */
function findServerOnlyKey(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== 'object' || depth > 8) return null;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (Object.prototype.hasOwnProperty.call(SERVER_ONLY_KEYS, key)) return key;
    const nested = findServerOnlyKey(child, depth + 1);
    if (nested) return nested;
  }
  return null;
}

function readAgentId(
  raw: unknown,
  field: 'from_agent_id' | 'to_agent_id',
): { ok: true; value: string } | { ok: false; result: TeamHandoffValidationResult } {
  if (typeof raw !== 'string') {
    return { ok: false, result: fail(raw === undefined ? 'missing_field' : 'invalid_type', field) };
  }
  if (!AGENT_ID.test(raw)) return { ok: false, result: fail('invalid_agent_id', field) };
  const problem = scanTeamAgentId(raw);
  if (problem) return { ok: false, result: fail(problem, field) };
  return { ok: true, value: raw };
}

/** Optional short label: same free-text guard as status records (80 chars, one line, scanners). */
function readLabel(raw: unknown): { ok: true; value: string | null } | { ok: false; errorClass: TeamErrorClass } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false, errorClass: 'invalid_type' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  const problem = scanTeamText(trimmed);
  if (problem) return { ok: false, errorClass: problem };
  return { ok: true, value: trimmed };
}

/**
 * Validate one handoff body. Order of checks: shape, server-only keys, unknown keys, then each
 * field. Errors carry a fixed class and the field name only, never the value.
 */
export function validateTeamHandoffInput(body: unknown): TeamHandoffValidationResult {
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

  const from = readAgentId(record.from_agent_id, 'from_agent_id');
  if (!from.ok) return from.result;
  const to = readAgentId(record.to_agent_id, 'to_agent_id');
  if (!to.ok) return to.result;
  if (from.value === to.value) return fail('same_agent', 'to_agent_id');

  if (record.kind === undefined || record.kind === null) return fail('missing_field', 'kind');
  if (typeof record.kind !== 'string' || !(TEAM_HANDOFF_KINDS as readonly string[]).includes(record.kind)) {
    return fail('invalid_kind', 'kind');
  }

  if (record.at === undefined || record.at === null) return fail('missing_field', 'at');
  if (typeof record.at !== 'string' || !ISO_WITH_OFFSET.test(record.at)) return fail('invalid_timestamp', 'at');
  const ms = Date.parse(record.at);
  if (!Number.isFinite(ms)) return fail('invalid_timestamp', 'at');

  const label = readLabel(record.label);
  if (!label.ok) return fail(label.errorClass, 'label');

  return {
    ok: true,
    value: {
      from_agent_id: from.value,
      to_agent_id: to.value,
      kind: record.kind as TeamHandoffKind,
      at: new Date(ms).toISOString(),
      label: label.value,
    },
  };
}
