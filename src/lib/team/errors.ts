import { NextResponse } from 'next/server';

/**
 * Fixed error classes for the team API (/api/team/v1/*, status and handoffs).
 *
 * Every 4xx/5xx body from these routes is `{ error: <class>, field?: <field name> }`. A response
 * never carries the rejected value, raw exception text or a stack trace, so a bad record can't be
 * reflected back to the caller or into logs.
 */
export const TEAM_ERROR_CLASSES = [
  'invalid_json',
  'body_too_large',
  'invalid_body',
  'unknown_field',
  'source_not_allowed',
  'field_not_allowed',
  'missing_field',
  'invalid_type',
  'invalid_agent_id',
  'invalid_state',
  'invalid_kind',
  'same_agent',
  'invalid_timestamp',
  'field_too_long',
  'invalid_characters',
  'contains_email',
  'contains_ip',
  'contains_url',
  'contains_hostname',
  'contains_path',
  'contains_secret',
  'invalid_pagination',
  'storage_error',
] as const;

export type TeamErrorClass = (typeof TEAM_ERROR_CLASSES)[number];

const STATUS_BY_CLASS: Record<TeamErrorClass, number> = {
  invalid_json: 400,
  body_too_large: 413,
  invalid_body: 400,
  unknown_field: 400,
  source_not_allowed: 400,
  field_not_allowed: 400,
  missing_field: 400,
  invalid_type: 400,
  invalid_agent_id: 400,
  invalid_state: 400,
  invalid_kind: 400,
  same_agent: 400,
  invalid_timestamp: 400,
  field_too_long: 400,
  invalid_characters: 400,
  contains_email: 400,
  contains_ip: 400,
  contains_url: 400,
  contains_hostname: 400,
  contains_path: 400,
  contains_secret: 400,
  invalid_pagination: 400,
  storage_error: 500,
};

/**
 * One JSON log line per rejected team request: event, route path, error class and field name.
 * Never the value, the body, headers or keys.
 */
export function logTeamRejection(params: {
  request: Request;
  errorClass: TeamErrorClass;
  field?: string;
}): void {
  let route = '';
  try {
    route = new URL(params.request.url).pathname;
  } catch {
    /* ignore */
  }
  console.info(
    JSON.stringify({
      event: 'team_status_rejected',
      route,
      error_class: params.errorClass,
      ...(params.field ? { field: params.field } : {}),
    }),
  );
}

/** Build the fixed-shape error response for a class (and optional field name). */
export function teamErrorResponse(errorClass: TeamErrorClass, field?: string): NextResponse {
  return NextResponse.json(
    { error: errorClass, ...(field ? { field } : {}) },
    { status: STATUS_BY_CLASS[errorClass], headers: { 'Cache-Control': 'no-store' } },
  );
}
