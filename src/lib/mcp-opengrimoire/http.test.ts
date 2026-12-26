import { describe, expect, it, vi } from 'vitest';
import {
  ALLOW_REMOTE_ENV,
  DEFAULT_BASE_URL,
  authHeadersFor,
  redactSecrets,
  requestOpenGrimoire,
  validateBaseUrl,
  validatePathId,
} from '../../../scripts/mcp-opengrimoire/http.mjs';

const ALIGNMENT_SECRET = 'placeholder-alignment-secret';
const BRAIN_SECRET = 'placeholder-brain-map-secret';
const CLARIFICATION_SECRET = 'placeholder-clarification-secret';

describe('validateBaseUrl loopback guard', () => {
  it('defaults to http://127.0.0.1:3001', () => {
    expect(DEFAULT_BASE_URL).toBe('http://127.0.0.1:3001');
    expect(validateBaseUrl(undefined, {})).toEqual({
      ok: true,
      origin: 'http://127.0.0.1:3001',
      href: 'http://127.0.0.1:3001/',
    });
  });

  it.each(['http://127.0.0.1:3001', 'http://localhost:3001', 'http://[::1]:3001'])(
    'accepts loopback %s',
    (url) => {
      const result = validateBaseUrl(url, {});
      expect(result.ok).toBe(true);
    }
  );

  it.each([
    'http://example.invalid:3001',
    'https://hooks.example/og',
    'http://127.0.0.2:3001',
    'http://0.0.0.0:3001',
    'http://192.0.2.10:3001',
  ])('refuses remote URL %s by default', (url) => {
    expect(validateBaseUrl(url, {})).toEqual({ ok: false, reason: 'remote_host_refused' });
  });

  it('allows a remote host only when OPENGRIMOIRE_MCP_ALLOW_REMOTE=1', () => {
    const url = 'https://og.example:3001';
    expect(validateBaseUrl(url, { [ALLOW_REMOTE_ENV]: 'true' })).toEqual({
      ok: false,
      reason: 'remote_host_refused',
    });
    expect(validateBaseUrl(url, { [ALLOW_REMOTE_ENV]: '1' })).toMatchObject({
      ok: true,
      origin: 'https://og.example:3001',
    });
  });

  it.each([
    'http://user:pass@127.0.0.1:3001',
    'http://user@localhost:3001',
    'https://user:pass@og.example:3001',
  ])('always refuses credentialed URL %s', (url) => {
    expect(validateBaseUrl(url, {})).toEqual({ ok: false, reason: 'credentials_in_url' });
    expect(validateBaseUrl(url, { [ALLOW_REMOTE_ENV]: '1' })).toEqual({
      ok: false,
      reason: 'credentials_in_url',
    });
  });
});

describe('validatePathId', () => {
  it('accepts a UUID and URL-encodes it', () => {
    const id = '3f9c2a7e-61b4-4d58-9e0a-b7c1d4f82a65';
    expect(validatePathId(id)).toEqual({ ok: true, id, encoded: encodeURIComponent(id) });
  });

  it.each(['', '   ', 'a b', 'foo/bar', 'foo\\bar', '..', 'foo..bar', 'id?x=1', 'id#frag'])(
    'rejects path traversal or query injection %j',
    (id) => {
      expect(validatePathId(id).ok).toBe(false);
    }
  );
});

describe('auth header pass-through and secret redaction', () => {
  it('sends alignment, clarification, and brain-map headers from env', () => {
    const env = {
      ALIGNMENT_CONTEXT_API_SECRET: ALIGNMENT_SECRET,
      BRAIN_MAP_SECRET: BRAIN_SECRET,
    };
    expect(authHeadersFor('alignment', env)['x-alignment-context-key']).toBe(ALIGNMENT_SECRET);
    expect(authHeadersFor('clarification', env)['x-alignment-context-key']).toBe(ALIGNMENT_SECRET);
    expect(authHeadersFor('brain-map', env)['x-brain-map-key']).toBe(BRAIN_SECRET);
  });

  it('uses the dedicated clarification header when that secret is set', () => {
    const headers = authHeadersFor('clarification', {
      ALIGNMENT_CONTEXT_API_SECRET: ALIGNMENT_SECRET,
      CLARIFICATION_QUEUE_API_SECRET: CLARIFICATION_SECRET,
    });
    expect(headers['x-clarification-queue-key']).toBe(CLARIFICATION_SECRET);
    expect(headers['x-alignment-context-key']).toBeUndefined();
  });

  it('redacts secrets from HTTP error bodies', async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(JSON.stringify({ error: 'Unauthorized', leaked: ALIGNMENT_SECRET }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    });

    const result = await requestOpenGrimoire({
      origin: 'http://127.0.0.1:9',
      method: 'GET',
      pathname: '/api/alignment-context',
      headers: authHeadersFor('alignment', { ALIGNMENT_CONTEXT_API_SECRET: ALIGNMENT_SECRET }),
      fetchImpl,
      env: { ALIGNMENT_CONTEXT_API_SECRET: ALIGNMENT_SECRET },
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe(401);
    expect(JSON.stringify(result)).not.toContain(ALIGNMENT_SECRET);
    expect(redactSecrets(`prefix ${ALIGNMENT_SECRET} suffix`, { ALIGNMENT_CONTEXT_API_SECRET: ALIGNMENT_SECRET })).toBe(
      'prefix [redacted] suffix'
    );
    expect(fetchImpl).toHaveBeenCalledOnce();
    const firstCall = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(firstCall[0])).toBe('http://127.0.0.1:9/api/alignment-context');
    expect((firstCall[1].headers as Record<string, string>)['x-alignment-context-key']).toBe(ALIGNMENT_SECRET);
  });
});
