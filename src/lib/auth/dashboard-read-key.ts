import { NextResponse } from 'next/server';
import { timingSafeEqualString } from '@/lib/crypto/timing-safe-compare';
import {
  type AccessDenialGate,
  logAccessDenied,
} from '@/lib/observability/access-denial-log';
import {
  DASHBOARD_READ_KEY_FORBIDDEN_BODY,
  DASHBOARD_READ_KEY_HEADER,
  hasDashboardReadKeyHeader,
} from '@/lib/auth/dashboard-read-key-policy';

export {
  DASHBOARD_READ_KEY_HEADER,
  DASHBOARD_READ_KEY_ROUTES,
  hasDashboardReadKeyHeader,
  isDashboardReadKeyAllowed,
} from '@/lib/auth/dashboard-read-key-policy';

type Refusal = { ok: false; response: NextResponse };

export function dashboardReadKeyForbiddenResponse(): NextResponse {
  return NextResponse.json(DASHBOARD_READ_KEY_FORBIDDEN_BODY, {
    status: 403,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

/**
 * For every gate that is not a dashboard read route: a request carrying the read-key header is
 * refused with 403 before any other credential (secret header or operator session) is looked at,
 * so the read key can never ride along with, or stand in for, a stronger credential.
 * Returns null when the header is absent.
 */
export function refuseDashboardReadKey(request: Request, gate: AccessDenialGate): Refusal | null {
  if (!hasDashboardReadKeyHeader(request)) return null;
  logAccessDenied({ request, gate, reason: 'read_key_forbidden', status: 403 });
  return { ok: false, response: dashboardReadKeyForbiddenResponse() };
}

/**
 * Check the read key on an allowlisted GET route. Constant-time compare against
 * `OPENGRIMOIRE_DASHBOARD_READ_KEY`. An unset key accepts nothing. The value is never logged,
 * echoed or read from the URL.
 */
export function checkDashboardReadKey(request: Request): 'valid' | 'invalid' | 'unconfigured' {
  const expected = (process.env.OPENGRIMOIRE_DASHBOARD_READ_KEY ?? '').trim();
  if (!expected) return 'unconfigured';
  const presented = request.headers.get(DASHBOARD_READ_KEY_HEADER) ?? '';
  return timingSafeEqualString(presented, expected) ? 'valid' : 'invalid';
}
