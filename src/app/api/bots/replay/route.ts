import { botsMethodNotAllowed, botsReadGate } from '@/lib/bots/http';
import { replayResponse } from '@/lib/bots/replay-http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/bots/replay — read-only timeline assembled from stored records. */
export async function GET(request: Request) {
  const denied = await botsReadGate(request);
  if (denied) return denied;
  return replayResponse(request);
}

const notAllowed = botsMethodNotAllowed('GET');
export { notAllowed as HEAD, notAllowed as POST, notAllowed as PUT, notAllowed as PATCH, notAllowed as DELETE, notAllowed as OPTIONS };
