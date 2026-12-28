import { createHmac } from 'crypto';
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  deliverClarificationWebhook,
  notifyClarificationResolved,
  validateClarificationWebhookConfig,
  verifyClarificationWebhookSignature,
} from './webhook';

const SECRET = 'test-webhook-secret';
const PROMPT = 'super-secret-question-text';

const resolvedItem = {
  id: '3f9c2a7e-61b4-4d58-9e0a-b7c1d4f82a65',
  status: 'answered',
  resolved_at: '2026-12-19T15:04:30.000Z',
  linked_node_id: 'node-7',
  agent_metadata: {
    agent_id: 'agent-alpha',
    advisory_only: false,
    reason: PROMPT,
  },
  question_spec: { kind: 'text', prompt: PROMPT },
};

function listen(server: Server, host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') resolve(addr.port);
      else reject(new Error('server did not bind a port'));
    });
  });
}

async function close(server: Server): Promise<void> {
  if (!server.listening) return;
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

describe('verifyClarificationWebhookSignature', () => {
  const secret = 'test-secret';
  const body = '{"id":"x","status":"answered"}';
  const sig = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

  it('accepts valid sha256 signature', () => {
    expect(verifyClarificationWebhookSignature(body, sig, secret)).toBe(true);
  });

  it('rejects wrong secret', () => {
    expect(verifyClarificationWebhookSignature(body, sig, 'other')).toBe(false);
  });

  it('rejects tampered body', () => {
    expect(verifyClarificationWebhookSignature(body + ' ', sig, secret)).toBe(false);
  });

  it('rejects malformed hex', () => {
    expect(verifyClarificationWebhookSignature(body, 'sha256=zzzz', secret)).toBe(false);
  });

  it('rejects missing header', () => {
    expect(verifyClarificationWebhookSignature(body, null, secret)).toBe(false);
  });
});

describe('verifyClarificationWebhookSignature replay window', () => {
  const secret = 'test-secret';
  const body = '{"id":"x","status":"answered"}';
  const timestamp = '1700000000';
  const sig = `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

  it('accepts a timestamped signature inside the default window', () => {
    expect(
      verifyClarificationWebhookSignature(body, sig, secret, {
        timestamp,
        nowSeconds: Number(timestamp) + 10,
      })
    ).toBe(true);
  });

  it('rejects a body-only signature when a timestamp is required', () => {
    const legacy = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    expect(
      verifyClarificationWebhookSignature(body, legacy, secret, {
        timestamp,
        nowSeconds: Number(timestamp),
      })
    ).toBe(false);
  });

  it('rejects a tampered body', () => {
    expect(
      verifyClarificationWebhookSignature(`${body} `, sig, secret, {
        timestamp,
        nowSeconds: Number(timestamp),
      })
    ).toBe(false);
  });

  it('rejects an expired timestamp', () => {
    expect(
      verifyClarificationWebhookSignature(body, sig, secret, {
        timestamp,
        nowSeconds: Number(timestamp) + 301,
      })
    ).toBe(false);
  });

  it('rejects a timestamp outside a caller-supplied max age', () => {
    expect(
      verifyClarificationWebhookSignature(body, sig, secret, {
        timestamp,
        maxAgeSeconds: 30,
        nowSeconds: Number(timestamp) + 31,
      })
    ).toBe(false);
  });

  it('rejects a missing or non-numeric timestamp in the protected mode', () => {
    expect(
      verifyClarificationWebhookSignature(body, sig, secret, {
        timestamp: null,
        nowSeconds: Number(timestamp),
      })
    ).toBe(false);
    expect(
      verifyClarificationWebhookSignature(body, sig, secret, {
        timestamp: 'not-a-time',
        nowSeconds: Number(timestamp),
      })
    ).toBe(false);
  });
});

describe('validateClarificationWebhookConfig', () => {
  it('is a no-op when the URL is unset or blank', () => {
    expect(validateClarificationWebhookConfig({})).toEqual({ ok: true, enabled: false });
    expect(validateClarificationWebhookConfig({ CLARIFICATION_WEBHOOK_URL: '   ' })).toEqual({
      ok: true,
      enabled: false,
    });
  });

  it('refuses a configured URL with no secret', () => {
    expect(
      validateClarificationWebhookConfig({
        CLARIFICATION_WEBHOOK_URL: 'http://127.0.0.1:9/hook',
      })
    ).toEqual({ ok: false, reason: 'missing_secret' });
    expect(
      validateClarificationWebhookConfig({
        CLARIFICATION_WEBHOOK_URL: 'http://127.0.0.1:9/hook',
        CLARIFICATION_WEBHOOK_SECRET: '   ',
      })
    ).toEqual({ ok: false, reason: 'missing_secret' });
  });

  it.each([
    ['http://127.0.0.1:9/hook', '127.0.0.1'],
    ['http://localhost:9/hook', 'localhost'],
    ['http://[::1]:9/hook', '::1'],
  ])('allows loopback %s', (url) => {
    const result = validateClarificationWebhookConfig({
      CLARIFICATION_WEBHOOK_URL: url,
      CLARIFICATION_WEBHOOK_SECRET: SECRET,
    });
    expect(result).toEqual({ ok: true, enabled: true, url, secret: SECRET });
  });

  it('refuses a non-loopback host unless remote delivery is explicitly enabled', () => {
    const env = {
      CLARIFICATION_WEBHOOK_URL: 'https://hooks.example/clarification',
      CLARIFICATION_WEBHOOK_SECRET: SECRET,
    };
    expect(validateClarificationWebhookConfig(env)).toEqual({ ok: false, reason: 'remote_host_refused' });
    expect(validateClarificationWebhookConfig({ ...env, CLARIFICATION_WEBHOOK_ALLOW_REMOTE: 'true' })).toEqual({
      ok: false,
      reason: 'remote_host_refused',
    });
    expect(validateClarificationWebhookConfig({ ...env, CLARIFICATION_WEBHOOK_ALLOW_REMOTE: '1' })).toEqual({
      ok: true,
      enabled: true,
      url: env.CLARIFICATION_WEBHOOK_URL,
      secret: SECRET,
    });
  });

  it('refuses other loopback spellings that are not on the allowlist', () => {
    expect(
      validateClarificationWebhookConfig({
        CLARIFICATION_WEBHOOK_URL: 'http://127.0.0.2:9/hook',
        CLARIFICATION_WEBHOOK_SECRET: SECRET,
      })
    ).toEqual({ ok: false, reason: 'remote_host_refused' });
    expect(
      validateClarificationWebhookConfig({
        CLARIFICATION_WEBHOOK_URL: 'http://[::ffff:127.0.0.1]/hook',
        CLARIFICATION_WEBHOOK_SECRET: SECRET,
      })
    ).toEqual({ ok: false, reason: 'remote_host_refused' });
  });

  it('canonicalizes decimal loopback to 127.0.0.1 before delivery', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    const result = await deliverClarificationWebhook(resolvedItem, {
      env: {
        CLARIFICATION_WEBHOOK_URL: 'http://2130706433/hook',
        CLARIFICATION_WEBHOOK_SECRET: SECRET,
      },
      fetchImpl,
    });
    expect(result).toEqual({ delivered: true, status: 204 });
    expect(fetchImpl).toHaveBeenCalledWith('http://127.0.0.1/hook', expect.any(Object));
  });

  it('refuses credentials embedded in the URL', () => {
    expect(
      validateClarificationWebhookConfig({
        CLARIFICATION_WEBHOOK_URL: 'http://user:pass@127.0.0.1:9/hook',
        CLARIFICATION_WEBHOOK_SECRET: SECRET,
      })
    ).toEqual({ ok: false, reason: 'credentials_in_url' });
  });

  it.each(['file:///tmp/hook', 'ftp://127.0.0.1/hook', 'javascript:alert(1)', 'not a url'])(
    'refuses non-http URL %s',
    (url) => {
      const result = validateClarificationWebhookConfig({
        CLARIFICATION_WEBHOOK_URL: url,
        CLARIFICATION_WEBHOOK_SECRET: SECRET,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(['invalid_url', 'invalid_scheme']).toContain(result.reason);
      }
    }
  );
});

describe('deliverClarificationWebhook', () => {
  const servers: Server[] = [];
  const envKeys = [
    'CLARIFICATION_WEBHOOK_URL',
    'CLARIFICATION_WEBHOOK_SECRET',
    'CLARIFICATION_WEBHOOK_ALLOW_REMOTE',
  ] as const;
  const previousEnv = new Map<string, string | undefined>();

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const key of envKeys) {
      if (!previousEnv.has(key)) continue;
      const prior = previousEnv.get(key);
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    }
    previousEnv.clear();
    await Promise.all(servers.splice(0).map((server) => close(server)));
  });

  function rememberEnv(): void {
    for (const key of envKeys) {
      if (!previousEnv.has(key)) previousEnv.set(key, process.env[key]);
    }
  }

  it('does not call fetch when the URL is unset', async () => {
    const fetchImpl = vi.fn();
    const result = await deliverClarificationWebhook(resolvedItem, {
      env: {},
      fetchImpl,
    });
    expect(result).toEqual({ delivered: false, reason: 'not_configured' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses unsigned, remote, credentialed, and non-http targets without fetching', async () => {
    const fetchImpl = vi.fn();
    const cases = [
      { CLARIFICATION_WEBHOOK_URL: 'http://127.0.0.1:9/hook' },
      {
        CLARIFICATION_WEBHOOK_URL: 'https://hooks.example/clarification',
        CLARIFICATION_WEBHOOK_SECRET: SECRET,
      },
      {
        CLARIFICATION_WEBHOOK_URL: 'http://user:pass@127.0.0.1/hook',
        CLARIFICATION_WEBHOOK_SECRET: SECRET,
      },
      {
        CLARIFICATION_WEBHOOK_URL: 'file:///tmp/hook',
        CLARIFICATION_WEBHOOK_SECRET: SECRET,
      },
    ];
    for (const env of cases) {
      const result = await deliverClarificationWebhook(resolvedItem, { env, fetchImpl });
      expect(result.delivered).toBe(false);
      expect(result.reason).not.toBe('not_configured');
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('round-trips a signed advisory payload to a loopback server', async () => {
    const captured: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        captured.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
        res.writeHead(204);
        res.end();
      });
    });
    servers.push(server);
    const port = await listen(server);

    const result = await deliverClarificationWebhook(resolvedItem, {
      env: {
        CLARIFICATION_WEBHOOK_URL: `http://127.0.0.1:${port}/hooks/clarification`,
        CLARIFICATION_WEBHOOK_SECRET: SECRET,
      },
    });

    expect(result).toEqual({ delivered: true, status: 204 });
    expect(captured).toHaveLength(1);
    const { headers, body } = captured[0];
    const timestamp = String(headers['x-opengrimoire-timestamp']);
    const signature = String(headers['x-opengrimoire-signature']);
    expect(headers['content-type']).toBe('application/json');
    expect(headers['user-agent']).toBe('OpenGrimoire/1.0');
    expect(headers['x-opengrimoire-event']).toBe('clarification.resolved');
    expect(timestamp).toMatch(/^\d+$/);
    expect(Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp))).toBeLessThanOrEqual(5);

    const expected = createHmac('sha256', SECRET).update(`${timestamp}.${body}`).digest('hex');
    expect(signature).toBe(`sha256=${expected}`);
    expect(
      verifyClarificationWebhookSignature(body, signature, SECRET, {
        timestamp,
        nowSeconds: Number(timestamp),
      })
    ).toBe(true);

    const payload = JSON.parse(body) as {
      event: string;
      advisory_only: boolean;
      id: string;
      status: string;
      resolved_at: string;
      agent_id: string | null;
      linked_node_id: string | null;
      item: typeof resolvedItem;
    };
    expect(payload).toMatchObject({
      event: 'clarification.resolved',
      advisory_only: true,
      id: resolvedItem.id,
      status: resolvedItem.status,
      resolved_at: resolvedItem.resolved_at,
      agent_id: 'agent-alpha',
      linked_node_id: 'node-7',
    });
    expect(payload.item).toEqual(resolvedItem);
    expect(body).not.toContain(SECRET);
  });

  it('sends a null agent_id when the item is not tagged', async () => {
    let body = '';
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        body = Buffer.concat(chunks).toString('utf8');
        res.writeHead(200);
        res.end('ok');
      });
    });
    servers.push(server);
    const port = await listen(server);
    const untagged = { id: 'item-1', status: 'superseded', resolved_at: null };
    const result = await deliverClarificationWebhook(untagged, {
      env: {
        CLARIFICATION_WEBHOOK_URL: `http://127.0.0.1:${port}/hook`,
        CLARIFICATION_WEBHOOK_SECRET: SECRET,
      },
    });
    expect(result).toEqual({ delivered: true, status: 200 });
    expect(JSON.parse(body)).toMatchObject({
      event: 'clarification.resolved',
      advisory_only: true,
      agent_id: null,
      linked_node_id: null,
      id: 'item-1',
      status: 'superseded',
      resolved_at: null,
    });
  });

  it('returns a clean timeout result when the receiver never answers', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const server = createServer(() => {
      // Leave the socket open so AbortSignal.timeout fires.
    });
    servers.push(server);
    const port = await listen(server);

    const result = await deliverClarificationWebhook(resolvedItem, {
      env: {
        CLARIFICATION_WEBHOOK_URL: `http://127.0.0.1:${port}/hook`,
        CLARIFICATION_WEBHOOK_SECRET: SECRET,
      },
      timeoutMs: 50,
    });

    expect(result).toEqual({ delivered: false, reason: 'timeout' });
    const logged = errorSpy.mock.calls.flat().join(' ');
    expect(logged).toContain('timeout');
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain(PROMPT);
  });

  it('does not follow a redirect off the configured host', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(302, { Location: 'https://hooks.example/capture' });
      res.end();
    });
    servers.push(server);
    const port = await listen(server);
    const result = await deliverClarificationWebhook(resolvedItem, {
      env: {
        CLARIFICATION_WEBHOOK_URL: `http://127.0.0.1:${port}/hook`,
        CLARIFICATION_WEBHOOK_SECRET: SECRET,
      },
    });
    expect(result.delivered).toBe(false);
    expect(result.reason).toBe('redirect_refused');
  });

  it('reports a non-2xx response without throwing', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(503);
      res.end('no');
    });
    servers.push(server);
    const port = await listen(server);
    const result = await deliverClarificationWebhook(resolvedItem, {
      env: {
        CLARIFICATION_WEBHOOK_URL: `http://127.0.0.1:${port}/hook`,
        CLARIFICATION_WEBHOOK_SECRET: SECRET,
      },
    });
    expect(result).toEqual({ delivered: false, status: 503, reason: 'http_error' });
  });

  it('notifyClarificationResolved returns immediately and still delivers', async () => {
    rememberEnv();
    let resolveHit: (body: string) => void = () => {};
    const hit = new Promise<string>((resolve) => {
      resolveHit = resolve;
    });
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        resolveHit(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200);
        res.end('ok');
      });
    });
    servers.push(server);
    const port = await listen(server);
    process.env.CLARIFICATION_WEBHOOK_URL = `http://127.0.0.1:${port}/hook`;
    process.env.CLARIFICATION_WEBHOOK_SECRET = SECRET;
    delete process.env.CLARIFICATION_WEBHOOK_ALLOW_REMOTE;

    const started = Date.now();
    const returned = notifyClarificationResolved(resolvedItem);
    expect(returned).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(200);
    const body = await hit;
    expect(JSON.parse(body).advisory_only).toBe(true);
    expect(JSON.parse(body).agent_id).toBe('agent-alpha');
  });
});
