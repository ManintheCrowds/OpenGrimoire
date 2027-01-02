import { randomUUID } from 'node:crypto';
import path from 'node:path';
import Database from 'better-sqlite3';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

import { loginAsAdmin } from './helpers/admin-login';
import { E2E_BRAIN_MAP_SECRET } from './helpers/e2e-secrets';

const WARDEN = 'demo-design-warden';
const SCOUT = 'demo-design-scout';

async function seed(request: APIRequestContext) {
  const init = await request.get('/api/bots?limit=1', { headers: { 'x-brain-map-key': E2E_BRAIN_MAP_SECRET } });
  expect(init.status()).toBe(200);

  const dbPath = process.env.OPENGRIMOIRE_DB_PATH ?? path.join(process.cwd(), 'data', 'opengrimoire.sqlite');
  const db = new Database(dbPath, { fileMustExist: true });
  try {
    db.pragma('busy_timeout = 5000');
    db.prepare('DELETE FROM bot_design_overrides WHERE bot_id IN (?, ?)').run(WARDEN, SCOUT);
    const now = new Date().toISOString();
    const profile = db.prepare(
      'INSERT INTO bot_profile_records (id, schema_version, bot_id, name, lane, current_work, active_routines_count, open_prs_json, pending_approvals_json, skills_json, sprite_ref, provenance, visibility, payload_hash, received_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const status = db.prepare(
      'INSERT INTO team_status_records (id, schema_version, agent_id, name, topic, task, state, blocker, waiting_flag, waiting_ask, last_activity_at, source, received_at) VALUES (?, 1, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?)',
    );
    db.transaction(() => {
      for (const fixture of [
        { id: WARDEN, name: 'Warden', lane: 'security' },
        { id: SCOUT, name: 'Design Scout', lane: 'scout' },
      ]) {
        profile.run(
          randomUUID(),
          fixture.id,
          fixture.name,
          fixture.lane,
          'Watching the design folio',
          1,
          JSON.stringify([]),
          JSON.stringify([]),
          JSON.stringify(['design']),
          '/sprites/opengrimoire-agent/',
          'seed',
          'private',
          randomUUID(),
          now,
        );
        status.run(randomUUID(), fixture.id, fixture.name, 'Watching the design folio', 'working', null, 0, null, 'manual', now);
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

test.describe('Folio design customizer', () => {
  test('opens Pixel first, keeps Wave 1 untinted, and saves an operator override', async ({ page, request }) => {
    await seed(request);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await loginAsAdmin(page);
    await page.goto('/admin/bestiary');

    const writes: string[] = [];
    page.on('request', (req) => {
      if (req.method() === 'PUT' || req.method() === 'DELETE') writes.push(req.method() + ' ' + new URL(req.url()).pathname);
    });

    const dialog = await openFolio(page, WARDEN);
    const visual = dialog.getByTestId('builder-folio-visual');
    await expect(visual).toHaveAttribute('data-mode', 'pixel');
    await expect(visual).toHaveAttribute('data-tint', '0');
    await expect(dialog.getByTestId('builder-detail-canvas')).toHaveCount(0);

    await dialog.getByTestId('folio-design-toggle').click();
    await expect(dialog.getByTestId('folio-design-panel')).toBeVisible();
    await dialog.getByTestId('folio-design-kit').selectOption('spirit-owl');
    await dialog.getByTestId('builder-visual-relit').click();
    await expect(visual).toHaveAttribute('data-mode', 'relit');
    await expect(visual).toHaveAttribute('data-tint', '1');
    await dialog.getByTestId('builder-visual-model').click();
    await expect(visual).toHaveAttribute('data-mode', 'model');

    await dialog.getByTestId('folio-design-save').click();
    await expect.poll(() => writes.some((entry) => entry.includes('/design'))).toBe(true);

    await dialog.getByTestId('folio-design-reset').click();
    await expect.poll(() => writes.filter((entry) => entry.startsWith('DELETE')).length).toBeGreaterThan(0);
  });
});
