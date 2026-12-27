import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { AxeBuilder } from '@axe-core/playwright';
import { test, expect, type APIRequestContext, type Locator, type Page, type TestInfo } from '@playwright/test';

import { loginAsAdmin } from './helpers/admin-login';
import { violationSummary } from './helpers/axe';
import { E2E_BRAIN_MAP_SECRET } from './helpers/e2e-secrets';
import { setAppTheme } from './helpers/theme';

const IDS = {
  builder: 'demo-folio-builder',
  scout: 'demo-folio-scout',
  security: 'demo-folio-security',
  creative: 'demo-folio-creative',
  research: 'demo-folio-research',
};

async function seed(request: APIRequestContext) {
  // Initialize the server's database through the authenticated API.
  const init = await request.get('/api/bots?limit=1', { headers: { 'x-brain-map-key': E2E_BRAIN_MAP_SECRET } });
  expect(init.status()).toBe(200);

  const dbPath = process.env.OPENGRIMOIRE_DB_PATH ?? path.join(process.cwd(), 'data', 'opengrimoire.sqlite');
  const db = new Database(dbPath, { fileMustExist: true });
  try {
    db.pragma('busy_timeout = 5000');
    const now = Date.now();
    const fixtures = [
      { id: IDS.builder, name: 'Demo Builder', lane: 'builder', state: 'working', waiting: true, age: 0, visibility: 'public' },
      { id: IDS.scout, name: 'Demo Scout', lane: 'scout', state: 'working', waiting: false, age: 0, visibility: 'private' },
      { id: IDS.security, name: 'Demo Sentinel', lane: 'security', state: 'blocked', waiting: false, age: 0, visibility: 'private' },
      { id: IDS.creative, name: 'Demo Artist', lane: 'creative', state: 'idle', waiting: false, age: 0, visibility: 'private' },
      { id: IDS.research, name: 'Demo Researcher', lane: 'other', state: 'working', waiting: false, age: 180, visibility: 'private' },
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
        const waiting = f.waiting;
        profile.run(
          randomUUID(),
          f.id,
          f.name,
          f.lane,
          'Preparing a sample entry',
          2,
          JSON.stringify([{ repo: 'OpenGrimoire', number: 1, draft: true, ci_state: 'success' }]),
          JSON.stringify(
            waiting
              ? [{
                  id: 'demo-approval',
                  kind: 'pr_merge',
                  summary: 'Review sample change',
                  target: { type: 'github_pr', repo: 'OpenGrimoire', number: 1 },
                  created_at: received,
                }]
              : [],
          ),
          JSON.stringify(['testing']),
          f.lane === 'creative' ? 'sigil:creative' : '/sprites/opengrimoire-agent/',
          'seed',
          f.visibility,
          randomUUID(),
          received,
        );
        status.run(
          randomUUID(),
          f.id,
          f.name,
          'Reviewing sample work',
          f.state,
          f.state === 'blocked' ? 'Waiting for a sample dependency' : null,
          waiting ? 1 : 0,
          waiting ? 'Review sample change' : null,
          'manual',
          received,
        );
      }
    })();
  } finally {
    db.close();
  }
}

function card(page: Page, id: string): Locator {
  return page.getByTestId('bestiary-card-' + id);
}

async function animation(locator: Locator) {
  return locator.locator('.agent-sprite').evaluate((element) => {
    const style = getComputedStyle(element);
    return { name: style.animationName, position: style.backgroundPositionX };
  });
}

async function expectFrozen(locator: Locator) {
  await expect.poll(() => animation(locator)).toEqual({ name: 'none', position: '0px' });
}

async function expectAnimated(locator: Locator) {
  await expect.poll(async () => (await animation(locator)).name).toBe('agent-sprite-frames');
}

async function axe(page: Page) {
  const { violations } = await new AxeBuilder({ page }).include('.bestiary').analyze();
  const serious = violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
  expect(serious, violationSummary(serious)).toEqual([]);
  expect(violations, violationSummary(violations)).toEqual([]);
}

async function screenshot(page: Page, testInfo: TestInfo, name: string) {
  const dir = process.env.BESTIARY_SCREENSHOT_DIR;
  const file = dir ? path.join(dir, name + '.png') : testInfo.outputPath(name + '.png');
  if (dir) fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: file, fullPage: true });
}

test('redirects visitors without an operator session', async ({ page }) => {
  const botRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/bots')) botRequests.push(request.url());
  });
  await page.goto('/admin/bestiary');
  await expect(page).toHaveURL(/\/login/, { timeout: 15000 });
  expect(botRequests).toEqual([]);
});

for (const theme of ['dark', 'light'] as const) {
  test('Bestiary grid and folio in ' + theme + ' app theme', async ({ page, context, request, baseURL }, testInfo) => {
    await seed(request);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await setAppTheme(page, theme);

    const external: string[] = [];
    const mutations: string[] = [];
    const origin = new URL(baseURL ?? 'http://localhost:3001').origin;
    let monitoring = false;
    context.on('request', (req) => {
      if (!monitoring) return;
      const url = req.url();
      if (url.startsWith('data:') || url.startsWith('blob:')) return;
      const parsed = new URL(url);
      const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
      if (parsed.origin !== origin && !loopback) external.push(url);
      if (parsed.pathname.startsWith('/api/bots') && req.method() !== 'GET') mutations.push(req.method() + ' ' + parsed.pathname);
    });
    page.on('websocket', (ws) => {
      const parsed = new URL(ws.url());
      if (!['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) external.push(ws.url());
    });

    await loginAsAdmin(page);
    monitoring = true;
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    await nav.getByRole('link', { name: 'Bestiary' }).click();
    await expect(page).toHaveURL(/\/admin\/bestiary$/);

    const plate = page.locator('section.bestiary[data-theme="grimoire-gold"]');
    await expect(plate.getByRole('heading', { name: 'The Bestiary' })).toBeVisible();
    if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
    else await expect(page.locator('html')).not.toHaveClass(/dark/);
    await expect(plate).toHaveCSS('background-color', 'rgb(12, 10, 9)');

    await expect(page.getByTestId('bestiary-seed-banner')).toContainText('SEED DATA · NOT LIVE');
    const builder = card(page, IDS.builder);
    const scout = card(page, IDS.scout);
    const stale = card(page, IDS.research);
    await expect(builder).toContainText('Needs Andre');
    await expect(builder).toContainText('SEED');
    await expect(stale).toContainText('STALE');
    await expect(stale.locator('.bestiary-stage-lane [data-sigil]')).toHaveAttribute('data-sigil', 'fallback');

    const sprite = scout.locator('.agent-sprite');
    await expect(sprite).toHaveCSS('width', '64px');
    await expect(sprite).toHaveCSS('height', '64px');
    await page.mouse.move(0, 0);
    await expectFrozen(scout);
    await scout.hover();
    await expectAnimated(scout);
    await page.mouse.move(0, 0);
    await expectFrozen(scout);
    await scout.focus();
    await expectAnimated(scout);
    await stale.focus();
    await expectFrozen(stale);
    await stale.blur();

    await axe(page);
    await screenshot(page, testInfo, 'bestiary-' + theme + '-grid');

    // Filters are sent to the API and applied by the server.
    const filters = page.getByRole('group', { name: 'Filter familiars' });
    await filters.getByLabel('Lane').selectOption('scout');
    await expect(builder).toHaveCount(0);
    await expect(scout).toBeVisible();
    await filters.getByLabel('Status').selectOption('stale');
    await expect(scout).toHaveCount(0);
    await filters.getByRole('button', { name: 'Clear filters' }).click();
    await expect(builder).toBeVisible();

    await filters.getByLabel('Pending approvals').selectOption('true');
    await expect(builder).toBeVisible();
    await expect(scout).toHaveCount(0);

    await filters.getByLabel('Visibility').selectOption('public');
    await expect(filters.getByLabel('Pending approvals')).toBeDisabled();
    await expect(builder).toBeVisible();
    await expect(scout).toHaveCount(0);
    await expect(builder).not.toContainText('Preparing a sample entry');
    await builder.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Public projection');
    await expect(dialog).not.toContainText('Reviewing sample work');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await filters.getByRole('button', { name: 'Clear filters' }).click();

    await builder.click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Reviewing sample work');
    await expect(dialog.getByRole('link', { name: /OpenGrimoire #1/ }).first()).toHaveAttribute(
      'href',
      'https://github.com/ManintheCrowds/OpenGrimoire/pull/1',
    );
    await expect(dialog).toContainText('Active routines');
    await expect(dialog).toContainText('ADVISORY · Andre decides');
    await expect(dialog.getByRole('button', { name: /approve|deny|reject|merge/i })).toHaveCount(0);
    await expect(dialog.locator('.agent-sprite')).toHaveCSS('width', '128px');
    await expect(dialog.locator('.agent-sprite')).toHaveCSS('height', '128px');
    await expectAnimated(dialog);
    await expectFrozen(scout);
    await expect(dialog.getByRole('button', { name: 'Close folio' })).toBeFocused();

    await axe(page);
    await screenshot(page, testInfo, 'bestiary-' + theme + '-drawer');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expectFrozen(dialog);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expectAnimated(dialog);
    await page.evaluate(() => document.documentElement.setAttribute('data-static', ''));
    await expectFrozen(dialog);
    await page.evaluate(() => document.documentElement.removeAttribute('data-static'));

    // Keep keyboard focus inside the modal.
    await dialog.getByRole('button', { name: 'Close folio' }).focus();
    await page.keyboard.press('Shift+Tab');
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Close folio' })).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(builder).toBeFocused();

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expectFrozen(builder);

    expect(external).toEqual([]);
    expect(mutations).toEqual([]);
  });
}

test('shared navigation wraps without horizontal overflow on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto('/login');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav.getByRole('link', { name: 'Bestiary' })).toBeVisible();
  const size = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(size.scrollWidth).toBeLessThanOrEqual(size.clientWidth + 1);
});
