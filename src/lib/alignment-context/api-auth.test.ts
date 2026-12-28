import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkClarificationApiGate } from '@/lib/clarification/clarification-api-auth';
import { checkAlignmentContextApiGate, checkAlignmentOrAdminSession } from './api-auth';

const mocks = vi.hoisted(() => ({
  logAccessDenied: vi.fn(),
  requireOpenGrimoireAdminRoute: vi.fn(),
}));

vi.mock('@/lib/observability/access-denial-log', () => ({ logAccessDenied: mocks.logAccessDenied }));
vi.mock('./admin-auth', () => ({ requireOpenGrimoireAdminRoute: mocks.requireOpenGrimoireAdminRoute }));

// Placeholder values only; none of these is a real credential.
const KEY = 'placeholder-alignment-key';
const WRONG = 'placeholder-wrong-key';
const CLARIFY_KEY = 'placeholder-clarification-key';

const req = (headers: Record<string, string> = {}, query = '') =>
  new Request(`http://localhost/api/alignment-context${query}`, { headers });

async function bodyOf(r: { ok: boolean; response?: Response }): Promise<string> {
  return r.response ? r.response.text() : '';
}

describe('checkAlignmentContextApiGate', () => {
  beforeEach(() => {
    mocks.requireOpenGrimoireAdminRoute.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it.each(['production', 'development', 'test'])(
    'fails closed with 503 when the secret is unset (NODE_ENV=%s)',
    async (nodeEnv) => {
      vi.stubEnv('NODE_ENV', nodeEnv);
      vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', '');
      const r = checkAlignmentContextApiGate(req());
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.response.status).toBe(503);
    },
  );

  it('ignores the removed ALIGNMENT_CONTEXT_ALLOW_INSECURE_LOCAL flag', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', '');
    vi.stubEnv('ALIGNMENT_CONTEXT_ALLOW_INSECURE_LOCAL', 'true');
    const r = checkAlignmentContextApiGate(req());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(503);
  });

  it('treats a whitespace-only secret as unset, even when the caller sends whitespace', () => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', '  ');
    const r = checkAlignmentContextApiGate(req({ 'x-alignment-context-key': '  ' }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(503);
  });

  it('no key -> 401', () => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', KEY);
    const r = checkAlignmentContextApiGate(req());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(401);
  });

  it('wrong key -> 401 and no key echo in the body', async () => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', KEY);
    const r = checkAlignmentContextApiGate(req({ 'x-alignment-context-key': WRONG }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.response.status).toBe(401);
      const text = await bodyOf(r);
      expect(text).not.toContain(WRONG);
      expect(text).not.toContain(KEY);
    }
  });

  it('correct key -> ok', () => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', KEY);
    expect(checkAlignmentContextApiGate(req({ 'x-alignment-context-key': KEY })).ok).toBe(true);
  });

  it('ignores a correct key in the query string', () => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', KEY);
    const r = checkAlignmentContextApiGate(
      req({}, `?x-alignment-context-key=${KEY}&key=${KEY}&secret=${KEY}`),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(401);
  });

  it('the 503 body names the env var but never a value', async () => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', '');
    const r = checkAlignmentContextApiGate(req({ 'x-alignment-context-key': WRONG }));
    expect(r.ok).toBe(false);
    const text = await bodyOf(r);
    expect(text).toContain('ALIGNMENT_CONTEXT_API_SECRET');
    expect(text).not.toContain(WRONG);
  });
});

describe('checkAlignmentOrAdminSession', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('with no session and no secret configured it still fails closed', async () => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', '');
    mocks.requireOpenGrimoireAdminRoute.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) });
    const r = await checkAlignmentOrAdminSession(req());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(503);
  });

  it('with no session and a wrong key -> 401; with the right key -> ok', async () => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', KEY);
    mocks.requireOpenGrimoireAdminRoute.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) });
    const bad = await checkAlignmentOrAdminSession(req({ 'x-alignment-context-key': WRONG }));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.response.status).toBe(401);
    expect((await checkAlignmentOrAdminSession(req({ 'x-alignment-context-key': KEY }))).ok).toBe(true);
  });
});

describe('checkClarificationApiGate', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('falls back to the alignment gate and fails closed with no secrets configured', () => {
    vi.stubEnv('CLARIFICATION_QUEUE_API_SECRET', '');
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', '');
    const r = checkClarificationApiGate(req());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(503);
  });

  it('with a dedicated secret: no/wrong key -> 401, right key -> ok, query key ignored', async () => {
    vi.stubEnv('CLARIFICATION_QUEUE_API_SECRET', CLARIFY_KEY);
    const none = checkClarificationApiGate(req());
    const wrong = checkClarificationApiGate(req({ 'x-clarification-queue-key': WRONG }));
    const query = checkClarificationApiGate(req({}, `?x-clarification-queue-key=${CLARIFY_KEY}`));
    for (const r of [none, wrong, query]) {
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.response.status).toBe(401);
    }
    if (!wrong.ok) expect(await wrong.response.text()).not.toContain(WRONG);
    expect(checkClarificationApiGate(req({ 'x-clarification-queue-key': CLARIFY_KEY })).ok).toBe(true);
  });
});
