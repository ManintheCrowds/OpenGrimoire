import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { middleware } from './middleware';

// Placeholder only; not a real credential.
const READ_KEY = 'placeholder-dashboard-read-key-7f3a';
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
const ALLOWED = new Set([
  'GET /api/brain-map/graph',
  'GET /api/brain-map/meta',
  'GET /api/team/v1/state',
  'GET /api/team/v1/graph',
  'GET /api/team/v1/history',
]);

const routeIndex = JSON.parse(
  readFileSync(path.join(__dirname, '..', 'docs', 'api', 'ROUTE_INDEX.json'), 'utf8'),
) as { routes: Array<{ path: string }> };
const apiPaths = routeIndex.routes.map((r) => r.path.replace(/:[A-Za-z]+/g, 'placeholder-id'));
const pagePaths = ['/', '/admin', '/admin/login', '/brain-map', '/visualization', '/operator-intake'];

function call(pathname: string, method: string, headers: Record<string, string> = {}) {
  return middleware(new NextRequest(`http://localhost${pathname}`, { method, headers }));
}

describe('middleware: dashboard read key allowlist', () => {
  it('passes the read key only for GET on the brain-map and team read routes', () => {
    for (const p of [...apiPaths, ...pagePaths]) {
      for (const method of METHODS) {
        const res = call(p, method, { 'x-dashboard-read-key': READ_KEY });
        const label = `${method} ${p}`;
        if (ALLOWED.has(label)) {
          expect(res.status, label).not.toBe(403);
          expect(res.headers.get('x-middleware-next'), label).toBe('1');
        } else {
          expect(res.status, label).toBe(403);
        }
      }
    }
  });

  it('refuses the header whatever its value (empty or wrong) outside the allowlist', async () => {
    for (const value of ['', 'placeholder-wrong-key']) {
      const res = call('/api/admin/activity', 'GET', { 'x-dashboard-read-key': value });
      expect(res.status).toBe(403);
      expect(await res.text()).not.toContain('placeholder-wrong-key');
    }
  });

  it('every /api/admin/* route is 403 with the read key, even with a session cookie', () => {
    const admin = apiPaths.filter((p) => p.startsWith('/api/admin/'));
    expect(admin.length).toBeGreaterThan(10);
    for (const p of admin) {
      for (const method of METHODS) {
        const res = call(p, method, {
          'x-dashboard-read-key': READ_KEY,
          cookie: 'opengrimoire_session=placeholder-session-token',
        });
        expect(res.status, `${method} ${p}`).toBe(403);
      }
    }
  });

  it('normalizes encoded paths before the allowlist check', () => {
    expect(call('/api/brain-map/%67raph', 'GET', { 'x-dashboard-read-key': READ_KEY }).status).not.toBe(403);
    expect(call('/api/admin/%61ctivity', 'GET', { 'x-dashboard-read-key': READ_KEY }).status).toBe(403);
  });

  it('POST /api/team/v1/status with the read key is 403, even with the write key', () => {
    const res = call('/api/team/v1/status', 'POST', {
      'x-dashboard-read-key': READ_KEY,
      'x-alignment-context-key': 'placeholder-alignment-key',
    });
    expect(res.status).toBe(403);
  });

  it('leaves requests without the header alone', () => {
    expect(call('/api/alignment-context', 'POST').status).not.toBe(403);
    expect(call('/api/admin/activity', 'GET').status).not.toBe(403);
  });
});
