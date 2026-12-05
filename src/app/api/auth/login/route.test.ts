import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

vi.mock('server-only', () => ({}));

// Placeholder values only.
const post = (password: string) =>
  POST(
    new Request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password }),
    }),
  );

describe('POST /api/auth/login', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is disabled (503, no cookie) when the session secret is unset, even with a correct password', async () => {
    vi.stubEnv('OPENGRIMOIRE_SESSION_SECRET', undefined);
    vi.stubEnv('OPENGRIMOIRE_ADMIN_PASSWORD', 'placeholder-password');
    const res = await post('placeholder-password');
    expect(res.status).toBe(503);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('sets the session cookie with a configured secret and the right password', async () => {
    vi.stubEnv('OPENGRIMOIRE_SESSION_SECRET', 'placeholder-session-secret');
    vi.stubEnv('OPENGRIMOIRE_ADMIN_PASSWORD', 'placeholder-password');
    const res = await post('placeholder-password');
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toContain('opengrimoire_session=');
  });

  it('wrong password -> 401', async () => {
    vi.stubEnv('OPENGRIMOIRE_SESSION_SECRET', 'placeholder-session-secret');
    vi.stubEnv('OPENGRIMOIRE_ADMIN_PASSWORD', 'placeholder-password');
    expect((await post('placeholder-wrong')).status).toBe(401);
  });
});
