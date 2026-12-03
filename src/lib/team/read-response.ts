import { NextResponse } from 'next/server';

/** Team read responses are authenticated data: never cached by shared caches. */
export function teamReadJson(body: unknown): NextResponse {
  return NextResponse.json(body, { headers: { 'Cache-Control': 'private, no-store' } });
}
