import { authorizeBrainMapRequest } from '@/lib/brain-map/request-auth';
import { listLatestTeamStatus } from '@/lib/storage/repositories/team-status';
import { logTeamRejection, teamErrorResponse } from '@/lib/team/errors';
import { teamReadJson } from '@/lib/team/read-response';
import { buildTeamState } from '@/lib/team/view';

/**
 * GET /api/team/v1/state — one row per agent: the latest status record (schema_version 1).
 * Auth: the brain-map read gate (x-brain-map-key or operator session; 503 when unset).
 */
export async function GET(request: Request) {
  const auth = await authorizeBrainMapRequest(request);
  if (!auth.ok) return auth.response;
  try {
    return teamReadJson(buildTeamState(listLatestTeamStatus()));
  } catch {
    logTeamRejection({ request, errorClass: 'storage_error' });
    return teamErrorResponse('storage_error');
  }
}
