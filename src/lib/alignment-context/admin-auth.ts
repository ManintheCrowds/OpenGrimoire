import { cookies, headers } from 'next/headers';
import { NextResponse } from 'next/server';
import {
  OPENGRIMOIRE_SESSION_COOKIE,
  verifyAdminSessionToken,
} from '@/lib/auth/session';
import {
  DASHBOARD_READ_KEY_FORBIDDEN_BODY,
  DASHBOARD_READ_KEY_HEADER,
} from '@/lib/auth/dashboard-read-key-policy';

export type AdminSessionUser = { id: string };

export type RequireAdminResult =
  | { ok: true; user: AdminSessionUser }
  | { ok: false; response: NextResponse };

/**
 * Require a valid OpenGrimoire operator session (HTTP-only cookie, signed JWT).
 *
 * A request carrying the dashboard read-key header is refused with 403 even when it also has a
 * valid session: the read key never counts as, or rides along with, operator access.
 */
export async function requireOpenGrimoireAdminRoute(): Promise<RequireAdminResult> {
  if ((await headers()).has(DASHBOARD_READ_KEY_HEADER)) {
    return {
      ok: false,
      response: NextResponse.json(DASHBOARD_READ_KEY_FORBIDDEN_BODY, {
        status: 403,
        headers: { 'Cache-Control': 'private, no-store' },
      }),
    };
  }
  const token = (await cookies()).get(OPENGRIMOIRE_SESSION_COOKIE)?.value;
  const session = await verifyAdminSessionToken(token);

  if (!session) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    };
  }

  return { ok: true, user: { id: session.sub } };
}
