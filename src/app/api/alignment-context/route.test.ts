import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
  listAlignmentContextItems: vi.fn(),
  logAccessDenied: vi.fn(),
  requireOpenGrimoireAdminRoute: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/storage/repositories/alignment', () => ({ insertAlignmentContextItem: vi.fn() }));
vi.mock('@/lib/alignment-context/db', () => ({ listAlignmentContextItems: mocks.listAlignmentContextItems }));
vi.mock('@/lib/observability/access-denial-log', () => ({ logAccessDenied: mocks.logAccessDenied }));
vi.mock('@/lib/alignment-context/admin-auth', () => ({
  requireOpenGrimoireAdminRoute: mocks.requireOpenGrimoireAdminRoute,
}));

// Placeholder values only.
const KEY = 'placeholder-alignment-key';
const WRONG = 'placeholder-wrong-key';
const URL_BASE = 'http://localhost/api/alignment-context';

describe('GET /api/alignment-context', () => {
  beforeEach(() => {
    mocks.listAlignmentContextItems.mockReturnValue({ data: [{ id: 'item-1', title: 'placeholder' }], error: null });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('refuses to serve (503) when no key is configured, and never reads the database', async () => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', '');
    vi.stubEnv('ALIGNMENT_CONTEXT_ALLOW_INSECURE_LOCAL', 'true');
    const res = await GET(new Request(URL_BASE));
    expect(res.status).toBe(503);
    expect(mocks.listAlignmentContextItems).not.toHaveBeenCalled();
  });

  it('no key -> 401', async () => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', KEY);
    const res = await GET(new Request(URL_BASE));
    expect(res.status).toBe(401);
    expect(mocks.listAlignmentContextItems).not.toHaveBeenCalled();
  });

  it('wrong key -> 401 with no key echo', async () => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', KEY);
    const res = await GET(new Request(URL_BASE, { headers: { 'x-alignment-context-key': WRONG } }));
    expect(res.status).toBe(401);
    const text = await res.text();
    expect(text).not.toContain(WRONG);
    expect(text).not.toContain(KEY);
  });

  it('key in the query string is ignored -> 401', async () => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', KEY);
    const res = await GET(new Request(`${URL_BASE}?x-alignment-context-key=${KEY}`));
    expect(res.status).toBe(401);
    expect(mocks.listAlignmentContextItems).not.toHaveBeenCalled();
  });

  it('correct key -> 200 with items and no key echo', async () => {
    vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', KEY);
    const res = await GET(new Request(URL_BASE, { headers: { 'x-alignment-context-key': KEY } }));
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text).items).toHaveLength(1);
    expect(text).not.toContain(KEY);
  });
});
