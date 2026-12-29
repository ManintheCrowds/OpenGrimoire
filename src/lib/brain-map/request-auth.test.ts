import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authorizeBrainMapRequest } from './request-auth';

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

// Placeholder values only; none of these is a real credential.
const KEY = 'placeholder-graph-key';
const WRONG = 'placeholder-wrong-key';

const req = (headers: Record<string, string> = {}, url = 'http://localhost/api/brain-map/graph') =>
  new Request(url, { headers });

describe('authorizeBrainMapRequest', () => {
  beforeEach(() => {
    mocks.cookies.mockResolvedValue({ get: () => undefined });
    mocks.verifyAdminSessionToken.mockResolvedValue(null);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it.each(['production', 'development', 'test'])(
    'fails closed with 503 when BRAIN_MAP_SECRET is unset (NODE_ENV=%s)',
    async (nodeEnv) => {
      vi.stubEnv('NODE_ENV', nodeEnv);
      vi.stubEnv('BRAIN_MAP_SECRET', '');
      const result = await authorizeBrainMapRequest(req());
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.response.status).toBe(503);
        expect((await result.response.json()).error).toMatch(/BRAIN_MAP_SECRET/);
      }
      expect(mocks.logAccessDenied).toHaveBeenCalledWith(
        expect.objectContaining({ gate: 'brain_map', reason: 'misconfigured', status: 503 }),
      );
    },
  );

  it('treats a whitespace-only secret as unset', async () => {
    vi.stubEnv('BRAIN_MAP_SECRET', '   ');
    const result = await authorizeBrainMapRequest(req({ 'x-brain-map-key': '   ' }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(503);
  });

  it('does not let an operator session bypass a missing key (still fail closed)', async () => {
    vi.stubEnv('BRAIN_MAP_SECRET', '');
    mocks.cookies.mockResolvedValue({ get: () => ({ value: 'session' }) });
    mocks.verifyAdminSessionToken.mockResolvedValue({ sub: 'operator' });
    const result = await authorizeBrainMapRequest(req());
    expect(result.ok).toBe(false);
  });

  it('with a secret: no key -> 401', async () => {
    vi.stubEnv('BRAIN_MAP_SECRET', KEY);
    const result = await authorizeBrainMapRequest(req());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(401);
  });

  it('with a secret: wrong key -> 401, and the body never echoes either key', async () => {
    vi.stubEnv('BRAIN_MAP_SECRET', KEY);
    const result = await authorizeBrainMapRequest(req({ 'x-brain-map-key': WRONG }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
      const text = await result.response.text();
      expect(text).not.toContain(WRONG);
      expect(text).not.toContain(KEY);
    }
  });

  it('with a secret: correct key -> ok', async () => {
    vi.stubEnv('BRAIN_MAP_SECRET', KEY);
    expect((await authorizeBrainMapRequest(req({ 'x-brain-map-key': KEY }))).ok).toBe(true);
  });

  it('ignores a correct key supplied in the query string', async () => {
    vi.stubEnv('BRAIN_MAP_SECRET', KEY);
    const url = `http://localhost/api/brain-map/graph?x-brain-map-key=${KEY}&key=${KEY}&secret=${KEY}`;
    const result = await authorizeBrainMapRequest(req({}, url));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(401);
  });

  it('with a secret: a valid operator session is accepted without the key (browser UI)', async () => {
    vi.stubEnv('BRAIN_MAP_SECRET', KEY);
    mocks.cookies.mockResolvedValue({ get: () => ({ value: 'session' }) });
    mocks.verifyAdminSessionToken.mockResolvedValue({ sub: 'operator' });
    expect((await authorizeBrainMapRequest(req())).ok).toBe(true);
  });
});
