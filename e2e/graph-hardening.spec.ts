import os from 'node:os';
import { test, expect } from '@playwright/test';
import { E2E_ALIGNMENT_CONTEXT_API_SECRET, E2E_BRAIN_MAP_SECRET } from './helpers/e2e-secrets';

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
