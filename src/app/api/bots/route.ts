import { botsError, botsJson, botsMethodNotAllowed, botsReadGate } from '@/lib/bots/http';
import { listBots, parseBotListQuery } from '@/lib/bots/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/bots — latest profiles joined with the existing team status roster. */
export async function GET(request: Request) {
  const denied = await botsReadGate(request);
  if (denied) return denied;
  const query = parseBotListQuery(new URL(request.url).searchParams);
  if (!query.ok) return botsError(request, query.error, query.field);
  try {
    return botsJson(listBots(query.filters, new Date(), query.pagination));
  } catch {
    return botsError(request, 'storage_error');
  }
}

const notAllowed = botsMethodNotAllowed('GET');
export { notAllowed as HEAD, notAllowed as POST, notAllowed as PUT, notAllowed as PATCH, notAllowed as DELETE, notAllowed as OPTIONS };
