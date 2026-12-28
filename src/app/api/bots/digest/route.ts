import { getDigest, parseDigestQuery } from '@/lib/bots/digest-service';
import { botsError, botsJson, botsMethodNotAllowed, botsReadGate } from '@/lib/bots/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/bots/digest — read-only summary of recorded changes in a human interval. */
export async function GET(request: Request) {
  const denied = await botsReadGate(request);
  if (denied) return denied;
  const params = new URL(request.url).searchParams;
  const now = new Date();
  try {
    const query = parseDigestQuery(params, now);
    if (!query.ok) return botsError(request, query.error, query.field);
    return botsJson(getDigest(query.value, now));
  } catch {
    return botsError(request, 'storage_error');
  }
}

const notAllowed = botsMethodNotAllowed('GET');
export { notAllowed as HEAD, notAllowed as POST, notAllowed as PUT, notAllowed as PATCH, notAllowed as DELETE, notAllowed as OPTIONS };
