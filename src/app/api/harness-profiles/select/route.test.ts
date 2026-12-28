import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  verifyAdminSessionToken: vi.fn(),
  listHarnessProfiles: vi.fn(),
  getHarnessProfileById: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: mocks.cookies, headers: async () => new Headers() }));
vi.mock('@/lib/auth/session', () => ({
  OPENGRIMOIRE_SESSION_COOKIE: 'opengrimoire_session',
  verifyAdminSessionToken: mocks.verifyAdminSessionToken,
}));
vi.mock('@/lib/storage/repositories/harness-profiles', () => ({
  listHarnessProfiles: mocks.listHarnessProfiles,
  getHarnessProfileById: mocks.getHarnessProfileById,
}));

import { GET, POST } from './route';

// Placeholder values only.
const KEY = 'placeholder-alignment-key';
const URL = 'http://localhost/api/harness-profiles/select';
const PROFILE_ID = '11111111-1111-4111-8111-111111111111';
const profile = { id: PROFILE_ID, name: 'profile-one', purpose: 'topic-one', is_default: true };

function post(headers: Record<string, string> = {}) {
  return new Request(URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ harness_profile_id: PROFILE_ID }),
  });
}

describe('/api/harness-profiles/select', () => {
  beforeEach(() => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', KEY);
    mocks.cookies.mockResolvedValue({ get: () => undefined });
    mocks.verifyAdminSessionToken.mockResolvedValue(null);
    mocks.listHarnessProfiles.mockReturnValue([profile]);
    mocks.getHarnessProfileById.mockReturnValue(profile);
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('GET and POST return 401 anonymously and serve nothing', async () => {
    const g = await GET(new Request(URL));
    expect(g.status).toBe(401);
    expect(await g.text()).not.toContain('profile-one');
    const p = await POST(post());
    expect(p.status).toBe(401);
    expect(mocks.listHarnessProfiles).not.toHaveBeenCalled();
    expect(mocks.getHarnessProfileById).not.toHaveBeenCalled();
  });

  it('GET and POST return 401 with a wrong key', async () => {
    expect((await GET(new Request(URL, { headers: { 'x-alignment-context-key': 'placeholder-wrong' } }))).status).toBe(401);
    expect((await POST(post({ 'x-alignment-context-key': 'placeholder-wrong' }))).status).toBe(401);
  });

  it('GET and POST return 503 with no key configured and no session', async () => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', '');
    expect((await GET(new Request(URL))).status).toBe(503);
    expect((await POST(post())).status).toBe(503);
  });

  it('GET and POST work with the alignment key', async () => {
    const g = await GET(new Request(URL, { headers: { 'x-alignment-context-key': KEY } }));
    expect(g.status).toBe(200);
    expect(g.headers.get('cache-control')).toBe('private, no-store');
    expect((await g.json()).selected.id).toBe(PROFILE_ID);
    expect((await POST(post({ 'x-alignment-context-key': KEY }))).status).toBe(200);
  });

  it('GET and POST work with an operator session', async () => {
    mocks.cookies.mockResolvedValue({ get: () => ({ value: 'placeholder-session' }) });
    mocks.verifyAdminSessionToken.mockResolvedValue({ sub: 'operator' });
    expect((await GET(new Request(URL))).status).toBe(200);
    expect((await POST(post())).status).toBe(200);
  });
});
