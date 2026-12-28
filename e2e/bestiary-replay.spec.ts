import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { AxeBuilder } from '@axe-core/playwright';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

import { loginAsAdmin } from './helpers/admin-login';
import { violationSummary } from './helpers/axe';
import { E2E_BRAIN_MAP_SECRET } from './helpers/e2e-secrets';
import { setAppTheme } from './helpers/theme';

const HOUR = 60 * 60 * 1000;

async function seedReplay(request: APIRequestContext) {
  const init = await request.get('/api/bots?limit=1', { headers: { 'x-brain-map-key': E2E_BRAIN_MAP_SECRET } });
  expect(init.status()).toBe(200);
  const dbPath = process.env.OPENGRIMOIRE_DB_PATH ?? path.join(process.cwd(), 'data', 'opengrimoire.sqlite');
  const db = new Database(dbPath, { fileMustExist: true });
  const suffix = randomUUID().slice(0, 8).replace(/[0-9a-f]/g, (ch) => String.fromCharCode(97 + parseInt(ch, 16)));
  const bot = 'replay-demo-' + suffix;
  const now = Date.now();
  const time = (hours: number) => new Date(now - hours * HOUR).toISOString();
  try {
    db.pragma('busy_timeout = 5000');
    db.transaction(() => {
      const status = db.prepare(
        "INSERT INTO team_status_records (id, schema_version, agent_id, name, task, state, blocker, source, received_at) VALUES (?, 1, ?, 'Replay Demo', ?, ?, ?, 'manual', ?)",
      );
      status.run('old-' + suffix, bot, 'Earlier sample task', 'idle', null, time(24 * 120));
      db.prepare(
        "INSERT INTO bot_profile_records (id, schema_version, bot_id, name, lane, current_work, provenance, visibility, payload_hash, received_at) VALUES (?, 1, ?, 'Replay Demo', 'builder', 'Preparing a sample feature', 'seed', 'public', ?, ?)",
      ).run('profile-' + suffix, bot, randomUUID(), time(5));
      status.run('blocked-' + suffix, bot, 'Preparing a sample feature', 'blocked', 'Waiting for a sample decision', time(4));
      db.prepare(
        "INSERT INTO clarification_requests (id, question_spec, status, resolution, agent_metadata, created_at, updated_at, resolved_at) VALUES (?, '{}', 'answered', '{}', ?, ?, ?, ?)",
      ).run('decision-' + suffix, JSON.stringify({ agent_id: bot }), time(3.5), time(3), time(3));
      status.run('working-' + suffix, bot, 'Preparing a sample feature', 'working', null, time(2));
    })();
  } finally {
    db.close();
  }
  return { bot, suffix };
}

async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).include('.bestiary').analyze();
  expect(violations, violationSummary(violations)).toEqual([]);
}

const cases = [
  { name: 'dark', theme: 'dark' as const, width: 1440, height: 1000 },
  { name: 'light', theme: 'light' as const, width: 1440, height: 1000 },
  { name: 'mobile-dark', theme: 'dark' as const, width: 375, height: 812 },
  { name: 'mobile-light', theme: 'light' as const, width: 375, height: 812 },
];

for (const c of cases) {
  test('replay scrubber renders accessibly in ' + c.name, async ({ page, request }) => {
    const { bot, suffix } = await seedReplay(request);
    const external: string[] = [];
    const writes: string[] = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (['http:', 'https:'].includes(url.protocol) && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
        external.push(req.url());
      }
      if (url.pathname.startsWith('/api/bots') && req.method() !== 'GET') {
        writes.push(req.method() + ' ' + url.pathname);
      }
    });

    await page.setViewportSize({ width: c.width, height: c.height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await setAppTheme(page, c.theme);
    await loginAsAdmin(page);
    await page.goto('/admin/bestiary');
    await page.getByTestId('bestiary-card-' + bot).click();

    const replay = page.getByTestId('bestiary-drawer').getByTestId('bestiary-replay');
    await expect(replay.getByRole('heading', { name: 'Temporal replay' })).toBeVisible({ timeout: 15000 });
    await expect(replay).toContainText('READ-ONLY REPLAY');
    const slider = replay.getByRole('slider', { name: /Timeline position/ });
    await expect(slider).toHaveValue('3');
    const inspector = replay.getByTestId('bestiary-replay-inspector');
    await expect(inspector).toContainText('working-' + suffix);
    const banner = replay.getByTestId('bestiary-replay-banner');
    const previousAnchor = replay.getByRole('button', { name: 'Prev Anchor' });
    const nextAnchor = replay.getByRole('button', { name: 'Next Anchor' });
    await expect(banner).toHaveCount(0);
    await expect(nextAnchor).toBeDisabled();
    await expect(previousAnchor).toBeEnabled();

    await previousAnchor.click();
    await expect(slider).toHaveValue('2');
    await expect(inspector).toContainText('Human decision anchor');
    await expect(banner).toContainText(/REPLAYING · .+ CT/);
    await expect(previousAnchor).toBeDisabled();
    await expect(nextAnchor).toBeDisabled();
    await expect(replay).toHaveAttribute('data-static', '');
    await expect(page.getByTestId('bestiary-drawer')).toHaveAttribute('data-static', '');

    await banner.getByRole('button', { name: 'Return to LIVE' }).click();
    await expect(slider).toHaveValue('3');
    await expect(banner).toHaveCount(0);
    await expect(page.getByTestId('bestiary-drawer')).not.toHaveAttribute('data-static', '');
    await expect(slider).toBeFocused();

    await slider.press('Home');
    await expect(previousAnchor).toBeDisabled();
    await expect(nextAnchor).toBeEnabled();
    await nextAnchor.click();
    await expect(slider).toHaveValue('2');
    await slider.press('Home');
    await slider.press('Shift+ArrowRight');
    await expect(slider).toHaveValue('2');
    await banner.getByRole('button', { name: 'Return to LIVE' }).click();
    await expect(slider).toHaveValue('3');

    await replay.getByRole('button', { name: 'Previous event' }).click();
    await expect(slider).toHaveValue('2');
    await expect(inspector).toContainText('Human decision anchor');
    await expect(inspector).toContainText('clarification_requests:decision-' + suffix);
    await expect(inspector).toContainText('human_decision');
    await expect(inspector.locator('time').first()).toContainText(' CT');

    await slider.focus();
    await slider.press('Home');
    await expect(slider).toHaveValue('0');
    await expect(inspector).toContainText('profile-' + suffix);
    await slider.press('ArrowRight');
    await expect(slider).toHaveValue('1');
    await expect(inspector).toContainText('Waiting for a sample decision');

    await replay.getByRole('button', { name: 'Next event' }).click();
    await expect(slider).toHaveValue('2');
    const markers = replay.getByRole('list', { name: 'Replay timeline events' }).getByRole('button');
    await expect(markers).toHaveCount(4);
    await markers.nth(3).click();
    await expect(markers.nth(3)).toHaveAttribute('aria-current', 'step');
    await expect(slider).toHaveValue('3');

    await replay.getByLabel('Replay interval').selectOption('180d');
    await expect(markers).toHaveCount(5);
    const retention = replay.getByTestId('bestiary-replay-retention');
    await expect(retention).toBeVisible();
    await expect(retention).toContainText('Retention gap');
    await expect(retention).toContainText('90 days');
    await expect(retention).toContainText('Team status has no expiration');
    await expect(replay).toContainText('90-day profile retention boundary');

    await markers.nth(3).click();
    await expect(inspector).toContainText('Human decision anchor');

    if (c.theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
    else await expect(page.locator('html')).not.toHaveClass(/dark/);

    const overflow = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="bestiary-replay"]')!;
      const drawer = document.querySelector('[data-testid="bestiary-drawer"]')!;
      const rect = panel.getBoundingClientRect();
      return {
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        panel: panel.scrollWidth - panel.clientWidth,
        drawer: drawer.scrollWidth - drawer.clientWidth,
        left: rect.left,
        right: rect.right - document.documentElement.clientWidth,
      };
    });
    expect(overflow.page).toBeLessThanOrEqual(1);
    expect(overflow.panel).toBeLessThanOrEqual(1);
    expect(overflow.drawer).toBeLessThanOrEqual(1);
    expect(overflow.left).toBeGreaterThanOrEqual(0);
    expect(overflow.right).toBeLessThanOrEqual(1);

    const motion = await replay.evaluate((element) =>
      Array.from(element.querySelectorAll('*')).filter((child) => {
        const style = getComputedStyle(child);
        return style.animationName !== 'none' || style.transitionDuration.split(',').some((d) => parseFloat(d) > 0);
      }).length,
    );
    expect(motion).toBe(0);
    await expectAccessible(page);

    const dir = process.env.BESTIARY_SCREENSHOT_DIR;
    if (dir) {
      fs.mkdirSync(dir, { recursive: true });
      await replay.evaluate((element) => element.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: path.join(dir, 'bestiary-replay-' + c.name + '.png') });
      await replay.locator('.bestiary-replay-scrubber').screenshot({
        path: path.join(dir, 'bestiary-replay-controls-' + c.name + '.png'),
      });
    }

    await expect(replay.getByTestId('bestiary-replay-clamped')).toHaveCount(0);
    await page.route('**/api/bots/' + bot + '/replay?**', async (route) => {
      const url = new URL(route.request().url());
      url.searchParams.delete('window');
      url.searchParams.set('since', '1970-01-01T00:00:00.000Z');
      const response = await route.fetch({ url: url.toString() });
      await route.fulfill({ response });
    });
    await replay.getByLabel('Replay interval').selectOption('365d');
    const clamped = replay.getByTestId('bestiary-replay-clamped');
    await expect(clamped).toBeVisible();
    await expect(clamped).toContainText('Requested start moved forward');
    await expect(clamped).toContainText('365 days');
    await expect(retention).toContainText('Retention gap');
    await expect(retention).not.toContainText('Requested start moved forward');
    await expect(replay).not.toContainText('This replay is truncated');
    await expectAccessible(page);
    expect(await replay.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await page.unroute('**/api/bots/' + bot + '/replay?**');

    await replay.getByLabel('Replay scope').selectOption('workspace');
    await expect(replay.getByRole('list', { name: 'Replay timeline events' })).toContainText('Replay Demo');
    expect(writes).toEqual([]);
    expect(external).toEqual([]);
  });
}

test('public replay hides human decisions and recovers from a loading error', async ({ page, request }) => {
  const { bot } = await seedReplay(request);
  await loginAsAdmin(page);
  let fail = true;
  await page.route('**/api/bots/' + bot + '/replay?**', async (route) => {
    if (fail) {
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'storage_error' }) });
      return;
    }
    await route.continue();
  });
  await page.goto('/admin/bestiary');
  const filters = page.getByRole('group', { name: 'Filter familiars' });
  await filters.getByLabel('Visibility').selectOption('public');
  await page.getByTestId('bestiary-card-' + bot).click();
  const replay = page.getByTestId('bestiary-drawer').getByTestId('bestiary-replay');
  await expect(replay.getByRole('alert')).toContainText('Could not load the replay');
  fail = false;
  await replay.getByRole('button', { name: 'Retry replay' }).click();
  await expect(replay).toContainText('Public projection. Human decisions and internal details are hidden.');
  await expect(replay).not.toContainText('Waiting for a sample decision');
  await expect(replay).not.toContainText('Operator decision: clarification resolved');
  await expect(replay.getByRole('button', { name: 'Prev Anchor' })).toBeDisabled();
  await expect(replay.getByRole('button', { name: 'Next Anchor' })).toBeDisabled();
  await expect(replay.getByTestId('bestiary-replay-inspector')).toContainText('Synthetic');
  await expectAccessible(page);
});
