import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  headers: vi.fn(),
  verifyAdminSessionToken: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: mocks.cookies, headers: mocks.headers }));
vi.mock('@/lib/auth/session', () => ({
  OPENGRIMOIRE_SESSION_COOKIE: 'opengrimoire_session',
  verifyAdminSessionToken: mocks.verifyAdminSessionToken,
}));

const WRITE_KEY = 'placeholder-alignment-key';
const READ_KEY = 'placeholder-read-key';
const START = new Date('2026-06-01T12:00:00.000Z');
const DAY = 24 * 60 * 60_000;
const ORIGINAL_DB_PATH = process.env.OPENGRIMOIRE_DB_PATH;
const ORIGIN = { origin: 'http://localhost' };

const override = {
  version: 1 as const,
  archetype: 'creature' as const,
  baseKit: 'spirit-owl' as const,
  palette: { primary: '#2A1840', secondary: '#5A3A78', accent: '#C470FF', emissive: '#D7A6FF' },
  finish: 'arcane' as const,
  lore: { epithet: 'Saved Owl', visualNote: 'Operator override' },
  inferred: false as const,
};

let tempDir: string;
let infoSpy: MockInstance<typeof console.info>;
let routes: {
  write: typeof import('./heartbeat/route');
  detail: typeof import('./[id]/route');
  design: typeof import('./[id]/design/route');
};

function operatorSession() {
  mocks.cookies.mockResolvedValue({ get: () => ({ value: 'placeholder-session' }) });
  mocks.verifyAdminSessionToken.mockResolvedValue({ sub: 'operator-placeholder' });
}

async function checked(response: Response): Promise<Response> {
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  return response;
}

async function post(body: unknown) {
  return checked(
    await routes.write.POST(
      new Request('http://localhost/api/bots/heartbeat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-alignment-context-key': WRITE_KEY },
        body: JSON.stringify(body),
      }),
    ),
  );
}

async function detail(id: string, query = '') {
  return checked(
    await routes.detail.GET(
      new Request('http://localhost/api/bots/' + encodeURIComponent(id) + query, {
        headers: { 'x-brain-map-key': READ_KEY },
      }),
      { params: Promise.resolve({ id }) },
    ),
  );
}

async function putDesign(
  id: string,
  body: unknown,
  headers: Record<string, string> = { ...ORIGIN, 'content-type': 'application/json' },
) {
  return checked(
    await routes.design.PUT(
      new Request('http://localhost/api/bots/' + encodeURIComponent(id) + '/design', {
        method: 'PUT',
        headers,
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
      { params: Promise.resolve({ id }) },
    ),
  );
}

async function deleteDesign(id: string, headers: Record<string, string> = ORIGIN) {
  return checked(
    await routes.design.DELETE(
      new Request('http://localhost/api/bots/' + encodeURIComponent(id) + '/design', {
        method: 'DELETE',
        headers,
      }),
      { params: Promise.resolve({ id }) },
    ),
  );
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  vi.resetModules();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opengrimoire-design-'));
  process.env.OPENGRIMOIRE_DB_PATH = path.join(tempDir, 'opengrimoire.sqlite');
  vi.stubEnv('ALIGNMENT_CONTEXT_API_SECRET', WRITE_KEY);
  vi.stubEnv('BRAIN_MAP_SECRET', READ_KEY);
  vi.stubEnv('OPENGRIMOIRE_DASHBOARD_READ_KEY', 'placeholder-dashboard-key');
  vi.stubEnv('OPENGRIMOIRE_ALLOW_NONLOOPBACK', '');
  mocks.cookies.mockResolvedValue({ get: () => undefined });
  mocks.headers.mockResolvedValue({ has: () => false });
  mocks.verifyAdminSessionToken.mockResolvedValue(null);
  infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
  routes = {
    write: await import('./heartbeat/route'),
    detail: await import('./[id]/route'),
    design: await import('./[id]/design/route'),
  };
});

afterEach(async () => {
  try {
    (await (await import('@/db/client')).getSqlite()).close();
  } catch {
    /* already closed */
  }
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  if (ORIGINAL_DB_PATH === undefined) delete process.env.OPENGRIMOIRE_DB_PATH;
  else process.env.OPENGRIMOIRE_DB_PATH = ORIGINAL_DB_PATH;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('bot design API fail-closed contracts', () => {
  it('rejects heartbeat keys, missing sessions, dashboard keys, and non-loopback hosts', async () => {
    await post({ bot_id: 'demo-builder', name: 'Demo Builder', lane: 'builder' });
    expect((await putDesign('demo-builder', override, { ...ORIGIN, 'x-alignment-context-key': WRITE_KEY })).status).toBe(401);
    expect((await putDesign('demo-builder', override)).status).toBe(401);
    operatorSession();
    mocks.headers.mockResolvedValue({ has: (name: string) => name === 'x-dashboard-read-key' });
    expect(
      (await putDesign('demo-builder', override, { ...ORIGIN, 'x-dashboard-read-key': 'placeholder-dashboard-key' })).status,
    ).toBe(403);
    mocks.headers.mockResolvedValue({ has: () => false });
    const remote = await checked(
      await routes.design.PUT(
        new Request('http://example.invalid/api/bots/demo-builder/design', {
          method: 'PUT',
          headers: { origin: 'http://example.invalid', 'content-type': 'application/json' },
          body: JSON.stringify(override),
        }),
        { params: Promise.resolve({ id: 'demo-builder' }) },
      ),
    );
    expect(remote.status).toBe(403);
  });

  it('rejects CSRF origin mismatches, unknown keys, bad hex, inferred true, oversized bodies, and bad ids', async () => {
    await post({ bot_id: 'demo-builder', name: 'Demo Builder', lane: 'builder' });
    operatorSession();
    expect((await putDesign('demo-builder', override, { origin: 'http://evil.invalid', 'content-type': 'application/json' })).status).toBe(400);
    expect((await putDesign('demo-builder', { ...override, extra: true })).status).toBe(400);
    expect((await putDesign('demo-builder', { ...override, palette: { ...override.palette, accent: 'cyan' } })).status).toBe(400);
    expect((await putDesign('demo-builder', { ...override, inferred: true })).status).toBe(400);
    expect((await putDesign('demo-builder', 'x'.repeat(4097))).status).toBe(413);
    expect((await putDesign('../bad', override)).status).toBe(400);
    expect((await putDesign('missing-bot', override)).status).toBe(404);
    expect((await putDesign('demo-builder', { ...override, lore: { epithet: 'see https://example.invalid' } })).status).toBe(400);
  });

  it('omits design_spec and lore from the public projection, including personal bots', async () => {
    await post({ bot_id: 'demo-public', name: 'Public Demo', lane: 'research', visibility: 'public' });
    await post({ bot_id: 'demo-personal', name: 'Personal Demo', lane: 'personal' });
    operatorSession();
    expect((await putDesign('demo-public', override)).status).toBe(200);
    const publicDetail = await detail('demo-public', '?visibility=public');
    expect(publicDetail.status).toBe(200);
    const body = await publicDetail.json();
    expect(body.bot).not.toHaveProperty('design_spec');
    expect(JSON.stringify(body)).not.toContain('Saved Owl');
    expect(JSON.stringify(body)).not.toContain('design_spec');
    const personalPublic = await detail('demo-personal', '?visibility=public');
    expect(personalPublic.status).toBe(404);
  });
});

describe('bot design persistence and hydration', () => {
  it('merges inferred or overridden design_spec on operator detail', async () => {
    await post({ bot_id: 'demo-builder', name: 'Demo Builder', lane: 'builder', sprite_ref: '/sprites/opengrimoire-agent/' });
    const inferred = await (await detail('demo-builder')).json();
    expect(inferred.bot.design_spec.inferred).toBe(true);
    expect(inferred.bot.design_spec.baseKit).toBe('arcane-gyro');
    operatorSession();
    expect((await putDesign('demo-builder', override)).status).toBe(200);
    const saved = await (await detail('demo-builder')).json();
    expect(saved.bot.design_spec).toMatchObject({ inferred: false, baseKit: 'spirit-owl', lore: { epithet: 'Saved Owl' } });
  });

  it('keeps an override across a later heartbeat and 90-day profile pruning', async () => {
    await post({ bot_id: 'demo-builder', name: 'Demo Builder', lane: 'builder' });
    operatorSession();
    expect((await putDesign('demo-builder', override)).status).toBe(200);
    await post({ bot_id: 'demo-builder', name: 'Demo Builder', lane: 'builder', current_work: 'Next snapshot' });
    expect((await (await detail('demo-builder')).json()).bot.design_spec.lore.epithet).toBe('Saved Owl');

    vi.setSystemTime(new Date(START.getTime() + 91 * DAY));
    const repo = await import('@/lib/storage/repositories/bot-profiles');
    repo.pruneExpiredBotProfiles(new Date(START.getTime() + 91 * DAY));
    const sqlite = (await import('@/db/client')).getSqlite();
    const row = sqlite.prepare('SELECT spec_json FROM bot_design_overrides WHERE bot_id = ?').get('demo-builder') as
      | { spec_json: string }
      | undefined;
    expect(row?.spec_json).toContain('Saved Owl');
  });

  it('deletes overrides idempotently and restores inferred output', async () => {
    await post({ bot_id: 'demo-builder', name: 'Demo Builder', lane: 'builder', sprite_ref: '/sprites/opengrimoire-agent/' });
    operatorSession();
    expect((await putDesign('demo-builder', override)).status).toBe(200);
    expect((await deleteDesign('demo-builder')).status).toBe(200);
    expect((await deleteDesign('demo-builder')).status).toBe(200);
    const restored = await (await detail('demo-builder')).json();
    expect(restored.bot.design_spec.inferred).toBe(true);
    expect(restored.bot.design_spec.baseKit).toBe('arcane-gyro');
  });

  it('logs design-route rejections under /api/bots/[id]/design', async () => {
    operatorSession();
    await putDesign('demo-builder', { ...override, extra: true });
    expect(JSON.stringify(infoSpy.mock.calls)).toContain('/api/bots/[id]/design');
    expect(JSON.stringify(infoSpy.mock.calls)).not.toContain('"/api/bots/[id]"');
  });
});
