import { NextResponse } from 'next/server';
import {
  OPENGRIMOIRE_SESSION_COOKIE,
  isSessionSecretConfigured,
  signAdminSession,
  verifyOperatorPassword,
} from '@/lib/auth/session';

export async function POST(request: Request) {
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const password =
    typeof json === 'object' && json !== null && 'password' in json
      ? String((json as { password?: unknown }).password ?? '')
      : '';

  if (!password) {
    return NextResponse.json({ error: 'password is required' }, { status: 400 });
  }

  if (!isSessionSecretConfigured()) {
    return NextResponse.json(
      { error: 'Misconfigured', detail: 'OPENGRIMOIRE_SESSION_SECRET is not configured, so operator login is disabled.' },
      { status: 503 }
    );
  }

  if (!verifyOperatorPassword(password)) {
    return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 });
  }

  const token = await signAdminSession();
  const res = NextResponse.json({ ok: true });
  res.cookies.set(OPENGRIMOIRE_SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 7,
  });
  return res;
}
