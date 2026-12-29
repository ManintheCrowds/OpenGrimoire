import { botsError, botsJson, botsMethodNotAllowed, botsReadGate } from '@/lib/bots/http';
import { isBotId } from '@/lib/bots/schema';
import { getBot, getPublicBot } from '@/lib/bots/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/bots/[id] — one joined entry and the last 20 history summaries. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const denied = await botsReadGate(request);
  if (denied) return denied;
  let id: string;
  try {
    ({ id } = await context.params);
  } catch {
    return botsError(request, 'invalid_agent_id', 'id');
  }
  if (typeof id !== 'string' || !isBotId(id)) return botsError(request, 'invalid_agent_id', 'id');
  const params = new URL(request.url).searchParams;
  const isPublic =
    params.size === 1 && params.getAll('visibility').length === 1 && params.get('visibility') === 'public';
  if (params.size > 0 && !isPublic) return botsError(request, 'invalid_filter');
  try {
    const result = isPublic ? getPublicBot(id) : getBot(id);
    if (!result) return botsError(request, 'not_found');
    return botsJson(result);
  } catch {
    return botsError(request, 'storage_error');
  }
}

const notAllowed = botsMethodNotAllowed('GET');
export { notAllowed as HEAD, notAllowed as POST, notAllowed as PUT, notAllowed as PATCH, notAllowed as DELETE, notAllowed as OPTIONS };
