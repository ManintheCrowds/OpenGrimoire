import { randomUUID } from 'node:crypto';
import path from 'node:path';
import Database from 'better-sqlite3';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

import { loginAsAdmin } from './helpers/admin-login';
import { E2E_BRAIN_MAP_SECRET } from './helpers/e2e-secrets';

const IDS = {
  warden: 'demo-warden',
  scout: 'demo-wave1-scout',
  builder: 'demo-wave1-builder',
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
      { id: IDS.warden, name: 'Warden', lane: 'security', sprite: '/sprites/opengrimoire-agent/', state: 'working' },
      { id: IDS.scout, name: 'Wave Scout', lane: 'scout', sprite: '/sprites/opengrimoire-agent/', state: 'working' },
      { id: IDS.builder, name: 'Wave Builder', lane: 'builder', sprite: '/sprites/opengrimoire-agent/', state: 'idle' },
    ];
    const profile = db.prepare(
      'INSERT INTO bot_profile_records (id, schema_version, bot_id, name, lane, current_work, active_routines_count, open_prs_json, pending_approvals_json, skills_json, sprite_ref, provenance, visibility, payload_hash, received_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const status = db.prepare(
      'INSERT INTO team_status_records (id, schema_version, agent_id, name, topic, task, state, blocker, waiting_flag, waiting_ask, last_activity_at, source, received_at) VALUES (?, 1, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?)',
    );
    db.transaction(() => {
      for (const f of fixtures) {
        const received = new Date(now).toISOString();
        profile.run(
          randomUUID(),
          f.id,
          f.name,
          f.lane,
          'Watching the Wave 1 folio',
          1,
          JSON.stringify([]),
          JSON.stringify([]),
          JSON.stringify(['wave1']),
          f.sprite,
          'seed',
          'private',
          randomUUID(),
          received,
        );
        status.run(randomUUID(), f.id, f.name, 'Watching the Wave 1 folio', f.state, null, 0, null, 'manual', received);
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

test.describe('Wave 1 folio visual modes', () => {
  test('opens Warden in Pixel mode and loads per-bot Relit and 3D assets', async ({ page, request }) => {
    await seed(request);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    const detailRequests: string[] = [];
    page.on('request', (req) => {
      const pathname = new URL(req.url()).pathname;
      if (
        pathname.includes('/sprites/opengrimoire-agent-detail/') ||
        pathname.endsWith('/warden.glb') ||
        pathname.endsWith('/builder.glb')
      ) {
        detailRequests.push(pathname);
      }
    });

    await loginAsAdmin(page);
    await page.goto('/admin/bestiary');

    const scout = await openFolio(page, IDS.scout);
    await expect(scout.getByTestId('builder-folio-visual')).toHaveCount(0);
    await expect(scout.getByTestId('folio-design-pill')).toHaveCount(0);
    await page.keyboard.press('Escape');

    const builder = await openFolio(page, IDS.builder);
    await expect(builder.getByTestId('builder-folio-visual')).toHaveAttribute('data-design', 'builder');
    await expect(builder.getByTestId('folio-design-pill')).toHaveCount(0);
    await page.keyboard.press('Escape');

    const dialog = await openFolio(page, IDS.warden);
    const visual = dialog.getByTestId('builder-folio-visual');
    await expect(dialog.getByTestId('folio-design-pill')).toHaveText('Character · Warden');
    await expect(visual).toHaveAttribute('data-mode', 'pixel');
    await expect(visual).toHaveAttribute('data-design', 'warden');
    await expect(dialog.getByTestId('builder-visual-pixel')).toHaveAttribute('aria-checked', 'true');
    await expect(dialog.getByTestId('builder-detail-canvas')).toHaveCount(0);
    expect(detailRequests).toEqual([]);

    await dialog.getByTestId('builder-visual-relit').click();
    await expect(visual).toHaveAttribute('data-mode', 'relit');
    await expect(dialog.getByTestId('builder-detail-canvas')).toBeVisible();
    await expect
      .poll(() => detailRequests.some((url) => url.includes('/opengrimoire-agent-detail/warden/') && url.includes('albedo.png')))
      .toBe(true);
    expect(detailRequests.some((url) => url.includes('/opengrimoire-agent-detail/builder/'))).toBe(false);
    expect(detailRequests.some((url) => url.endsWith('/warden.glb') || url.endsWith('/builder.glb'))).toBe(false);

    await dialog.getByTestId('builder-visual-model').click();
    await expect(visual).toHaveAttribute('data-mode', 'model');
    await expect(dialog.getByTestId('builder-detail-canvas')).toBeVisible();
    await expect.poll(() => detailRequests.some((url) => url.endsWith('/warden.glb'))).toBe(true);
    expect(detailRequests.some((url) => url.endsWith('/builder.glb'))).toBe(false);

    await dialog.getByTestId('builder-visual-pixel').click();
    await expect(visual).toHaveAttribute('data-mode', 'pixel');
    await expect(dialog.getByTestId('builder-detail-canvas')).toHaveCount(0);
  });
});
