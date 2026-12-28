import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import {
  OPENGRIMOIRE_SESSION_COOKIE,
  verifyAdminSessionToken,
} from '@/lib/auth/session';
import {
  checkDashboardReadKey,
  dashboardReadKeyForbiddenResponse,
  hasDashboardReadKeyHeader,
} from '@/lib/auth/dashboard-read-key';
import { timingSafeEqualString } from '@/lib/crypto/timing-safe-compare';
import { logAccessDenied } from '@/lib/observability/access-denial-log';

type BrainMapAuthorizationResult =
  | { ok: true }
  | { ok: false; response: NextResponse };

/**
 * Gate for every brain-map route (`/api/brain-map/graph`, `/api/brain-map/meta`).
 *
 * Fails closed: with no `BRAIN_MAP_SECRET` configured (any NODE_ENV) the routes answer 503 and
 * serve nothing, because the graph can expose private vault and state paths. With a secret
 * configured, a request needs either the `x-brain-map-key` header (constant-time compare) or a
 * valid operator session cookie, which is how the same-origin browser UI authenticates. The key is
 * read from the header only, never from the URL or query string, and is never echoed or logged.
 *
 * Dashboard read key: a request carrying `x-dashboard-read-key` is judged on that key alone. It
 * must be a GET (403 otherwise) and match `OPENGRIMOIRE_DASHBOARD_READ_KEY` (401 otherwise). The
 * operator session and `x-brain-map-key` are not consulted for it, so neither can rescue a wrong
 * read key and the read key never stands in for a session.
 */
export async function authorizeBrainMapRequest(
  request: Request,
): Promise<BrainMapAuthorizationResult> {
  const secret = (process.env.BRAIN_MAP_SECRET ?? '').trim();
  if (!secret) {
    logAccessDenied({ request, gate: 'brain_map', reason: 'misconfigured', status: 503 });
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Brain map is disabled: BRAIN_MAP_SECRET is not configured' },
        { status: 503 },
      ),
    };
  }

  if (hasDashboardReadKeyHeader(request)) {
    if (request.method !== 'GET') {
      logAccessDenied({ request, gate: 'brain_map', reason: 'read_key_forbidden', status: 403 });
      return { ok: false, response: dashboardReadKeyForbiddenResponse() };
    }
    const readKey = checkDashboardReadKey(request);
    if (readKey === 'valid') return { ok: true };
    logAccessDenied({
      request,
      gate: 'brain_map',
      reason: readKey === 'unconfigured' ? 'misconfigured' : 'invalid_secret',
      status: 401,
    });
    return {
      ok: false,
      response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    };
  }

  const key = request.headers.get('x-brain-map-key') ?? '';
  const headerOk = timingSafeEqualString(key, secret);
  const token = (await cookies()).get(OPENGRIMOIRE_SESSION_COOKIE)?.value;
  const sessionOk = (await verifyAdminSessionToken(token)) !== null;
  if (headerOk || sessionOk) return { ok: true };

  logAccessDenied({
    request,
    gate: 'brain_map',
    reason: key.trim() ? 'invalid_secret' : 'session_required',
    status: 401,
  });
  return {
    ok: false,
    response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
  };
}

/** True for `next start` / production builds. Dev and test runs keep the open local default. */
export function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production';
}
