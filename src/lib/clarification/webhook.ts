import { createHmac, timingSafeEqual } from 'crypto';

/** Default replay window for timestamped HMAC verification. */
export const CLARIFICATION_WEBHOOK_DEFAULT_MAX_AGE_SECONDS = 300;

/** Bound on a single delivery attempt. */
export const CLARIFICATION_WEBHOOK_TIMEOUT_MS = 5000;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export type ClarificationWebhookEnv = {
  CLARIFICATION_WEBHOOK_URL?: string;
  CLARIFICATION_WEBHOOK_SECRET?: string;
  CLARIFICATION_WEBHOOK_ALLOW_REMOTE?: string;
  [key: string]: string | undefined;
};

export type ClarificationWebhookConfig =
  | { ok: true; enabled: false }
  | { ok: true; enabled: true; url: string; secret: string }
  | {
      ok: false;
      reason: 'missing_secret' | 'invalid_url' | 'invalid_scheme' | 'credentials_in_url' | 'remote_host_refused';
    };

export type ClarificationWebhookItem = {
  id: string;
  status: string;
  resolved_at?: string | null;
  linked_node_id?: string | null;
  agent_metadata?: { agent_id?: string | null } | null;
};

export type ClarificationWebhookPayload = {
  event: 'clarification.resolved';
  advisory_only: true;
  id: string;
  status: string;
  resolved_at: string | null;
  agent_id: string | null;
  linked_node_id: string | null;
  item: ClarificationWebhookItem;
};

export type ClarificationWebhookDelivery = {
  delivered: boolean;
  status?: number;
  reason?: string;
};

export type VerifyClarificationWebhookOptions = {
  /** When present (including null), verify HMAC over `${timestamp}.${body}` and enforce the replay window. */
  timestamp?: string | number | null;
  maxAgeSeconds?: number;
  nowSeconds?: number;
};

export type DeliverClarificationWebhookOptions = {
  env?: ClarificationWebhookEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
};

/**
 * Fail closed. An unset URL is a no-op. A set URL requires a secret, http(s), no userinfo,
 * and a loopback host unless CLARIFICATION_WEBHOOK_ALLOW_REMOTE is exactly `1`.
 */
export function validateClarificationWebhookConfig(env: ClarificationWebhookEnv): ClarificationWebhookConfig {
  const rawUrl = env.CLARIFICATION_WEBHOOK_URL?.trim() ?? '';
  if (!rawUrl) return { ok: true, enabled: false };

  const secret = env.CLARIFICATION_WEBHOOK_SECRET?.trim() ?? '';
  if (!secret) return { ok: false, reason: 'missing_secret' };

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'invalid_scheme' };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'credentials_in_url' };
  }

  const allowRemote = env.CLARIFICATION_WEBHOOK_ALLOW_REMOTE?.trim() === '1';
  if (!allowRemote && !LOOPBACK_HOSTS.has(parsed.hostname)) {
    return { ok: false, reason: 'remote_host_refused' };
  }

  return { ok: true, enabled: true, url: parsed.href, secret };
}

function signaturesMatch(expectedHex: string, receivedHex: string): boolean {
  if (expectedHex.length !== receivedHex.length || !/^[0-9a-f]+$/i.test(receivedHex)) {
    return false;
  }
  const expected = Buffer.from(expectedHex, 'hex');
  const received = Buffer.from(receivedHex, 'hex');
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}

/**
 * Verify `X-OpenGrimoire-Signature`.
 * The 3-argument form checks HMAC-SHA256 of the raw body (legacy callers).
 * Pass `options.timestamp` to require HMAC over `${timestamp}.${body}` and reject timestamps
 * outside `maxAgeSeconds` (default 300) of `nowSeconds`.
 */
export function verifyClarificationWebhookSignature(
  body: string,
  signatureHeader: string | null,
  secret: string,
  options?: VerifyClarificationWebhookOptions
): boolean {
  if (!signatureHeader?.startsWith('sha256=') || !secret) return false;
  const received = signatureHeader.slice('sha256='.length);

  let signed: string;
  if (options && Object.prototype.hasOwnProperty.call(options, 'timestamp')) {
    const timestamp = options.timestamp;
    if (timestamp === null || timestamp === undefined) return false;
    const ts = String(timestamp).trim();
    if (!/^\d+$/.test(ts)) return false;
    const tsNum = Number(ts);
    if (!Number.isSafeInteger(tsNum)) return false;
    const maxAge = options.maxAgeSeconds ?? CLARIFICATION_WEBHOOK_DEFAULT_MAX_AGE_SECONDS;
    if (!Number.isFinite(maxAge) || maxAge < 0) return false;
    const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (!Number.isFinite(now) || Math.abs(now - tsNum) > maxAge) return false;
    signed = `${ts}.${body}`;
  } else {
    signed = body;
  }

  const expected = createHmac('sha256', secret).update(signed).digest('hex');
  return signaturesMatch(expected, received);
}

export function buildClarificationWebhookPayload(item: ClarificationWebhookItem): ClarificationWebhookPayload {
  const agentId = item.agent_metadata?.agent_id;
  return {
    event: 'clarification.resolved',
    advisory_only: true,
    id: item.id,
    status: item.status,
    resolved_at: item.resolved_at ?? null,
    agent_id: typeof agentId === 'string' ? agentId : null,
    linked_node_id: item.linked_node_id ?? null,
    item,
  };
}

function logDeliveryFailure(result: ClarificationWebhookDelivery): void {
  if (result.delivered || !result.reason || result.reason === 'not_configured') return;
  const status = result.status !== undefined ? ` status=${result.status}` : '';
  console.error(`[clarification-webhook] delivery failed: ${result.reason}${status}`);
}

function walkError(err: unknown, depth: number): { names: string[]; messages: string[] } {
  if (!err || typeof err !== 'object' || depth > 4) return { names: [], messages: [] };
  const name = 'name' in err && typeof err.name === 'string' ? err.name : '';
  const message = 'message' in err && typeof err.message === 'string' ? err.message : '';
  const nested = 'cause' in err ? walkError(err.cause, depth + 1) : { names: [], messages: [] };
  return {
    names: name ? [name, ...nested.names] : nested.names,
    messages: message ? [message, ...nested.messages] : nested.messages,
  };
}

function deliveryErrorReason(err: unknown): string {
  const { names, messages } = walkError(err, 0);
  if (names.some((name) => name === 'TimeoutError' || name === 'AbortError')) return 'timeout';
  // Undici's fixed message. It does not include the Location URL.
  if (messages.some((message) => message === 'unexpected redirect')) return 'redirect_refused';
  return 'network_error';
}

/**
 * POST the resolved item. Returns a structured result and never throws.
 * Logs a reason code only — never the secret, the body, or question text.
 */
export async function deliverClarificationWebhook(
  item: ClarificationWebhookItem,
  options: DeliverClarificationWebhookOptions = {}
): Promise<ClarificationWebhookDelivery> {
  const env = options.env ?? process.env;
  const config = validateClarificationWebhookConfig(env);
  if (!config.ok) {
    const result: ClarificationWebhookDelivery = { delivered: false, reason: config.reason };
    logDeliveryFailure(result);
    return result;
  }
  if (!config.enabled) return { delivered: false, reason: 'not_configured' };

  let rawBody: string;
  try {
    rawBody = JSON.stringify(buildClarificationWebhookPayload(item));
  } catch {
    const result: ClarificationWebhookDelivery = { delivered: false, reason: 'invalid_item' };
    logDeliveryFailure(result);
    return result;
  }

  const now = options.now?.() ?? new Date();
  const timestamp = String(Math.floor(now.getTime() / 1000));
  const signature = createHmac('sha256', config.secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? CLARIFICATION_WEBHOOK_TIMEOUT_MS;

  try {
    const response = await fetchImpl(config.url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'OpenGrimoire/1.0',
        'X-OpenGrimoire-Event': 'clarification.resolved',
        'X-OpenGrimoire-Timestamp': timestamp,
        'X-OpenGrimoire-Signature': `sha256=${signature}`,
      },
      body: rawBody,
    });
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) {
      const result: ClarificationWebhookDelivery = {
        delivered: false,
        status: response.status,
        reason: 'http_error',
      };
      logDeliveryFailure(result);
      return result;
    }
    return { delivered: true, status: response.status };
  } catch (err) {
    const result: ClarificationWebhookDelivery = { delivered: false, reason: deliveryErrorReason(err) };
    logDeliveryFailure(result);
    return result;
  }
}

/** Fire-and-forget delivery so resolve handlers stay non-blocking. */
export function notifyClarificationResolved(item: ClarificationWebhookItem): void {
  void deliverClarificationWebhook(item).catch(() => {
    console.error('[clarification-webhook] delivery failed: unexpected');
  });
}
