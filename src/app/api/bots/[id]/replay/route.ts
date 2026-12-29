import { botsError, botsMethodNotAllowed, botsReadGate } from '@/lib/bots/http';
import { replayResponse } from '@/lib/bots/replay-http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/bots/[id]/replay — read-only timeline for one bot. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = await botsReadGate(request);
  if (denied) return denied;
  let id: string;
  try {
    ({ id } = await context.params);
  } catch {
    return botsError(request, 'invalid_agent_id', 'id');
  }
  if (typeof id !== 'string') return botsError(request, 'invalid_agent_id', 'id');
  return replayResponse(request, id);
}

const notAllowed = botsMethodNotAllowed('GET');
export { notAllowed as HEAD, notAllowed as POST, notAllowed as PUT, notAllowed as PATCH, notAllowed as DELETE, notAllowed as OPTIONS };
