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

const CURSOR = 'opengrimoire:bestiary:last-visit:v1';
const HOUR = 60 * 60 * 1000;

async function seedDigest(request: APIRequestContext) {
  const init = await request.get('/api/bots?limit=1', { headers: { 'x-brain-map-key': E2E_BRAIN_MAP_SECRET } });
  expect(init.status()).toBe(200);
  const dbPath = process.env.OPENGRIMOIRE_DB_PATH ?? path.join(process.cwd(), 'data', 'opengrimoire.sqlite');
  const db = new Database(dbPath, { fileMustExist: true });
  const seeds = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'docs/examples/bot-profiles.seed.json'), 'utf8'),
  ) as Record<string, any>[];
  const now = Date.now();
  const time = (hours: number) => new Date(now - hours * HOUR).toISOString();

  try {
    db.pragma('busy_timeout = 5000');
    const profile = db.prepare(
      `INSERT INTO bot_profile_records
       (id, schema_version, bot_id, name, lane, current_work, active_routines_count, open_prs_json,
        pending_approvals_json, recent_trophies_json, skills_json, handoff_targets_json, sprite_ref,
        provenance, visibility, payload_hash, received_at)
       VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed', ?, ?, ?)`,
    );
    const status = db.prepare(
      `INSERT INTO team_status_records
       (id, schema_version, agent_id, name, task, state, blocker, waiting_flag, waiting_ask, source, received_at)
       VALUES (?, 1, ?, ?, ?, ?, ?, 0, NULL, 'manual', ?)`,
    );
    const addProfile = (entry: Record<string, any>, hours: number) => {
      profile.run(
        randomUUID(), entry.bot_id, entry.name, entry.lane, entry.current_work ?? null,
        entry.active_routines_count ?? null, JSON.stringify(entry.open_prs ?? []),
        JSON.stringify(entry.pending_approvals ?? []), JSON.stringify(entry.recent_trophies ?? []),
        JSON.stringify(entry.skills ?? []), JSON.stringify(entry.handoff_targets ?? []),
        entry.sprite_ref ?? null, entry.visibility ?? 'private', randomUUID(), time(hours),
      );
    };

    db.transaction(() => {
      const [builder, scout] = seeds;
      addProfile({ ...builder, current_work: 'Preparing a sample feature', pending_approvals: [], recent_trophies: [] }, 10);
      addProfile(scout, 10);
      status.run(randomUUID(), scout.bot_id, scout.name, 'Surveying sample entries', 'working', null, time(9));
      addProfile(builder, 6);
      addProfile(builder, 5);
      addProfile(builder, 4);
      status.run(randomUUID(), scout.bot_id, scout.name, 'Surveying sample entries', 'blocked', 'Waiting for a sample dependency', time(3));
      status.run(randomUUID(), scout.bot_id, scout.name, 'Surveying sample entries', 'working', null, time(2));
      addProfile({ ...scout, current_work: 'Surveying another sample' }, 1);
      status.run(randomUUID(), scout.bot_id, scout.name, 'Surveying another sample', 'blocked', 'Waiting for a sample review', time(0.5));
    })();
  } finally {
    db.close();
  }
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
  test('digest renders accessibly in ' + c.name, async ({ page, request }) => {
    await seedDigest(request);
    await page.setViewportSize({ width: c.width, height: c.height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await setAppTheme(page, c.theme);
    await loginAsAdmin(page);
    await page.goto('/admin/bestiary');

    const panel = page.getByTestId('bestiary-digest');
    await expect(panel.getByRole('heading', { name: 'Since you last checked' })).toBeVisible();
    await expect(panel.getByTestId('bestiary-digest-count')).toContainText(/recorded changes?/);
    await expect(panel.getByRole('heading', { name: /Needs Operator/ })).toBeVisible();
    await expect(panel).toContainText('Review sample change');
    await expect(panel).toContainText('Waiting for a sample review');
    await expect(panel).toContainText('Completed sample task');
    await expect(panel).toContainText('Elapsed human time');
    await expect(panel.locator('time').first()).toContainText(' CT');
    await expect(panel.getByTestId('bestiary-digest-routine')).toContainText('repeated');

    const headings = await panel.locator('.bestiary-digest-group h3').allTextContents();
    expect(headings[0]).toContain('Needs Operator');
    expect(headings[1]).toContain('Failures, blockers');
    expect(headings[2]).toContain('Completed work');

    if (c.theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
    else await expect(page.locator('html')).not.toHaveClass(/dark/);
    await expect(page.locator('section.bestiary')).toHaveCSS('background-color', 'rgb(12, 10, 9)');

    const overflow = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="bestiary-digest"]')!;
      const rect = panel.getBoundingClientRect();
      return {
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        panel: panel.scrollWidth - panel.clientWidth,
        left: rect.left,
        right: rect.right - document.documentElement.clientWidth,
      };
    });
    expect(overflow.page).toBeLessThanOrEqual(1);
    expect(overflow.panel).toBeLessThanOrEqual(1);
    expect(overflow.left).toBeGreaterThanOrEqual(0);
    expect(overflow.right).toBeLessThanOrEqual(1);

    const motion = await panel.evaluate((element) =>
      Array.from(element.querySelectorAll('*')).filter((child) => {
        const style = getComputedStyle(child);
        return style.animationName !== 'none' || style.transitionDuration.split(',').some((d) => parseFloat(d) > 0);
      }).length,
    );
    expect(motion).toBe(0);
    await expectAccessible(page);

    const dir = process.env.BESTIARY_SCREENSHOT_DIR;
    if (dir && (c.name === 'dark' || c.name === 'mobile-light')) {
      fs.mkdirSync(dir, { recursive: true });
      await panel.screenshot({ path: path.join(dir, 'bestiary-digest-' + c.name + '.png') });
    }
  });
}

test('digest intervals and visit cursor preserve the current view', async ({ page, request }) => {
  await seedDigest(request);
  await loginAsAdmin(page);
  const previous = new Date(Date.now() - 12 * HOUR).toISOString();
  await page.goto('/admin/bestiary');
  const panel = page.getByTestId('bestiary-digest');
  await expect(panel.getByTestId('bestiary-digest-count')).toBeVisible();
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), CURSOR)).not.toBeNull();

  await page.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: CURSOR, value: previous });
  await page.reload();
  await expect(panel.locator('.bestiary-digest-clocks time').first()).toHaveAttribute('datetime', previous);

  const intervals = panel.getByRole('group', { name: 'Digest interval' });
  for (const [label, window] of [['8 hours', '8h'], ['1 day', '24h'], ['1 week', '7d']]) {
    const response = page.waitForResponse((r) => {
      const url = new URL(r.url());
      return url.pathname === '/api/bots/digest' && url.searchParams.get('window') === window;
    });
    await intervals.getByRole('button', { name: label, exact: true }).click();
    expect((await response).status()).toBe(200);
    await expect(intervals.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.getByTestId('bestiary-digest-count')).toBeVisible();
  }

  await intervals.getByRole('button', { name: 'Since last visit' }).click();
  await expect(panel.locator('.bestiary-digest-clocks time').first()).toHaveAttribute('datetime', previous);
  const before = await panel.locator('.bestiary-digest-groups').innerText();
  const end = await panel.locator('.bestiary-digest-clocks time').nth(1).getAttribute('datetime');
  await panel.getByRole('button', { name: 'Mark checked now' }).click();
  await expect(panel).toContainText('this view stays as it is');
  expect(await page.evaluate((key) => localStorage.getItem(key), CURSOR)).toBe(end);
  expect(await panel.locator('.bestiary-digest-groups').innerText()).toBe(before);

  await page.reload();
  await expect(panel.locator('.bestiary-digest-clocks time').first()).toHaveAttribute('datetime', end!);

  const filters = page.getByRole('group', { name: 'Filter familiars' });
  await intervals.getByRole('button', { name: '1 day', exact: true }).click();
  await filters.getByLabel('Visibility').selectOption('public');
  await expect(panel).toContainText('Public changes across public familiars.');
  await expect(panel.getByTestId('bestiary-digest-count')).toBeVisible();
  await expect(panel).not.toContainText('Review sample change');
  await expect(panel).not.toContainText('Waiting for a sample review');
  await expect(panel).not.toContainText('Demo Scout');
  await expectAccessible(page);
});

test('digest handles loading, errors, empty results, and unavailable storage', async ({ page }) => {
  await page.addInitScript(() => {
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key: string) {
      if (key === 'opengrimoire:bestiary:last-visit:v1') throw new Error('storage unavailable');
      return original.call(this, key);
    };
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === 'opengrimoire:bestiary:last-visit:v1') throw new Error('storage unavailable');
      return set.call(this, key, value);
    };
  });
  await loginAsAdmin(page);

  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let mode: 'hold' | 'fail' | 'empty' = 'hold';
  await page.route('**/api/bots/digest?**', async (route) => {
    if (mode === 'hold' || mode === 'fail') {
      await gate;
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'storage_error' }) });
      return;
    }
    const now = new Date();
    const since = new Date(now.getTime() - 24 * HOUR);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        schema_version: 1,
        projection: 'operator',
        generated_at: now.toISOString(),
        interval: {
          window: '24h', since: since.toISOString(), until: now.toISOString(),
          timezone: 'America/Chicago', since_ct: 'Previous day CT', until_ct: 'Current day CT',
          elapsed_ms: 24 * HOUR, elapsed: '1 day', retention_gap: false,
        },
        recorded_changes: 0,
        counts: { needs_operator: 0, issues: 0, progress: 0, changes: 0 },
        routine: { total: 0, repeated_heartbeats: 0, minor_updates: 0 },
        items: [],
        truncated: false,
        coverage: { has_records: false, team_status_available: false, note: 'Recorded changes are based on stored records.' },
      }),
    });
  });

  await page.goto('/admin/bestiary');
  const panel = page.getByTestId('bestiary-digest');
  await expect(panel.getByText('Loading digest…')).toBeVisible();
  mode = 'fail';
  release();
  await expect(panel.getByRole('alert')).toContainText('Could not load the digest');
  await expectAccessible(page);

  mode = 'empty';
  await panel.getByRole('button', { name: 'Retry digest' }).click();
  await expect(panel).toContainText('No records available for this digest yet.');
  await expect(panel).toContainText('Browser storage is unavailable.');
  await panel.getByRole('button', { name: 'Mark checked now' }).click();
  await expect(panel).toContainText('Marked checked at');
  await expectAccessible(page);
});
