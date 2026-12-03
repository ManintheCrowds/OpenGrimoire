import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Placeholder values only; none of these is a real credential.
const READ_KEY = 'placeholder-dashboard-read-key-7f3a';
const WRONG_READ_KEY = 'placeholder-dashboard-read-key-0000';
const BRAIN_KEY = 'placeholder-graph-key';
const ALIGN_KEY = 'placeholder-alignment-key';
const PROBE_INGEST_KEY = 'placeholder-probe-ingest-key';
const PROBE_ADMIN_KEY = 'placeholder-probe-admin-key';

const mocks = vi.hoisted(() => ({
  cookieValue: undefined as string | undefined,
  requestHeaders: new Headers(),
  verifyAdminSessionToken: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === 'opengrimoire_session' && mocks.cookieValue ? { value: mocks.cookieValue } : undefined,
  }),
  headers: async () => mocks.requestHeaders,
}));
vi.mock('@/lib/auth/session', () => ({
  OPENGRIMOIRE_SESSION_COOKIE: 'opengrimoire_session',
  verifyAdminSessionToken: mocks.verifyAdminSessionToken,
}));

import { authorizeBrainMapRequest } from '@/lib/brain-map/request-auth';
import { checkAlignmentContextApiGate, checkAlignmentOrAdminSession } from '@/lib/alignment-context/api-auth';
import { requireOpenGrimoireAdminRoute } from '@/lib/alignment-context/admin-auth';
import { checkClarificationApiGate } from '@/lib/clarification/clarification-api-auth';
import { checkSurveyReadGate } from '@/lib/survey/survey-read-gate';
import { requireOperatorProbeIngestOrAdminSession } from '@/lib/operator-observability/ingest-auth';
import { requireOperatorProbeAdminRoute } from '@/lib/operator-observability/admin-probe-auth';

const ORIGIN = 'http://localhost';
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;

/** Build a request and make next/headers see the same headers (as it does inside Next). */
function req(pathname: string, method: string, headers: Record<string, string>): Request {
  const h = new Headers(headers);
  mocks.requestHeaders = h;
  const init: RequestInit = { method, headers: h };
  if (!['GET', 'HEAD'].includes(method)) init.body = '{}';
  return new Request(`${ORIGIN}${pathname}`, init);
}

function withSession(valid: boolean) {
  mocks.cookieValue = valid ? 'placeholder-session-token' : undefined;
}

beforeAll(() => {
  vi.stubEnv('OPENGRIMOIRE_DB_PATH', path.join(mkdtempSync(path.join(tmpdir(), 'og-readkey-')), 'og.db'));
});

beforeEach(() => {
  vi.stubEnv('OPENGRIMOIRE_DASHBOARD_READ_KEY', READ_KEY);
  vi.stubEnv('BRAIN_MAP_SECRET', BRAIN_KEY);
  vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', ALIGN_KEY);
  vi.stubEnv('OPERATOR_PROBE_INGEST_SECRET', PROBE_INGEST_KEY);
  vi.stubEnv('OPERATOR_PROBE_ADMIN_SECRET', PROBE_ADMIN_KEY);
  withSession(false);
  mocks.verifyAdminSessionToken.mockReset();
  mocks.verifyAdminSessionToken.mockImplementation(async (token?: string) =>
    token ? { sub: 'operator' } : null,
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.stubEnv('OPENGRIMOIRE_DB_PATH', process.env.OPENGRIMOIRE_DB_PATH ?? '');
});

describe('dashboard read key on the brain-map read routes', () => {
  for (const route of ['/api/brain-map/graph', '/api/brain-map/meta']) {
    it(`GET ${route} accepts the read key on its own`, async () => {
      const result = await authorizeBrainMapRequest(req(route, 'GET', { 'x-dashboard-read-key': READ_KEY }));
      expect(result.ok).toBe(true);
    });

    for (const method of METHODS.filter((m) => m !== 'GET')) {
      it(`${method} ${route} with the read key is 403`, async () => {
        const result = await authorizeBrainMapRequest(req(route, method, { 'x-dashboard-read-key': READ_KEY }));
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.response.status).toBe(403);
      });
    }

    it(`GET ${route} still accepts x-brain-map-key and the session without a read key`, async () => {
      expect((await authorizeBrainMapRequest(req(route, 'GET', { 'x-brain-map-key': BRAIN_KEY }))).ok).toBe(true);
      withSession(true);
      expect((await authorizeBrainMapRequest(req(route, 'GET', {}))).ok).toBe(true);
    });
  }

  it('an unset OPENGRIMOIRE_DASHBOARD_READ_KEY accepts nothing (401)', async () => {
    vi.stubEnv('OPENGRIMOIRE_DASHBOARD_READ_KEY', '');
    for (const value of ['', ' ', READ_KEY]) {
      const result = await authorizeBrainMapRequest(
        req('/api/brain-map/graph', 'GET', { 'x-dashboard-read-key': value }),
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.response.status).toBe(401);
    }
  });
});

describe('steering (1): the read key gets 403 on every write route, including alignment routes', () => {
  const writes: Array<[string, string, () => Promise<{ POST?: unknown; PUT?: unknown }>]> = [
    ['/api/alignment-context', 'POST', () => import('@/app/api/alignment-context/route')],
    ['/api/clarification-requests', 'POST', () => import('@/app/api/clarification-requests/route')],
    ['/api/harness-profiles/select', 'POST', () => import('@/app/api/harness-profiles/select/route')],
    ['/api/study/decks', 'POST', () => import('@/app/api/study/decks/route')],
    ['/api/operator-probes/ingest', 'POST', () => import('@/app/api/operator-probes/ingest/route')],
    ['/api/admin/alignment-context', 'POST', () => import('@/app/api/admin/alignment-context/route')],
    ['/api/admin/brain-map/sources', 'PUT', () => import('@/app/api/admin/brain-map/sources/route')],
  ];

  it('each write handler answers 403 even when the request also carries every valid credential', async () => {
    withSession(true);
    for (const [route, method, load] of writes) {
      const mod = (await load()) as Record<string, (r: Request) => Promise<Response>>;
      const res = await mod[method](
        req(route, method, {
          'content-type': 'application/json',
          'x-dashboard-read-key': READ_KEY,
          'x-alignment-context-key': ALIGN_KEY,
          'x-operator-probe-ingest-key': PROBE_INGEST_KEY,
        }),
      );
      expect(res.status, `${method} ${route}`).toBe(403);
    }
  });

  it('the alignment, clarification and probe gates refuse it before checking their own secret', async () => {
    const headers = { 'x-dashboard-read-key': READ_KEY, 'x-alignment-context-key': ALIGN_KEY };
    const gates: Array<() => Promise<{ ok: boolean; response?: Response }> | { ok: boolean; response?: Response }> = [
      () => checkAlignmentContextApiGate(req('/api/alignment-context', 'POST', headers)),
      () => checkAlignmentOrAdminSession(req('/api/study/decks', 'POST', headers)),
      () => checkClarificationApiGate(req('/api/clarification-requests', 'POST', headers)),
      () =>
        requireOperatorProbeIngestOrAdminSession(
          req('/api/operator-probes/ingest', 'POST', { ...headers, 'x-operator-probe-ingest-key': PROBE_INGEST_KEY }),
        ),
    ];
    for (const gate of gates) {
      const result = await gate();
      expect(result.ok).toBe(false);
      expect(result.response?.status).toBe(403);
    }
  });
});

describe('steering (2): the read key never counts as an operator session or admin access', () => {
  it('read key alone is not a session: admin gates do not open (403)', async () => {
    withSession(false);
    req('/api/admin/activity', 'GET', { 'x-dashboard-read-key': READ_KEY });
    const result = await requireOpenGrimoireAdminRoute();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(403);
    expect(mocks.verifyAdminSessionToken).not.toHaveBeenCalled();
  });

  it('read key plus a valid session is still refused on admin and session-gated routes (403)', async () => {
    withSession(true);
    req('/api/admin/brain-map/sources', 'GET', { 'x-dashboard-read-key': READ_KEY });
    const admin = await requireOpenGrimoireAdminRoute();
    expect(admin.ok).toBe(false);
    if (!admin.ok) expect(admin.response.status).toBe(403);

    const probeAdmin = await requireOperatorProbeAdminRoute(
      req('/api/admin/operator-probes', 'GET', {
        'x-dashboard-read-key': READ_KEY,
        'x-operator-probe-admin-key': PROBE_ADMIN_KEY,
      }),
    );
    expect(probeAdmin.ok).toBe(false);
    if (!probeAdmin.ok) expect(probeAdmin.response.status).toBe(403);

    vi.stubEnv('NODE_ENV', 'production');
    const survey = await checkSurveyReadGate(
      req('/api/survey/visualization', 'GET', { 'x-dashboard-read-key': READ_KEY }),
    );
    expect(survey.ok).toBe(false);
    if (!survey.ok) expect(survey.response.status).toBe(403);

    const study = await checkAlignmentOrAdminSession(
      req('/api/intent-ledger', 'GET', { 'x-dashboard-read-key': READ_KEY }),
    );
    expect(study.ok).toBe(false);
    if (!study.ok) expect(study.response.status).toBe(403);

    req('/api/admin/brain-map/sources', 'GET', { 'x-dashboard-read-key': READ_KEY });
    const res = await (await import('@/app/api/admin/brain-map/sources/route')).GET();
    expect(res.status).toBe(403);
  });
});

describe('steering (3): a wrong read key gets 401', () => {
  it('on both read routes, and neither a valid session nor x-brain-map-key rescues it', async () => {
    withSession(true);
    for (const route of ['/api/brain-map/graph', '/api/brain-map/meta']) {
      for (const extra of [{}, { 'x-brain-map-key': BRAIN_KEY }] as Array<Record<string, string>>) {
        const result = await authorizeBrainMapRequest(
          req(route, 'GET', { 'x-dashboard-read-key': WRONG_READ_KEY, ...extra }),
        );
        expect(result.ok, route).toBe(false);
        if (!result.ok) expect(result.response.status, route).toBe(401);
      }
    }
  });
});

describe('steering (4): the read key never appears in URLs, logs or error bodies', () => {
  it('is not read from the query string, and never echoed in logs, bodies or headers', async () => {
    const logged: string[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      });
    }

    // A key in the URL is ignored: no header, no session -> 401.
    for (const param of ['x-dashboard-read-key', 'dashboard_read_key', 'readKey', 'key']) {
      const result = await authorizeBrainMapRequest(
        req(`/api/brain-map/graph?${param}=${encodeURIComponent(READ_KEY)}`, 'GET', {}),
      );
      expect(result.ok, param).toBe(false);
      if (!result.ok) expect(result.response.status, param).toBe(401);
    }

    const responses: Response[] = [];
    for (const key of [READ_KEY, WRONG_READ_KEY]) {
      for (const method of ['GET', 'POST'] as const) {
        const r = await authorizeBrainMapRequest(req('/api/brain-map/meta', method, { 'x-dashboard-read-key': key }));
        if (!r.ok) responses.push(r.response);
      }
      const a = checkAlignmentContextApiGate(req('/api/alignment-context', 'POST', { 'x-dashboard-read-key': key }));
      if (!a.ok) responses.push(a.response);
      req('/api/admin/activity', 'GET', { 'x-dashboard-read-key': key });
      const admin = await requireOpenGrimoireAdminRoute();
      if (!admin.ok) responses.push(admin.response);
    }
    expect(responses.length).toBeGreaterThanOrEqual(5);
    expect(logged.length).toBeGreaterThan(0);

    for (const res of responses) {
      const text = await res.text();
      const headerDump = JSON.stringify(Array.from(res.headers as unknown as Iterable<[string, string]>));
      for (const secret of [READ_KEY, WRONG_READ_KEY]) {
        expect(text).not.toContain(secret);
        expect(headerDump).not.toContain(secret);
      }
      expect(res.headers.get('location')).toBeNull();
    }
    for (const line of logged) {
      expect(line).not.toContain(READ_KEY);
      expect(line).not.toContain(WRONG_READ_KEY);
      expect(line).not.toContain('x-dashboard-read-key=');
    }
  });
});
