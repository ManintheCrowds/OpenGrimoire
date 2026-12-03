import { SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OPENGRIMOIRE_ADMIN_ID, signAdminSession, verifyAdminSessionToken } from './session';

vi.mock('server-only', () => ({}));

// Placeholder values only.
const SECRET = 'placeholder-session-secret';
// The literal that used to be the built-in fallback. Anyone reading the repo knows it.
const OLD_PUBLIC_DEFAULT = 'dev-opengrimoire-session-secret-change-me';

async function forge(secret: string): Promise<string> {
  return new SignJWT({ role: 'admin' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(OPENGRIMOIRE_ADMIN_ID)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(secret));
}

describe('operator session secret', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(['production', 'development', 'test'])(
    'rejects a token forged with the old public default when no secret is set (NODE_ENV=%s)',
    async (nodeEnv) => {
      vi.stubEnv('NODE_ENV', nodeEnv);
      vi.stubEnv('OPENGRIMOIRE_SESSION_SECRET', undefined); // truly unset, not empty
      expect(await verifyAdminSessionToken(await forge(OLD_PUBLIC_DEFAULT))).toBeNull();
    },
  );

  it('rejects a token forged with the old public default even when a real secret is set', async () => {
    vi.stubEnv('OPENGRIMOIRE_SESSION_SECRET', SECRET);
    expect(await verifyAdminSessionToken(await forge(OLD_PUBLIC_DEFAULT))).toBeNull();
  });

  it('refuses to sign when no secret is configured', async () => {
    vi.stubEnv('OPENGRIMOIRE_SESSION_SECRET', '   ');
    await expect(signAdminSession()).rejects.toThrow(/OPENGRIMOIRE_SESSION_SECRET/);
  });

  it('signs and verifies with the configured secret', async () => {
    vi.stubEnv('OPENGRIMOIRE_SESSION_SECRET', SECRET);
    expect(await verifyAdminSessionToken(await signAdminSession())).toEqual({ sub: OPENGRIMOIRE_ADMIN_ID });
  });
});
