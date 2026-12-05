import { NextResponse } from 'next/server';
import { requireOpenGrimoireAdminRoute } from '@/lib/alignment-context/admin-auth';
import { refuseDashboardReadKey } from '@/lib/auth/dashboard-read-key';
import { timingSafeEqualString } from '@/lib/crypto/timing-safe-compare';
import { logAccessDenied } from '@/lib/observability/access-denial-log';

/** Result of checking the shared-secret gate for public alignment-context API routes. */
export type AlignmentContextGateResult =
  | { ok: true }
  | { ok: false; response: NextResponse };

/**
 * Shared-secret gate for the public alignment-context, clarification, intent-ledger, study and
 * harness-profile routes.
 *
 * Fails closed in every environment: with no `ALIGNMENT_CONTEXT_API_SECRET` (or a whitespace-only
 * one) these routes answer 503 and serve nothing. There is no "insecure local" escape hatch;
 * `ALIGNMENT_CONTEXT_ALLOW_INSECURE_LOCAL` is no longer read. With a secret configured, the caller
 * must send a matching `x-alignment-context-key` header (constant-time compare, 401 otherwise).
 * The key is header-only, never read from the URL, and never echoed or logged.
 */
export function checkAlignmentContextApiGate(request: Request): AlignmentContextGateResult {
  const readKeyRefusal = refuseDashboardReadKey(request, 'alignment_context');
  if (readKeyRefusal) return readKeyRefusal;

  const secret = (process.env.ALIGNMENT_CONTEXT_API_SECRET ?? '').trim();

  if (!secret) {
    logAccessDenied({
      request,
      gate: 'alignment_context',
      reason: 'misconfigured',
      status: 503,
    });
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: 'Misconfigured',
          detail:
            'ALIGNMENT_CONTEXT_API_SECRET is not configured, so this route is disabled. Set it in the server environment and send header x-alignment-context-key on each request. See docs/AGENT_INTEGRATION.md.',
        },
        { status: 503 }
      ),
    };
  }

  const key = request.headers.get('x-alignment-context-key') ?? '';
  if (!timingSafeEqualString(key, secret)) {
    logAccessDenied({
      request,
      gate: 'alignment_context',
      reason: key.trim() ? 'invalid_secret' : 'missing_header',
      status: 401,
    });
    return {
      ok: false,
      response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    };
  }
  return { ok: true };
}

/**
 * Study / export APIs: allow operator session (browser) **or** alignment shared-secret (agents).
 */
export async function checkAlignmentOrAdminSession(request: Request): Promise<AlignmentContextGateResult> {
  const readKeyRefusal = refuseDashboardReadKey(request, 'alignment_context');
  if (readKeyRefusal) return readKeyRefusal;
  const admin = await requireOpenGrimoireAdminRoute();
  if (admin.ok) {
    return { ok: true };
  }
  return checkAlignmentContextApiGate(request);
}
