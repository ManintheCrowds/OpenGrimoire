import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';
import { GET as GET_META } from '../meta/route';
import { resolveActiveGraphPath } from '@/lib/brain-map/sources-config';
import {
  DEFAULT_LOCAL_OUT,
  DEFAULT_SAMPLE_OUT,
  writeGraph,
} from '../../../../../scripts/build-brain-map.mjs';

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  verifyAdminSessionToken: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: mocks.cookies, headers: async () => new Headers() }));
vi.mock('@/lib/auth/session', () => ({
  OPENGRIMOIRE_SESSION_COOKIE: 'opengrimoire_session',
  verifyAdminSessionToken: mocks.verifyAdminSessionToken,
}));
vi.mock('@/lib/observability/access-denial-log', () => ({ logAccessDenied: vi.fn() }));

const repoRoot = process.cwd();
const require = createRequire(path.join(repoRoot, 'package.json'));
const { assertNoPublicBrainMapFiles, findPublicBrainMapFiles } = require('./scripts/check-public-brain-map.js') as {
  assertNoPublicBrainMapFiles: (root: string) => void;
  findPublicBrainMapFiles: (root: string) => string[];
};

const KEY = 'placeholder-private-storage-key';
const READ_KEY = 'placeholder-private-storage-read-key';
const MARKER = 'private-graph-fixture-marker';
let dir: string;

function put(relative: string, marker = MARKER) {
  const file = path.join(dir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ nodes: [{ id: marker }], edges: [] }));
}

function remove(relative: string) {
  fs.rmSync(path.join(dir, relative), { force: true });
}

const DEFAULT = 'server-data/brain-map/brain-map-graph.json';
const LOCAL = 'server-data/brain-map/brain-map-graph.local.json';

function request(headers: Record<string, string> = {}, query = '') {
  return new Request(`http://localhost/api/brain-map/graph${query}`, { headers });
}

describe('server-only brain-map graph storage', () => {
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'og-private-graph-'));
    fs.mkdirSync(path.join(dir, 'public'));
    put(DEFAULT);
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    vi.stubEnv('BRAIN_MAP_SECRET', KEY);
    vi.stubEnv('OPENGRIMOIRE_DASHBOARD_READ_KEY', READ_KEY);
    mocks.cookies.mockResolvedValue({ get: () => undefined });
    mocks.verifyAdminSessionToken.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['anonymous', {}, ''],
    ['wrong key', { 'x-brain-map-key': 'wrong' }, ''],
    ['query key', {}, `?key=${KEY}&x-brain-map-key=${KEY}`],
    ['wrong dashboard key', { 'x-dashboard-read-key': 'wrong' }, ''],
    ['invalid session', { cookie: 'opengrimoire_session=invalid' }, ''],
    ['conditional request', { 'if-none-match': '*' }, '?chunkSize=1'],
    ['locale-prefixed request', {}, '?__nextLocale=xx'],
  ] as Array<[string, Record<string, string>, string]>)('denies %s requests', async (_name, headers, query) => {
    put(LOCAL);
    const res = await GET(request(headers, query));
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain(MARKER);
    expect(res.headers.get('etag')).toBeNull();
    expect(res.headers.get('x-graph-fingerprint')).toBeNull();

    const meta = await GET_META(new Request('http://localhost/api/brain-map/meta', { headers }));
    expect(meta.status).toBe(401);
    expect(await meta.text()).not.toContain('brain-map-graph');
  });

  it('fails closed when the server secret is missing', async () => {
    vi.stubEnv('BRAIN_MAP_SECRET', '');
    const res = await GET(request({ 'x-brain-map-key': KEY }));
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain(MARKER);
  });

  it('serves the default graph to authenticated keys and sessions', async () => {
    const headerCases: Array<Record<string, string>> = [
      { 'x-brain-map-key': KEY },
      { 'x-dashboard-read-key': READ_KEY },
    ];
    for (const headers of headerCases) {
      const res = await GET(request(headers));
      expect(res.status).toBe(200);
      expect((await res.json()).nodes[0].id).toBe(MARKER);
      expect(res.headers.get('cache-control')).toMatch(/^private/);
    }

    mocks.cookies.mockResolvedValue({ get: () => ({ value: 'valid-session' }) });
    mocks.verifyAdminSessionToken.mockResolvedValue({ role: 'admin' });
    const session = await GET(request());
    expect(session.status).toBe(200);
    const etag = session.headers.get('etag')!;
    expect((await session.json()).nodes[0].id).toBe(MARKER);

    const cached = await GET(request({ 'if-none-match': etag }));
    expect(cached.status).toBe(304);

    const chunk = await GET(request({}, '?chunkSize=1&chunkIndex=0'));
    expect(chunk.status).toBe(200);
    expect((await chunk.json()).nodes).toEqual([{ id: MARKER }]);
  });

  it('prefers the private local graph and reports the private directory', async () => {
    put(LOCAL, 'local-private-marker');
    const res = await GET(request({ 'x-brain-map-key': KEY }));
    expect((await res.json()).nodes[0].id).toBe('local-private-marker');
    expect(resolveActiveGraphPath()).toEqual({ path: path.join(dir, LOCAL), source: 'local' });

    const meta = await GET_META(
      new Request('http://localhost/api/brain-map/meta', { headers: { 'x-brain-map-key': KEY } }),
    );
    expect(meta.status).toBe(200);
    const body = await meta.json();
    expect(body.graph.dir).toBe('server-data/brain-map');
    expect(body.graph.variant).toBe('local');
  });

  it('never falls back to a graph left in public/', async () => {
    remove(DEFAULT);
    put('public/brain-map-graph.json', 'legacy-public-marker');
    const res = await GET(request({ 'x-brain-map-key': KEY }));
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('legacy-public-marker');
  });

  it('requires migration of a legacy local graph without revealing it to anonymous users', async () => {
    put('public/brain-map-graph.local.json', 'legacy-local-marker');
    const anonymous = await GET(request());
    expect(anonymous.status).toBe(401);
    expect(await anonymous.text()).not.toContain('server-data');

    for (const res of [
      await GET(request({ 'x-brain-map-key': KEY })),
      await GET_META(new Request('http://localhost/api/brain-map/meta', { headers: { 'x-brain-map-key': KEY } })),
    ]) {
      expect(res.status).toBe(503);
      const text = await res.text();
      expect(text).toContain('server-data/brain-map/brain-map-graph.local.json');
      expect(text).not.toContain('legacy-local-marker');
      expect(text).not.toContain(MARKER);
    }

    fs.renameSync(path.join(dir, 'public/brain-map-graph.local.json'), path.join(dir, LOCAL));
    const migrated = await GET(request({ 'x-brain-map-key': KEY }));
    expect(migrated.status).toBe(200);
    expect((await migrated.json()).nodes[0].id).toBe('legacy-local-marker');
  });

  it('detects leftover graph files and backups throughout public/', () => {
    put('public/sprites/animation.json');
    expect(findPublicBrainMapFiles(dir)).toEqual([]);
    expect(() => assertNoPublicBrainMapFiles(dir)).not.toThrow();

    put('public/brain-map-graph.local.json');
    put('public/nested/BRAIN-MAP-GRAPH.json.bak');
    expect(findPublicBrainMapFiles(dir)).toEqual([
      'public/brain-map-graph.local.json',
      'public/nested/BRAIN-MAP-GRAPH.json.bak',
    ]);
    expect(() => assertNoPublicBrainMapFiles(dir)).toThrow('server-data/brain-map');
  });
});

describe('repository graph location', () => {
  it('keeps the committed graph outside public/', () => {
    expect(fs.existsSync(path.join(repoRoot, DEFAULT))).toBe(true);
    expect(findPublicBrainMapFiles(repoRoot)).toEqual([]);
    expect(DEFAULT_SAMPLE_OUT).toBe(path.join(repoRoot, DEFAULT));
    expect(DEFAULT_LOCAL_OUT).toBe(path.join(repoRoot, LOCAL));
  });

  it('refuses to generate graph JSON under public/, including through symlinks', () => {
    const direct = path.join(repoRoot, 'public', 'brain-map-graph-test.json');
    expect(() => writeGraph({ nodes: [], edges: [] }, direct)).toThrow(/under public/);
    expect(fs.existsSync(direct)).toBe(false);

    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'og-graph-output-'));
    try {
      const link = path.join(temp, 'link');
      fs.symlinkSync(path.join(repoRoot, 'public'), link, 'dir');
      expect(() => writeGraph({ nodes: [], edges: [] }, path.join(link, 'brain-map-graph-test.json'))).toThrow(
        /under public/,
      );
      expect(fs.existsSync(direct)).toBe(false);

      const allowed = path.join(temp, 'nested', 'graph.json');
      writeGraph({ nodes: [], edges: [] }, allowed);
      expect(JSON.parse(fs.readFileSync(allowed, 'utf8'))).toEqual({ nodes: [], edges: [] });
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});
