import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  E2E_BRAIN_MAP_SECRET,
  E2E_DASHBOARD_READ_KEY,
  e2eOpenGrimoireAdminPassword,
} from './helpers/e2e-secrets';

/** Send the path unchanged so the client does not normalize encoded or dot segments. */
function raw(
  baseURL: string,
  requestPath: string,
  method = 'GET',
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string; location?: string }> {
  return new Promise((resolve, reject) => {
    const base = new URL(baseURL);
    const transport = base.protocol === 'https:' ? https : http;
    const req = transport.request(
      { hostname: base.hostname, port: base.port, path: requestPath, method, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            location: res.headers.location,
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const STATIC_PATHS = [
  '/brain-map-graph.json',
  '/brain-map-graph.local.json',
  '/brain-map-graph.json.bak',
  '/brain-map-graph.json?__nextLocale=xx',
  '/brain-map-graph.local.json?__nextLocale=a/b',
  '/xx/brain-map-graph.json',
  '/a/b/brain-map-graph.local.json',
  '/%62rain-map-graph.json',
  '/xx/%2562rain-map-graph%252Ejson',
  '/xx%2Fbrain-map-graph.json',
  '//brain-map-graph.json',
  '/foo/./brain-map-graph.json',
  '/_next/static/../../brain-map-graph.json',
  '/favicon.ico/../brain-map-graph.local.json',
  '/BRAIN-MAP-GRAPH.JSON',
  '/server-data/brain-map/brain-map-graph.json',
  '/server-data/brain-map/brain-map-graph.local.json',
  '/_next/static/server-data/brain-map/brain-map-graph.json',
];

test.describe('brain-map graph is available only through the authenticated API', () => {
  test('static and relocated paths do not return graph data', async ({ baseURL }) => {
    for (const requestPath of STATIC_PATHS) {
      for (const method of ['GET', 'HEAD']) {
        let res = await raw(baseURL!, requestPath, method);
        expect(res.body, `${method} ${requestPath}`).not.toContain('"nodes"');
        // Next.js normalizes duplicate slashes with a redirect.
        if (res.status === 308) {
          const target = new URL(res.location ?? '', baseURL!);
          expect(target.origin).toBe(new URL(baseURL!).origin);
          res = await raw(baseURL!, target.pathname + target.search, method);
        }
        expect(res.status, `${method} ${requestPath}`).toBe(404);
        expect(res.body, `${method} ${requestPath}`).not.toContain('"nodes"');
      }
    }
  });

  test('unauthenticated API requests, including locale variants, return no graph', async ({ baseURL }) => {
    for (const requestPath of [
      '/api/brain-map/graph',
      '/api/brain-map/graph?chunkSize=1',
      '/api/brain-map/graph?__nextLocale=xx',
      '/api/brain-map/graph?__nextLocale=a/b',
      '/xx/api/brain-map/graph',
      '/api/brain-map/meta',
    ]) {
      for (const method of ['GET', 'HEAD']) {
        const res = await raw(baseURL!, requestPath, method);
        expect([401, 404], `${method} ${requestPath}`).toContain(res.status);
        expect(res.body, `${method} ${requestPath}`).not.toContain('"nodes"');
      }
    }
    const direct = await raw(baseURL!, '/api/brain-map/graph');
    expect(direct.status).toBe(401);
  });

  test('authenticated keys and operator session receive the stored graph', async ({ request }) => {
    const local = path.join(process.cwd(), 'server-data', 'brain-map', 'brain-map-graph.local.json');
    const file = fs.existsSync(local)
      ? local
      : path.join(process.cwd(), 'server-data', 'brain-map', 'brain-map-graph.json');
    const expected = JSON.parse(fs.readFileSync(file, 'utf8'));

    const headerCases: Array<Record<string, string>> = [
      { 'x-brain-map-key': E2E_BRAIN_MAP_SECRET },
      { 'x-dashboard-read-key': E2E_DASHBOARD_READ_KEY },
    ];
    for (const headers of headerCases) {
      const res = await request.get('/api/brain-map/graph', { headers });
      expect(res.status()).toBe(200);
      expect(await res.json()).toEqual(expected);
      expect(res.headers()['cache-control']).toMatch(/^private/);
    }

    const login = await request.post('/api/auth/login', {
      data: { password: e2eOpenGrimoireAdminPassword() },
    });
    expect(login.status()).toBe(200);
    const cookie = (login.headers()['set-cookie'] ?? '').split(';')[0];
    expect(cookie).toContain('opengrimoire_session=');
    const session = await request.get('/api/brain-map/graph', { headers: { cookie } });
    expect(session.status()).toBe(200);
    expect(await session.json()).toEqual(expected);

    const meta = await request.get('/api/brain-map/meta', { headers: { cookie } });
    expect(meta.status()).toBe(200);
    expect((await meta.json()).graph.dir).toBe('server-data/brain-map');
  });

  test('unrelated public assets remain available', async ({ request }) => {
    const res = await request.get('/sprites/opengrimoire-agent/animation.json');
    expect(res.status()).toBe(200);
  });
});
