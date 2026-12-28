/**
 * Thin HTTP helpers for the OpenGrimoire stdio MCP server.
 * Request shaping, loopback policy, path-id checks, and secret redaction only.
 * Business rules stay on the existing HTTP routes.
 */

export const DEFAULT_BASE_URL = 'http://127.0.0.1:3001';
export const ALLOW_REMOTE_ENV = 'OPENGRIMOIRE_MCP_ALLOW_REMOTE';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * @param {unknown} value
 * @returns {string}
 */
function trimEnv(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {string[]}
 */
export function collectSecrets(env = process.env) {
  return [
    trimEnv(env.ALIGNMENT_CONTEXT_API_SECRET),
    trimEnv(env.BRAIN_MAP_SECRET),
    trimEnv(env.CLARIFICATION_QUEUE_API_SECRET),
  ].filter(Boolean);
}

/**
 * Replace secret values in text so tool errors and logs never echo them.
 * @param {unknown} text
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {string}
 */
export function redactSecrets(text, env = process.env) {
  let out = String(text ?? '');
  for (const secret of collectSecrets(env)) {
    if (!secret) continue;
    out = out.split(secret).join('[redacted]');
  }
  return out;
}

/**
 * Fail-closed base URL policy.
 * Loopback hosts only, unless OPENGRIMOIRE_MCP_ALLOW_REMOTE is exactly `1`.
 * Embedded username/password credentials are always refused.
 *
 * @param {string | undefined} rawUrl
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {{ ok: true, origin: string, href: string } | { ok: false, reason: string }}
 */
export function validateBaseUrl(rawUrl, env = process.env) {
  const candidate = trimEnv(rawUrl) || DEFAULT_BASE_URL;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'invalid_scheme' };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'credentials_in_url' };
  }

  const host = parsed.hostname;
  const allowRemote = trimEnv(env[ALLOW_REMOTE_ENV]) === '1';
  if (!LOOPBACK_HOSTS.has(host) && !allowRemote) {
    return { ok: false, reason: 'remote_host_refused' };
  }

  return { ok: true, origin: parsed.origin, href: parsed.href };
}

/**
 * Strict path :id check. Rejects empty values, whitespace, and path/query injection.
 * @param {unknown} id
 * @returns {{ ok: true, id: string, encoded: string } | { ok: false, reason: string }}
 */
export function validatePathId(id) {
  if (typeof id !== 'string') {
    return { ok: false, reason: 'id must be a non-empty string' };
  }
  if (id.length === 0 || id.trim() !== id || /\s/.test(id)) {
    return { ok: false, reason: 'id is empty or contains whitespace' };
  }
  if (
    id.includes('/') ||
    id.includes('\\') ||
    id.includes('..') ||
    id.includes('?') ||
    id.includes('#')
  ) {
    return { ok: false, reason: 'id contains a forbidden path or query character' };
  }
  return { ok: true, id, encoded: encodeURIComponent(id) };
}

/**
 * @param {Record<string, unknown> | undefined} args
 * @param {string[]} names
 * @returns {URLSearchParams}
 */
export function pickQuery(args, names) {
  const params = new URLSearchParams();
  if (!args || typeof args !== 'object') return params;
  for (const name of names) {
    if (!Object.prototype.hasOwnProperty.call(args, name)) continue;
    const value = args[name];
    if (value === undefined || value === null) continue;
    params.set(name, String(value));
  }
  return params;
}

/**
 * @param {'alignment' | 'clarification' | 'brain-map'} surface
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {Record<string, string>}
 */
export function authHeadersFor(surface, env = process.env) {
  /** @type {Record<string, string>} */
  const headers = { Accept: 'application/json' };
  if (surface === 'brain-map') {
    const secret = trimEnv(env.BRAIN_MAP_SECRET);
    if (secret) headers['x-brain-map-key'] = secret;
    return headers;
  }
  if (surface === 'clarification') {
    const dedicated = trimEnv(env.CLARIFICATION_QUEUE_API_SECRET);
    if (dedicated) {
      headers['x-clarification-queue-key'] = dedicated;
      return headers;
    }
  }
  const alignment = trimEnv(env.ALIGNMENT_CONTEXT_API_SECRET);
  if (alignment) headers['x-alignment-context-key'] = alignment;
  return headers;
}

/**
 * @param {object} options
 * @param {string} options.origin
 * @param {string} options.method
 * @param {string} options.pathname
 * @param {URLSearchParams} [options.query]
 * @param {unknown} [options.body]
 * @param {Record<string, string>} options.headers
 * @param {typeof fetch} [options.fetchImpl]
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [options.env]
 * @returns {Promise<{ ok: boolean, status: number, body: unknown, text: string }>}
 */
export async function requestOpenGrimoire({
  origin,
  method,
  pathname,
  query,
  body,
  headers,
  fetchImpl = fetch,
  env = process.env,
}) {
  const url = new URL(pathname, origin);
  if (query && [...query.keys()].length > 0) {
    url.search = query.toString();
  }

  /** @type {Record<string, string>} */
  const requestHeaders = { ...headers };
  /** @type {RequestInit} */
  const init = {
    method,
    headers: requestHeaders,
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  };
  if (body !== undefined) {
    requestHeaders['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetchImpl(url, init);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'request failed';
    return {
      ok: false,
      status: 0,
      body: { error: redactSecrets(message, env) },
      text: redactSecrets(message, env),
    };
  }

  const rawText = await response.text();
  const text = redactSecrets(rawText, env);
  let parsed = text;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  } else {
    parsed = null;
  }

  return {
    ok: response.ok,
    status: response.status,
    body: parsed,
    text,
  };
}
