/**
 * Where the optional dashboard read key (`OPENGRIMOIRE_DASHBOARD_READ_KEY`) may be used.
 *
 * Edge-safe (no Node crypto) so `src/middleware.ts` can import it. The key itself is compared in
 * `dashboard-read-key.ts`. The policy is an allowlist: the header is accepted only on GET for the
 * routes below. Anywhere else — any other method, any write, alignment, admin or page route — a
 * request carrying the header is refused with 403 before it reaches a handler, whatever the value.
 */
export const DASHBOARD_READ_KEY_HEADER = 'x-dashboard-read-key';

export const DASHBOARD_READ_KEY_ROUTES: ReadonlySet<string> = new Set([
  '/api/brain-map/graph',
  '/api/brain-map/meta',
  '/api/team/v1/state',
  '/api/team/v1/graph',
  '/api/team/v1/history',
]);

export function hasDashboardReadKeyHeader(request: Request): boolean {
  return request.headers.has(DASHBOARD_READ_KEY_HEADER);
}

/** True only for a GET to an allowlisted read route. `pathname` must already be normalized. */
export function isDashboardReadKeyAllowed(method: string, pathname: string): boolean {
  return method === 'GET' && DASHBOARD_READ_KEY_ROUTES.has(pathname);
}

export const DASHBOARD_READ_KEY_FORBIDDEN_BODY = {
  error: 'Forbidden',
  detail: 'The dashboard read key is accepted only on GET for read-only dashboard routes.',
} as const;
