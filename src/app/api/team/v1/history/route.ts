import { authorizeBrainMapRequest } from '@/lib/brain-map/request-auth';
import { listTeamStatusHistory } from '@/lib/storage/repositories/team-status';
import { logTeamRejection, teamErrorResponse, type TeamErrorClass } from '@/lib/team/errors';
import { teamReadJson } from '@/lib/team/read-response';
import { TEAM_SCHEMA_VERSION } from '@/lib/team/schema';

const LIMIT_DEFAULT = 50;
const LIMIT_MAX = 200;
const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * GET /api/team/v1/history — the append-only status records, newest first.
 * Query: limit (1-200, default 50), cursor (next_cursor from the previous page), agent_id.
 * Auth: the brain-map read gate.
 */
export async function GET(request: Request) {
  const auth = await authorizeBrainMapRequest(request);
  if (!auth.ok) return auth.response;

  const reject = (errorClass: TeamErrorClass, field?: string) => {
    logTeamRejection({ request, errorClass, field });
    return teamErrorResponse(errorClass, field);
  };

  const params = new URL(request.url).searchParams;
  const rawLimit = params.get('limit');
  let limit = LIMIT_DEFAULT;
  if (rawLimit !== null) {
    if (!/^\d{1,4}$/.test(rawLimit)) return reject('invalid_pagination', 'limit');
    limit = Number(rawLimit);
    if (limit < 1 || limit > LIMIT_MAX) return reject('invalid_pagination', 'limit');
  }
  const rawCursor = params.get('cursor');
  let before: number | null = null;
  if (rawCursor !== null) {
    if (!/^[1-9]\d{0,15}$/.test(rawCursor)) return reject('invalid_pagination', 'cursor');
    before = Number(rawCursor);
  }
  const agentId = params.get('agent_id');
  if (agentId !== null && !AGENT_ID.test(agentId)) return reject('invalid_agent_id', 'agent_id');

  try {
    const page = listTeamStatusHistory({ limit, before, agentId });
    return teamReadJson({
      schema_version: TEAM_SCHEMA_VERSION,
      generated_at: new Date().toISOString(),
      records: page.records,
      next_cursor: page.next_cursor,
    });
  } catch {
    return reject('storage_error');
  }
}
