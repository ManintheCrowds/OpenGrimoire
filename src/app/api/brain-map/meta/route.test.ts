import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const dependencyMocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  logAccessDenied: vi.fn(),
  readBrainMapSourcesConfig: vi.fn(),
  resolveActiveGraphPath: vi.fn(),
  stat: vi.fn(),
  verifyAdminSessionToken: vi.fn(),
}));

vi.mock('next/headers', () => ({
  cookies: dependencyMocks.cookies,
  headers: async () => new Headers(),
}));

vi.mock('fs/promises', () => ({
  stat: dependencyMocks.stat,
}));

vi.mock('@/lib/auth/session', () => ({
  OPENGRIMOIRE_SESSION_COOKIE: 'opengrimoire_session',
  verifyAdminSessionToken: dependencyMocks.verifyAdminSessionToken,
}));

vi.mock('@/lib/observability/access-denial-log', () => ({
  logAccessDenied: dependencyMocks.logAccessDenied,
}));

vi.mock('@/lib/brain-map/sources-config', () => ({
  BRAIN_MAP_GRAPH_DIR: 'server-data/brain-map',
  hasLegacyLocalBrainMap: () => false,
  LEGACY_BRAIN_MAP_MIGRATION_ERROR: 'legacy graph migration required',
  readBrainMapSourcesConfig: dependencyMocks.readBrainMapSourcesConfig,
  resolveActiveGraphPath: dependencyMocks.resolveActiveGraphPath,
}));

describe('GET /api/brain-map/meta', () => {
  beforeEach(() => {
    vi.stubEnv('BRAIN_MAP_SECRET', 'brain-map-secret');
    dependencyMocks.cookies.mockResolvedValue({ get: () => undefined });
    dependencyMocks.verifyAdminSessionToken.mockResolvedValue(null);
    dependencyMocks.readBrainMapSourcesConfig.mockResolvedValue({
      vaultRoots: ['/private/operator/vault'],
      vaultLabels: ['private'],
      stateDirs: ['/private/operator/state'],
      stateLabels: ['state'],
      updatedAt: '2026-07-16T00:00:00.000Z',
    });
    dependencyMocks.resolveActiveGraphPath.mockReturnValue({
      path: '/workspace/server-data/brain-map/brain-map-graph.local.json',
      source: 'local',
    });
    dependencyMocks.stat.mockResolvedValue({
      mtime: new Date('2026-07-16T00:00:00.000Z'),
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('rejects anonymous requests when the graph is protected', async () => {
    const response = await GET(
      new Request('http://localhost/api/brain-map/meta'),
    );

    expect(response.status).toBe(401);
    expect(dependencyMocks.readBrainMapSourcesConfig).not.toHaveBeenCalled();
  });

  it('refuses to serve (503) when no key is configured', async () => {
    vi.stubEnv('BRAIN_MAP_SECRET', '');
    const response = await GET(new Request('http://localhost/api/brain-map/meta'));

    expect(response.status).toBe(503);
    expect(dependencyMocks.readBrainMapSourcesConfig).not.toHaveBeenCalled();
  });

  it('ignores a key supplied in the query string', async () => {
    const response = await GET(
      new Request('http://localhost/api/brain-map/meta?x-brain-map-key=brain-map-secret'),
    );

    expect(response.status).toBe(401);
    expect(dependencyMocks.readBrainMapSourcesConfig).not.toHaveBeenCalled();
  });

  it('accepts the same secret header as the graph route', async () => {
    const response = await GET(
      new Request('http://localhost/api/brain-map/meta', {
        headers: { 'x-brain-map-key': 'brain-map-secret' },
      }),
    );

    expect(response.status).toBe(200);
    expect(dependencyMocks.readBrainMapSourcesConfig).toHaveBeenCalledOnce();
  });
});

describe('GET /api/brain-map/meta response hygiene', () => {
  beforeEach(() => {
    vi.stubEnv('BRAIN_MAP_SECRET', 'brain-map-secret');
    dependencyMocks.cookies.mockResolvedValue({ get: () => undefined });
    dependencyMocks.verifyAdminSessionToken.mockResolvedValue(null);
    dependencyMocks.readBrainMapSourcesConfig.mockResolvedValue({
      vaultRoots: ['/home/someone/vault', 'C:\\Users\\someone\\vault'],
      vaultLabels: ['private', '/home/someone/labelled-as-path'],
      stateDirs: ['/home/someone/state'],
      stateLabels: ['state'],
      updatedAt: '2026-07-16T00:00:00.000Z',
    });
    dependencyMocks.resolveActiveGraphPath.mockReturnValue({
      path: '/home/someone/OpenGrimoire/server-data/brain-map/brain-map-graph.local.json',
      source: 'local',
    });
    dependencyMocks.stat.mockResolvedValue({ mtime: new Date('2026-07-16T00:00:00.000Z') });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('never returns an absolute path and is not cacheable by shared caches', async () => {
    const res = await GET(
      new Request('http://localhost/api/brain-map/meta', { headers: { 'x-brain-map-key': 'brain-map-secret' } }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const text = await res.text();
    expect(text).not.toMatch(/someone|\/home\/|C:\\\\|Users/);
    const json = JSON.parse(text);
    expect(json.graph).toEqual({
      file: 'brain-map-graph.local.json',
      dir: 'server-data/brain-map',
      variant: 'local',
      mtime: '2026-07-16T00:00:00.000Z',
    });
    expect(json.sources).toEqual({
      vaultLabels: ['private', 'labelled-as-path'],
      stateLabels: ['state'],
      vaultRootCount: 2,
      stateDirCount: 1,
      updatedAt: '2026-07-16T00:00:00.000Z',
    });
  });
});
