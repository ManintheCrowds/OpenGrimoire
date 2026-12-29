import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import {
  DASHBOARD_READ_KEY_FORBIDDEN_BODY,
  hasDashboardReadKeyHeader,
  isDashboardReadKeyAllowed,
} from './lib/auth/dashboard-read-key-policy';
import { isBlockedBrainMapStaticPath } from './lib/brain-map/static-path-guard';
import { pathnameTargetsAnyExact, pathnameTargetsExact, pathnameTargetsPrefix } from './lib/http/match-request-path';
import { normalizeRequestPathname } from './lib/http/normalize-request-pathname';
import { getRateLimitClientIp } from './lib/rate-limit/get-client-ip';
import { createRateLimiter } from './lib/rate-limit-in-memory';

/**
 * NOTE: With `src/app`, Next.js loads middleware from `src/middleware.ts` only.
 * A root-level `middleware.ts` is ignored and never enters the middleware manifest.
 *
 * CVE-2025-29927 skipped this function when a client sent `x-middleware-subrequest`.
 * Next.js 14.2.25+ does not honor that header. `src/instrumentation.ts` also strips it
 * on the Node server. The legacy static brain-map denylist is defense in depth; graph JSON
 * is stored outside public/. Production `/test*` gates and the rate limits below are enforced
 * only here. Admin and brain-map API handlers check auth themselves.
 */

/** POST /api/survey — single Node instance; not for multi-replica. */
const rateLimitSyncSessionSubmit = createRateLimiter(60_000, 30);

/** POST /api/auth/login — stricter; brute-force protection (per-process only). */
const rateLimitLogin = createRateLimiter(60_000, 10);

/**
 * POST /api/operator-probes/ingest — runner + operator ingest.
 * Per-process in-memory window only; each horizontal replica has its own counter (see OPERATIONAL_TRADEOFFS / ARCHITECTURE § operator probe multi-instance).
 */
const rateLimitOperatorProbeIngest = createRateLimiter(60_000, 30);

/**
 * GET discovery / OpenAPI — generous per-IP limit to reduce scraping noise (single Node; not multi-replica).
 * 200 requests / minute / IP (same window as other limiters).
 */
const rateLimitDiscoveryGet = createRateLimiter(60_000, 200);

const DISCOVERY_GET_PATHS = new Set(['/api/capabilities', '/api/openapi', '/api/openapi.json']);

const BRAIN_MAP_STATIC_404 = {
  error: 'Not found',
  detail:
    'Brain map JSON is served only via GET /api/brain-map/graph (see docs/AGENT_INTEGRATION.md).',
} as const;

/**
 * Dev/demo App Router pages only (OA-4). Blocked in production unless explicitly allowed
 * (e.g. staging). See .env.example OPENGRIMOIRE_ALLOW_TEST_ROUTES.
 *
 * Prefix list is handler-only SSOT. The matcher is a full catch-all, so encoded
 * `/test*` and locale-prefixed forms (`/xx/test`) reach this function.
 * `pathnameTargetsPrefix` treats an exact prefix, a nested path, and extra leading segments as the same route.
 */
const TEST_ROUTE_PREFIXES = ['/test', '/test-chord', '/test-context', '/test-sqlite'] as const;

function isTestDevRoute(pathname: string): boolean {
  return TEST_ROUTE_PREFIXES.some((prefix) => pathnameTargetsPrefix(pathname, prefix));
}

function testRoutesAllowedInThisDeployment(): boolean {
  if (process.env.NODE_ENV !== 'production') {
    return true;
  }
  const v = process.env.OPENGRIMOIRE_ALLOW_TEST_ROUTES;
  return v === '1' || v === 'true';
}

function genericNotFound(): NextResponse {
  return new NextResponse(null, { status: 404 });
}

export function middleware(request: NextRequest) {
  const response = handleMiddleware(request);
  const pathname = request.nextUrl.pathname;
  if (pathname === '/api/bots' || pathname.startsWith('/api/bots/')) {
    response.headers.set('Cache-Control', 'private, no-store');
  }
  return response;
}

function handleMiddleware(request: NextRequest) {
  const normalized = normalizeRequestPathname(request.nextUrl.pathname);
  if (!normalized.ok) {
    return genericNotFound();
  }
  const { pathname } = normalized;

  // Dashboard read key: allowlisted GET read routes only. Anywhere else (other methods, writes,
  // alignment, admin, pages) a request carrying the header is refused before any handler runs,
  // whatever its value, so the read key can never be mixed with or upgraded to another credential.
  if (hasDashboardReadKeyHeader(request) && !isDashboardReadKeyAllowed(request.method, pathname)) {
    return NextResponse.json(DASHBOARD_READ_KEY_FORBIDDEN_BODY, {
      status: 403,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }

  if (isTestDevRoute(pathname) && !testRoutesAllowedInThisDeployment()) {
    return new NextResponse(
      `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><title>Not found</title></head><body><h1>Not found</h1><p>Dev-only routes are disabled in this deployment. To allow (staging only), set <code>OPENGRIMOIRE_ALLOW_TEST_ROUTES=1</code>. See <code>.env.example</code>.</p></body></html>`,
      { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }

  if (isBlockedBrainMapStaticPath(request.nextUrl.pathname)) {
    return NextResponse.json(BRAIN_MAP_STATIC_404, { status: 404 });
  }

  if (pathnameTargetsExact(pathname, '/api/survey') && request.method === 'POST') {
    const ip = getRateLimitClientIp(request);
    if (!rateLimitSyncSessionSubmit(ip)) {
      return NextResponse.json(
        { error: 'Too many requests', detail: 'Sync Session submit rate limit exceeded. Try again later.' },
        { status: 429, headers: { 'Retry-After': '60' } }
      );
    }
  }

  if (pathnameTargetsExact(pathname, '/api/auth/login') && request.method === 'POST') {
    const ip = getRateLimitClientIp(request);
    if (!rateLimitLogin(ip)) {
      return NextResponse.json(
        { error: 'Too many requests', detail: 'Login rate limit exceeded. Try again later.' },
        { status: 429, headers: { 'Retry-After': '60' } }
      );
    }
  }

  if (pathnameTargetsExact(pathname, '/api/operator-probes/ingest') && request.method === 'POST') {
    const ip = getRateLimitClientIp(request);
    if (!rateLimitOperatorProbeIngest(ip)) {
      return NextResponse.json(
        {
          error: 'Too many requests',
          detail: 'Operator probe ingest rate limit exceeded. Try again later.',
        },
        { status: 429, headers: { 'Retry-After': '60' } }
      );
    }
  }

  if (request.method === 'GET' && pathnameTargetsAnyExact(pathname, DISCOVERY_GET_PATHS)) {
    const ip = getRateLimitClientIp(request);
    if (!rateLimitDiscoveryGet(ip)) {
      return NextResponse.json(
        {
          error: 'Too many requests',
          detail: 'Discovery endpoint rate limit exceeded. Try again later.',
        },
        { status: 429, headers: { 'Retry-After': '60' } }
      );
    }
  }

  return NextResponse.next();
}

/**
 * Full catch-all. Excluding `/_next/static`, `/_next/image`, or `favicon.ico` is a prefix
 * check on the raw path. `/_next/static/../../brain-map-graph.json` and
 * `/favicon.ico/../brain-map-graph.json` then skip this function, and `next dev` serves
 * the public file. Real static assets fall through `next()` after the string checks.
 */
export const config = {
  matcher: ['/(.*)'],
};
