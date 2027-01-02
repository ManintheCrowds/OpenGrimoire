import { randomUUID } from 'node:crypto';
import path from 'node:path';
import Database from 'better-sqlite3';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

import { loginAsAdmin } from './helpers/admin-login';
import { E2E_BRAIN_MAP_SECRET } from './helpers/e2e-secrets';

const IDS = {
  builder: 'demo-gyro-builder',
  scout: 'demo-gyro-scout',
  stale: 'demo-gyro-stale',
  sigil: 'demo-gyro-sigil',
};

async function seed(request: APIRequestContext) {
  const init = await request.get('/api/bots?limit=1', { headers: { 'x-brain-map-key': E2E_BRAIN_MAP_SECRET } });
  expect(init.status()).toBe(200);

  const dbPath = process.env.OPENGRIMOIRE_DB_PATH ?? path.join(process.cwd(), 'data', 'opengrimoire.sqlite');
  const db = new Database(dbPath, { fileMustExist: true });
  try {
    db.pragma('busy_timeout = 5000');
    const now = Date.now();
    const fixtures = [
      { id: IDS.builder, name: 'Gyro Builder', lane: 'builder', sprite: '/sprites/opengrimoire-agent/', age: 0, state: 'working' },
      { id: IDS.scout, name: 'Plain Scout', lane: 'scout', sprite: '/sprites/opengrimoire-agent/', age: 0, state: 'working' },
      { id: IDS.stale, name: 'Gyro Stale', lane: 'builder', sprite: '/sprites/opengrimoire-agent/', age: 180, state: 'idle' },
      { id: IDS.sigil, name: 'Gyro Sigil', lane: 'builder', sprite: 'sigil:builder', age: 0, state: 'idle' },
    ];
    const profile = db.prepare(
      'INSERT INTO bot_profile_records (id, schema_version, bot_id, name, lane, current_work, active_routines_count, open_prs_json, pending_approvals_json, skills_json, sprite_ref, provenance, visibility, payload_hash, received_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const status = db.prepare(
      'INSERT INTO team_status_records (id, schema_version, agent_id, name, topic, task, state, blocker, waiting_flag, waiting_ask, last_activity_at, source, received_at) VALUES (?, 1, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?)',
    );
    db.transaction(() => {
      for (const f of fixtures) {
        const received = new Date(now - f.age * 60_000).toISOString();
        profile.run(
          randomUUID(),
          f.id,
          f.name,
          f.lane,
          'Watching the arcane gyro',
          1,
          JSON.stringify([]),
          JSON.stringify([]),
          JSON.stringify(f.lane === 'scout' ? ['patrol'] : ['gyro']),
          f.sprite,
          'seed',
          'private',
          randomUUID(),
          received,
        );
        status.run(randomUUID(), f.id, f.name, 'Watching the arcane gyro', f.state, null, 0, null, 'manual', received);
      }
    })();
  } finally {
    db.close();
  }
}

async function openFolio(page: Page, id: string) {
  await page.getByTestId('bestiary-card-' + id).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe('Builder folio visual modes', () => {
  test('opens in Pixel mode and switches with the keyboard', async ({ page, request }) => {
    await seed(request);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    const detailRequests: string[] = [];
    page.on('request', (req) => {
      const pathname = new URL(req.url()).pathname;
      if (pathname.includes('/sprites/opengrimoire-agent-detail/') || pathname.endsWith('/builder.glb')) {
        detailRequests.push(pathname);
      }
    });

    await loginAsAdmin(page);
    await page.goto('/admin/bestiary');

    const scout = await openFolio(page, IDS.scout);
    await expect(scout.getByTestId('builder-folio-visual')).toHaveCount(0);
    await page.keyboard.press('Escape');

    const sigil = await openFolio(page, IDS.sigil);
    await expect(sigil.getByTestId('builder-folio-visual')).toHaveCount(0);
    await page.keyboard.press('Escape');

    const dialog = await openFolio(page, IDS.builder);
    const visual = dialog.getByTestId('builder-folio-visual');
    await expect(visual).toHaveAttribute('data-mode', 'pixel');
    await expect(dialog.getByTestId('builder-visual-pixel')).toHaveAttribute('aria-checked', 'true');
    await expect(dialog.getByTestId('builder-detail-canvas')).toHaveCount(0);
    await expect(dialog.locator('.agent-sprite')).toHaveCSS('width', '128px');
    expect(detailRequests).toEqual([]);

    await dialog.getByTestId('builder-visual-pixel').focus();
    await page.keyboard.press('ArrowRight');
    await expect(visual).toHaveAttribute('data-mode', 'relit');
    await expect(dialog.getByTestId('builder-detail-canvas')).toBeVisible();
    await expect(dialog.locator('.bestiary-folio-header .bestiary-stage')).toHaveAttribute('data-static', '');
    await expect(dialog.getByTestId('builder-detail-state')).toContainText('Working');
    await expect.poll(() => detailRequests.some((url) => url.includes('invocation_albedo.png') || url.includes('conduit_albedo.png'))).toBe(true);
    expect(detailRequests.some((url) => url.endsWith('/builder.glb'))).toBe(false);

    await dialog.getByTestId('builder-visual-relit').focus();
    await page.keyboard.press('ArrowRight');
    await expect(visual).toHaveAttribute('data-mode', 'model');
    await expect(dialog.getByTestId('builder-detail-canvas')).toBeVisible();
    await expect.poll(() => detailRequests.some((url) => url.endsWith('/builder.glb'))).toBe(true);

    await dialog.getByTestId('builder-visual-model').focus();
    await page.keyboard.press('ArrowRight');
    await expect(visual).toHaveAttribute('data-mode', 'pixel');
    await expect(dialog.getByTestId('builder-detail-canvas')).toHaveCount(0);
  });

  test('freezes Relit and 3D under reduced motion, data-static, and stale state', async ({ page, request }) => {
    await seed(request);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await loginAsAdmin(page);
    await page.goto('/admin/bestiary');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const dialog = await openFolio(page, IDS.builder);
    await dialog.getByTestId('builder-visual-relit').click();
    const visual = dialog.getByTestId('builder-folio-visual');
    await expect(visual).toHaveAttribute('data-mode', 'relit');
    await expect(visual).toHaveAttribute('data-frozen', '');
    await expect(dialog.getByTestId('builder-detail-state')).toContainText('frozen');
    await dialog.getByTestId('builder-visual-model').click();
    await expect(visual).toHaveAttribute('data-mode', 'model');
    await expect(visual).toHaveAttribute('data-frozen', '');
    await page.keyboard.press('Escape');

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const live = await openFolio(page, IDS.builder);
    await live.getByTestId('builder-visual-relit').click();
    await expect(live.getByTestId('builder-folio-visual')).not.toHaveAttribute('data-frozen');
    await page.evaluate(() => document.documentElement.setAttribute('data-static', ''));
    await expect(live.getByTestId('builder-folio-visual')).toHaveAttribute('data-frozen', '');
    await page.evaluate(() => document.documentElement.removeAttribute('data-static'));
    await expect(live.getByTestId('builder-folio-visual')).not.toHaveAttribute('data-frozen');
    await page.keyboard.press('Escape');

    const stale = await openFolio(page, IDS.stale);
    await stale.getByTestId('builder-visual-relit').click();
    await expect(stale.getByTestId('builder-folio-visual')).toHaveAttribute('data-frozen', '');
    await expect(stale.getByTestId('builder-folio-visual')).toHaveAttribute('data-faded', '');
    await expect(stale.getByTestId('builder-detail-state')).toBeVisible();
    await expect(stale.locator('.bestiary-builder-canvas')).toHaveCSS('filter', /grayscale/);
  });
});
