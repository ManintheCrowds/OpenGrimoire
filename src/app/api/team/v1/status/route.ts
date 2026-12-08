import { NextResponse } from 'next/server';
import { checkAlignmentContextApiGate } from '@/lib/alignment-context/api-auth';
import { appendTeamStatusRecord } from '@/lib/storage/repositories/team-status';
import { logTeamRejection, teamErrorResponse, type TeamErrorClass } from '@/lib/team/errors';
import { TEAM_STATUS_MAX_BODY_BYTES, validateTeamStatusInput } from '@/lib/team/schema';
import { sourceForWriteRoute } from '@/lib/team/source';

/**
 * POST /api/team/v1/status — append one agent status record (schema_version 1).
 *
 * Auth: the alignment write gate (`x-alignment-context-key`, 503 when unset). History is
 * append-only; this route has no PUT, PATCH or DELETE. `source` is fixed by this route ("manual")
 * and any `source` in the body is rejected. Errors are `{ error: <fixed class>, field? }`.
 */
export async function POST(request: Request) {
  const gate = checkAlignmentContextApiGate(request);
  if (!gate.ok) return gate.response;

  const reject = (errorClass: TeamErrorClass, field?: string) => {
    logTeamRejection({ request, errorClass, field });
    return teamErrorResponse(errorClass, field);
  };

  let text: string;
  try {
    text = await request.text();
  } catch {
    return reject('invalid_body');
  }
  if (Buffer.byteLength(text, 'utf8') > TEAM_STATUS_MAX_BODY_BYTES) return reject('body_too_large');

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return reject('invalid_json');
  }

  const parsed = validateTeamStatusInput(json);
  if (!parsed.ok) return reject(parsed.errorClass, parsed.field);

  try {
    const record = appendTeamStatusRecord(parsed.value, sourceForWriteRoute('/api/team/v1/status'));
    return NextResponse.json(
      { schema_version: record.schema_version, record },
      { status: 201, headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return reject('storage_error');
  }
}
