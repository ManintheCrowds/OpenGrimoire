import { authorizeBrainMapRequest } from '@/lib/brain-map/request-auth';
import { listLatestTeamStatus } from '@/lib/storage/repositories/team-status';
import { logTeamRejection, teamErrorResponse } from '@/lib/team/errors';
import { teamReadJson } from '@/lib/team/read-response';
import { buildTeamGraph } from '@/lib/team/view';

/**
 * GET /api/team/v1/graph — team graph JSON: one node per agent (id = agent_id, label = name).
 * Edges are empty until handoffs land (piece 3); source_missing.edges says so.
 * Auth: the brain-map read gate.
 */
export async function GET(request: Request) {
  const auth = await authorizeBrainMapRequest(request);
  if (!auth.ok) return auth.response;
  try {
    return teamReadJson(buildTeamGraph(listLatestTeamStatus()));
  } catch {
    logTeamRejection({ request, errorClass: 'storage_error' });
    return teamErrorResponse('storage_error');
  }
}
