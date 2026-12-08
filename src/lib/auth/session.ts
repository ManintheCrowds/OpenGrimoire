import 'server-only';
import { SignJWT, jwtVerify } from 'jose';
import bcrypt from 'bcryptjs';

export const OPENGRIMOIRE_SESSION_COOKIE = 'opengrimoire_session';
export const OPENGRIMOIRE_ADMIN_ID = 'opengrimoire-admin';

/**
 * The session secret has no fallback in any environment. A built-in default would be public
 * (this repo is), so anyone could forge an operator cookie, and an operator session satisfies
 * the brain-map and alignment gates. Without a configured secret, signing throws and
 * verification rejects every token.
 */
export const SESSION_SECRET_MISSING_MESSAGE = 'OPENGRIMOIRE_SESSION_SECRET is not configured';

export function isSessionSecretConfigured(): boolean {
  return (process.env.OPENGRIMOIRE_SESSION_SECRET ?? '').trim().length > 0;
}

function getSecret(): Uint8Array {
  const s = (process.env.OPENGRIMOIRE_SESSION_SECRET ?? '').trim();
  if (!s) {
    throw new Error(SESSION_SECRET_MISSING_MESSAGE);
  }
  return new TextEncoder().encode(s);
}

export async function signAdminSession(): Promise<string> {
  return new SignJWT({ role: 'admin' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(OPENGRIMOIRE_ADMIN_ID)
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(getSecret());
}

export async function verifyAdminSessionToken(
  token: string | undefined
): Promise<{ sub: string } | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getSecret());
    const sub = payload.sub;
    if (sub !== OPENGRIMOIRE_ADMIN_ID) return null;
    return { sub };
  } catch {
    return null;
  }
}

export function verifyOperatorPassword(plain: string): boolean {
  const hash = process.env.OPENGRIMOIRE_ADMIN_PASSWORD_HASH;
  const plainEnv = process.env.OPENGRIMOIRE_ADMIN_PASSWORD;
  if (hash) {
    return bcrypt.compareSync(plain, hash);
  }
  if (plainEnv) {
    return plain === plainEnv;
  }
  return false;
}
