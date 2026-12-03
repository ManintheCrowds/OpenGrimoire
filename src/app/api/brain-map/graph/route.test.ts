import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  logAccessDenied: vi.fn(),
  verifyAdminSessionToken: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: mocks.cookies, headers: async () => new Headers() }));
vi.mock('@/lib/auth/session', () => ({
  OPENGRIMOIRE_SESSION_COOKIE: 'opengrimoire_session',
  verifyAdminSessionToken: mocks.verifyAdminSessionToken,
}));
vi.mock('@/lib/observability/access-denial-log', () => ({ logAccessDenied: mocks.logAccessDenied }));

// Placeholder values only.
const KEY = 'placeholder-graph-key';
const WRONG = 'placeholder-wrong-key';
const URL_BASE = 'http://localhost/api/brain-map/graph';

describe('GET /api/brain-map/graph', () => {
  beforeEach(() => {
    mocks.cookies.mockResolvedValue({ get: () => undefined });
    mocks.verifyAdminSessionToken.mockResolvedValue(null);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('refuses to serve (503) when no key is configured', async () => {
    vi.stubEnv('BRAIN_MAP_SECRET', '');
    const res = await GET(new Request(URL_BASE));
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain('"nodes"');
  });

  it('no key -> 401 with no graph in the body', async () => {
    vi.stubEnv('BRAIN_MAP_SECRET', KEY);
    const res = await GET(new Request(URL_BASE));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
  });

  it('wrong key -> 401 and the body has no key echo', async () => {
    vi.stubEnv('BRAIN_MAP_SECRET', KEY);
    const res = await GET(new Request(URL_BASE, { headers: { 'x-brain-map-key': WRONG } }));
    expect(res.status).toBe(401);
    const text = await res.text();
    expect(text).not.toContain(WRONG);
    expect(text).not.toContain(KEY);
  });

  it('key in the query string is ignored -> 401', async () => {
    vi.stubEnv('BRAIN_MAP_SECRET', KEY);
    const res = await GET(new Request(`${URL_BASE}?x-brain-map-key=${KEY}&key=${KEY}`));
    expect(res.status).toBe(401);
  });

  it('correct key -> 200 with the graph, private cache control, and no key echo', async () => {
    vi.stubEnv('BRAIN_MAP_SECRET', KEY);
    const res = await GET(new Request(URL_BASE, { headers: { 'x-brain-map-key': KEY } }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toMatch(/^private\b/);
    expect(res.headers.get('cache-control')).not.toMatch(/public/);
    const text = await res.text();
    expect(JSON.parse(text)).toHaveProperty('nodes');
    expect(text).not.toContain(KEY);
  });
});
