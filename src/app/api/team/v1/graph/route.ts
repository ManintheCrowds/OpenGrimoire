import { authorizeBrainMapRequest } from '@/lib/brain-map/request-auth';
import { listTeamHandoffEdges } from '@/lib/storage/repositories/team-handoffs';
import { listLatestTeamStatus } from '@/lib/storage/repositories/team-status';
import { logTeamRejection, teamErrorResponse } from '@/lib/team/errors';
import { teamReadJson } from '@/lib/team/read-response';
import { buildTeamGraph } from '@/lib/team/view';

/**
 * GET /api/team/v1/graph — team graph JSON: one node per agent (id = agent_id, label = name).
 * Edges are handoff records (piece 3) aggregated per (from, to, kind) with count and last_at.
 * An agent that appears only as a handoff endpoint is a node with label = agent_id and state null.
 * Auth: the brain-map read gate.
 */
export async function GET(request: Request) {
  const auth = await authorizeBrainMapRequest(request);
  if (!auth.ok) return auth.response;
  try {
    return teamReadJson(buildTeamGraph(listLatestTeamStatus(), listTeamHandoffEdges()));
  } catch {
    logTeamRejection({ request, errorClass: 'storage_error' });
    return teamErrorResponse('storage_error');
  }
}
