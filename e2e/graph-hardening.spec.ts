import os from 'node:os';
import { test, expect } from '@playwright/test';
import {
  E2E_ALIGNMENT_CONTEXT_API_SECRET,
  E2E_BRAIN_MAP_SECRET,
  E2E_DASHBOARD_READ_KEY,
} from './helpers/e2e-secrets';

/**
 * Graph and collector surface hardening, against the real dev server (no route mocks).
 * Keys are the e2e placeholder secrets from e2e/helpers/e2e-secrets.ts.
 */
const WRONG = 'placeholder-wrong-key';

test.describe('brain-map routes require the key', () => {
  for (const path of ['/api/brain-map/graph', '/api/brain-map/meta']) {
    test(`${path}: no key -> 401`, async ({ request }) => {
      const res = await request.get(path);
      expect(res.status()).toBe(401);
    });

    test(`${path}: wrong key -> 401 with no key echo`, async ({ request }) => {
      const res = await request.get(path, { headers: { 'x-brain-map-key': WRONG } });
      expect(res.status()).toBe(401);
      const text = await res.text();
      expect(text).not.toContain(WRONG);
      expect(text).not.toContain(E2E_BRAIN_MAP_SECRET);
    });

    test(`${path}: key in the query string -> 401`, async ({ request }) => {
      const res = await request.get(`${path}?x-brain-map-key=${E2E_BRAIN_MAP_SECRET}`);
      expect(res.status()).toBe(401);
    });
  }

  test('graph: correct key -> 200, private cache control', async ({ request }) => {
    const res = await request.get('/api/brain-map/graph', {
      headers: { 'x-brain-map-key': E2E_BRAIN_MAP_SECRET },
    });
    expect(res.status()).toBe(200);
    expect(res.headers()['cache-control']).toMatch(/^private/);
    expect(await res.json()).toHaveProperty('nodes');
  });

  test('static graph JSON stays blocked', async ({ request }) => {
    expect((await request.get('/brain-map-graph.json')).status()).toBe(404);
  });
});

test.describe('alignment (collector) routes require the key', () => {
  test('no key -> 401, wrong key -> 401, query-string key -> 401', async ({ request }) => {
    expect((await request.get('/api/alignment-context')).status()).toBe(401);
    expect(
      (await request.get('/api/alignment-context', { headers: { 'x-alignment-context-key': WRONG } })).status(),
    ).toBe(401);
    expect(
      (await request.get(`/api/alignment-context?x-alignment-context-key=${E2E_ALIGNMENT_CONTEXT_API_SECRET}`)).status(),
    ).toBe(401);
  });

  test('correct key -> 200', async ({ request }) => {
    const res = await request.get('/api/alignment-context?limit=1', {
      headers: { 'x-alignment-context-key': E2E_ALIGNMENT_CONTEXT_API_SECRET },
    });
    expect(res.status()).toBe(200);
  });
});

test('the server does not listen on a non-loopback address', async ({ baseURL }) => {
  const port = new URL(baseURL ?? 'http://localhost:3001').port || '3001';
  const external = Object.values(os.networkInterfaces())
    .flat()
    .find((i) => i && i.family === 'IPv4' && !i.internal);
  test.skip(!external, 'no non-loopback IPv4 interface on this machine');

  const attempt = fetch(`http://${external!.address}:${port}/api/capabilities`, {
    signal: AbortSignal.timeout(3000),
  });
  await expect(attempt).rejects.toThrow();
});

test.describe('dashboard read key (real server, middleware + handlers)', () => {
  for (const path of ['/api/brain-map/graph', '/api/brain-map/meta']) {
    test(`${path}: GET with the read key -> 200, private`, async ({ request }) => {
      const res = await request.get(path, { headers: { 'x-dashboard-read-key': E2E_DASHBOARD_READ_KEY } });
      expect(res.status()).toBe(200);
      expect(res.headers()['cache-control']).toMatch(/^private/);
    });

    test(`${path}: wrong read key -> 401 even with the brain-map key`, async ({ request }) => {
      const res = await request.get(path, {
        headers: { 'x-dashboard-read-key': WRONG, 'x-brain-map-key': E2E_BRAIN_MAP_SECRET },
      });
      expect(res.status()).toBe(401);
      expect(await res.text()).not.toContain(WRONG);
    });
  }

  test('meta never returns an absolute path', async ({ request }) => {
    const res = await request.get('/api/brain-map/meta', {
      headers: { 'x-dashboard-read-key': E2E_DASHBOARD_READ_KEY },
    });
    const text = await res.text();
    expect(text).not.toContain(process.cwd());
    expect(text).not.toMatch(/"\/(home|Users|root|workspace)\//);
  });

  test('read key on writes, alignment and admin routes -> 403', async ({ request }) => {
    const h = { 'x-dashboard-read-key': E2E_DASHBOARD_READ_KEY };
    const cases: Array<[string, string]> = [
      ['POST', '/api/alignment-context'],
      ['GET', '/api/alignment-context'],
      ['POST', '/api/harness-profiles/select'],
      ['POST', '/api/survey'],
      ['POST', '/api/auth/login'],
      ['GET', '/api/admin/activity'],
      ['PUT', '/api/admin/brain-map/sources'],
      ['POST', '/api/brain-map/graph'],
    ];
    for (const [method, path] of cases) {
      const res = await request.fetch(path, {
        method,
        headers: { ...h, 'x-alignment-context-key': E2E_ALIGNMENT_CONTEXT_API_SECRET },
        data: method === 'GET' ? undefined : {},
      });
      expect(res.status(), `${method} ${path}`).toBe(403);
      expect(await res.text()).not.toContain(E2E_DASHBOARD_READ_KEY);
    }
  });
});

test.describe('dashboard read key on the team routes', () => {
  for (const path of ['/api/team/v1/state', '/api/team/v1/graph', '/api/team/v1/history']) {
    test(`${path}: GET with the read key -> 200, private`, async ({ request }) => {
      const res = await request.get(path, { headers: { 'x-dashboard-read-key': E2E_DASHBOARD_READ_KEY } });
      expect(res.status()).toBe(200);
      expect(res.headers()['cache-control']).toMatch(/^private/);
    });
  }

  test('POST /api/team/v1/status with the read key -> 403, even with the write key', async ({ request }) => {
    const res = await request.post('/api/team/v1/status', {
      headers: {
        'x-dashboard-read-key': E2E_DASHBOARD_READ_KEY,
        'x-alignment-context-key': E2E_ALIGNMENT_CONTEXT_API_SECRET,
      },
      data: { agent_id: 'agent-alpha', name: 'agent-alpha', topic: 'topic-one', state: 'working' },
    });
    expect(res.status()).toBe(403);
  });
});
