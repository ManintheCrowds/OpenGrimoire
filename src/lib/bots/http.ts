import { NextResponse } from 'next/server';
import { checkAlignmentContextApiGate } from '@/lib/alignment-context/api-auth';
import { refuseDashboardReadKey } from '@/lib/auth/dashboard-read-key';
import { authorizeBrainMapRequest } from '@/lib/brain-map/request-auth';
import { BOTS_HEARTBEAT_MAX_BODY_BYTES, type BotErrorClass } from './schema';

export const BOTS_CACHE_CONTROL = 'private, no-store';

export function botsJson(body: unknown, status = 200, extra: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { ...extra, 'Cache-Control': BOTS_CACHE_CONTROL },
  });
}

export function botsError(
  request: Request,
  error: BotErrorClass,
  field?: string,
  statusOverride?: number,
): NextResponse {
  const status =
    statusOverride ??
    (error === 'body_too_large' ? 413
      : error === 'not_found' ? 404
      : error === 'heartbeat_conflict' ? 409
      : error === 'personal_lane_locked' ? 409
      : error === 'storage_error' ? 500
      : error === 'loopback_required' ? 403
      : error === 'method_not_allowed' ? 405
      : error === 'rate_limited' ? 429
      : 400);
  let route = '/api/bots';
  try {
    const p = new URL(request.url).pathname;
    if (p === '/api/bots/heartbeat' || p === '/api/bots/digest' || p === '/api/bots/replay') route = p;
    else if (/^\/api\/bots\/[^/]+\/replay$/.test(p)) route = '/api/bots/[id]/replay';
    else if (p !== '/api/bots') route = '/api/bots/[id]';
  } catch {
    /* keep the fixed route */
  }
  console.info(JSON.stringify({ event: 'bots_request_rejected', route, error_class: error, ...(field ? { field } : {}) }));
  return botsJson({ error, ...(field ? { field } : {}) }, status, status === 429 ? { 'Retry-After': '60' } : {});
}

async function privateResponse(response: Response): Promise<NextResponse> {
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', BOTS_CACHE_CONTROL);
  return new NextResponse(await response.text(), { status: response.status, headers });
}

function isLoopback(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '[::1]' || h === '::1' || /^127(?:\.\d{1,3}){3}$/.test(h);
}

/** Default to loopback hosts; remote access uses the server's existing explicit opt-in. */
export function checkBotsLoopback(request: Request): NextResponse | null {
  const optIn = ['1', 'true'].includes((process.env.OPENGRIMOIRE_ALLOW_NONLOOPBACK ?? '').trim().toLowerCase());
  if (optIn) return null;
  try {
    const url = new URL(request.url);
    const host = request.headers.get('host');
    const hostname = host === null ? url.hostname : new URL(`http://${host}`).hostname;
    if (!isLoopback(url.hostname) || !isLoopback(hostname)) {
      return botsError(request, 'loopback_required');
    }
    return null;
  } catch {
    return botsError(request, 'loopback_required');
  }
}

export async function botsWriteGate(request: Request): Promise<NextResponse | null> {
  const local = checkBotsLoopback(request);
  if (local) return local;
  const gate = checkAlignmentContextApiGate(request);
  return gate.ok ? null : privateResponse(gate.response);
}

export async function botsReadGate(request: Request): Promise<NextResponse | null> {
  const local = checkBotsLoopback(request);
  if (local) return local;
  // Dashboard read keys are not enabled for Bestiary data.
  const refused = refuseDashboardReadKey(request, 'brain_map');
  if (refused) return privateResponse(refused.response);
  const gate = await authorizeBrainMapRequest(request);
  return gate.ok ? null : privateResponse(gate.response);
}

export function botsMethodNotAllowed(allow: string) {
  return async (request: Request): Promise<NextResponse> => {
    const response = botsError(request, 'method_not_allowed');
    response.headers.set('Allow', allow);
    return response;
  };
}

type BodyResult = { ok: true; value: unknown } | { ok: false; error: BotErrorClass };

/** Enforce the cap on raw bytes before decoding or parsing JSON. */
export async function readBotBody(request: Request): Promise<BodyResult> {
  const declared = request.headers.get('content-length');
  if (declared !== null) {
    if (!/^\d+$/.test(declared.trim())) return { ok: false, error: 'invalid_body' };
    if (Number(declared) > BOTS_HEARTBEAT_MAX_BODY_BYTES) return { ok: false, error: 'body_too_large' };
  }
  if (!request.body) return { ok: false, error: 'invalid_json' };

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const reader = request.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > BOTS_HEARTBEAT_MAX_BODY_BYTES) {
          try {
            await reader.cancel();
          } catch {
            /* the size error still stands */
          }
          return { ok: false, error: 'body_too_large' };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  } catch {
    return { ok: false, error: 'invalid_body' };
  }

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
  } catch {
    return { ok: false, error: 'invalid_body' };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
}
