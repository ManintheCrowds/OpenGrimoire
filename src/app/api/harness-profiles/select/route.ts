import { NextResponse } from 'next/server';
import { checkAlignmentOrAdminSession } from '@/lib/alignment-context/api-auth';
import { harnessProfileSelectionSchema } from '@/lib/harness-profiles/schemas';
import { getHarnessProfileById, listHarnessProfiles } from '@/lib/storage/repositories/harness-profiles';

/**
 * GET/POST /api/harness-profiles/select — resolve the selected/default harness profile.
 *
 * Gated like the other harness-profile routes: operator session cookie or
 * `x-alignment-context-key` (503 when ALIGNMENT_CONTEXT_API_SECRET is unset and there is no
 * session). It used to be public for the Sync Session form; the form now hides the profile
 * picker for anonymous visitors, and a survey without a profile falls back to the default.
 */
export async function GET(request: Request) {
  const gate = await checkAlignmentOrAdminSession(request);
  if (!gate.ok) return gate.response;
  const items = listHarnessProfiles();
  const selected = items.find((item) => item.is_default) ?? items[0] ?? null;
  return NextResponse.json({ selected, items }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(request: Request) {
  const gate = await checkAlignmentOrAdminSession(request);
  if (!gate.ok) return gate.response;

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = harnessProfileSelectionSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation failed', issues: parsed.error.flatten() }, { status: 400 });
  }
  const selected = getHarnessProfileById(parsed.data.harness_profile_id);
  if (!selected) {
    return NextResponse.json({ error: 'Harness profile not found' }, { status: 404 });
  }
  return NextResponse.json({ selected }, { headers: { 'Cache-Control': 'private, no-store' } });
}
