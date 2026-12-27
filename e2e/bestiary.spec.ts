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
    await expect(builder).toContainText('NEEDS OPERATOR');
    await expect(builder).toContainText('Review sample change');
    await expect(builder).not.toContainText('SEED');
    await expect(plate.locator('.bestiary-card .bestiary-card-banner')).toHaveCount(0);
    await expect(stale).toContainText('STALE');
    expect(((await stale.innerText()).match(/STALE/g) ?? []).length).toBe(1);
    await expect(card(page, IDS.security)).toContainText('Waiting for a sample dependency');

    const artist = card(page, IDS.creative).locator('.agent-sprite');
    await expect(artist).toHaveCSS('width', '64px');
    await expect(artist).toHaveCSS('height', '64px');
    await expect(card(page, IDS.creative).locator('.agent-sprite-root')).toHaveAttribute('data-sprite-state', 'standby');

    await expect(plate).toHaveCSS('border-top-color', 'rgb(142, 117, 56)');
    await expect(plate).toHaveCSS('border-top-width', '1px');
    const bounds = await plate.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const nav = document.querySelector('nav[aria-label="Main navigation"]')?.getBoundingClientRect();
      return { left: rect.left, width: rect.width, top: rect.top, navBottom: nav?.bottom ?? 0, viewport: document.documentElement.clientWidth };
    });
    expect(Math.abs(bounds.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(bounds.width - bounds.viewport)).toBeLessThanOrEqual(1);
    expect(Math.abs(bounds.top - bounds.navBottom)).toBeLessThanOrEqual(2);

    const freshnessOffsets = () =>
      plate.locator('.bestiary-card').evaluateAll((cards) =>
        cards.map((element) => {
          const fresh = element.querySelector('.bestiary-card-freshness')!;
          return Math.round(fresh.getBoundingClientRect().top - element.getBoundingClientRect().top);
        }),
      );
    const offsets = await freshnessOffsets();
    expect(Math.max(...offsets) - Math.min(...offsets)).toBeLessThanOrEqual(2);

    // Wider fallback fonts can wrap card names; freshness must remain aligned.
    await builder.locator('.bestiary-card-name').evaluate((element) => {
      (element as HTMLElement).style.fontSize = '40px';
    });
    const wrappedOffsets = await freshnessOffsets();
    expect(Math.max(...wrappedOffsets) - Math.min(...wrappedOffsets)).toBeLessThanOrEqual(2);
    await builder.locator('.bestiary-card-name').evaluate((element) => {
      (element as HTMLElement).style.removeProperty('font-size');
    });

    for (const element of await plate.locator('.bestiary-card').all()) {
      const cardBox = (await element.boundingBox())!;
      const stage = (await element.locator('.bestiary-stage').boundingBox())!;
      const badge = (await element.locator('.bestiary-stage-lane').boundingBox())!;
      expect(cardBox.x + cardBox.width - (badge.x + badge.width)).toBeLessThanOrEqual(20);
      expect(badge.y - cardBox.y).toBeLessThanOrEqual(20);
      const overlap =
        badge.x < stage.x + stage.width && badge.x + badge.width > stage.x &&
        badge.y < stage.y + stage.height && badge.y + badge.height > stage.y;
      expect(overlap).toBe(false);
    }
    await expect(plate.getByTestId('bestiary-last-updated')).toContainText('Last updated');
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
    await expect(dialog).toContainText('ADVISORY · Operator decides');
    await expect(dialog.locator('.bestiary-folio-meta')).toContainText('seen just now');
    await expect(dialog.locator('.bestiary-folio-badges')).not.toContainText('seen just now');
    await expect(dialog.locator('time').first()).toContainText(' CT');
    await expect(dialog.getByRole('button', { name: /approve|deny|reject|merge/i })).toHaveCount(0);
    await expect(dialog.locator('.agent-sprite')).toHaveCSS('width', '128px');
    await expect(dialog.locator('.agent-sprite')).toHaveCSS('height', '128px');
    await expectAnimated(dialog);
    await expectFrozen(scout);
    await expect(dialog.getByRole('button', { name: 'Close folio' })).toBeFocused();

    await dialog.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const drawerBox = (await dialog.boundingBox())!;
    const closeBox = (await dialog.getByRole('button', { name: 'Close folio' }).boundingBox())!;
    expect(await dialog.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(closeBox.y).toBeGreaterThanOrEqual(drawerBox.y);
    expect(closeBox.y + closeBox.height).toBeLessThanOrEqual(drawerBox.y + 100);
    await dialog.evaluate((element) => {
      element.scrollTop = 0;
    });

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

test('Bestiary triage, refresh, retry and cross-page handoff', async ({ page, context, request, baseURL }) => {
  await seed(request);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const external: string[] = [];
  const mutations: string[] = [];
  const origin = new URL(baseURL ?? 'http://localhost:3001').origin;
  let monitoring = false;
  context.on('request', (req) => {
    if (!monitoring) return;
    const url = req.url();
    if (url.startsWith('data:') || url.startsWith('blob:')) return;
    const parsed = new URL(url);
    if (parsed.origin !== origin && !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) external.push(url);
    if (parsed.pathname.startsWith('/api/bots') && req.method() !== 'GET') mutations.push(req.method());
  });
  await page.clock.install();
  await loginAsAdmin(page);
  monitoring = true;
  await page.goto('/admin/bestiary');

  const builder = card(page, IDS.builder);
  const scout = card(page, IDS.scout);
  const sentinel = card(page, IDS.security);
  const stale = card(page, IDS.research);
  await expect(builder).toBeVisible();
  const kpis = page.getByRole('group', { name: 'Filter by summary' });

  const blocked = kpis.getByRole('button', { name: /^Blocked/ });
  await blocked.click();
  await expect(blocked).toHaveAttribute('aria-pressed', 'true');
  await expect(sentinel).toBeVisible();
  await expect(builder).toHaveCount(0);

  await kpis.getByRole('button', { name: /^Needs operator/i }).click();
  await expect(builder).toBeVisible();
  await expect(sentinel).toHaveCount(0);

  await kpis.getByRole('button', { name: /^Stale\/Offline/i }).click();
  await expect(stale).toBeVisible();
  await expect(builder).toHaveCount(0);

  await kpis.getByRole('button', { name: /^Active now/i }).click();
  await expect(scout).toBeVisible();
  await expect(stale).toHaveCount(0);

  await kpis.getByRole('button', { name: /^Familiars/ }).click();
  await expect(stale).toBeVisible();
  await expect(kpis.getByRole('button', { name: /^Familiars/ })).toHaveAttribute('aria-pressed', 'true');

  const listRoute = (url: URL) => url.pathname === '/api/bots';
  let release: () => void = () => {};
  let gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(listRoute, async (route) => {
    await gate;
    await route.continue();
  });
  await blocked.click();
  await expect(page.locator('#bestiary-results')).toHaveAttribute('aria-busy', 'true');
  await expect(builder).toBeVisible();
  release();
  await expect(builder).toHaveCount(0);
  await expect(sentinel).toBeVisible();
  await page.unroute(listRoute);

  await page.route(listRoute, (route) =>
    route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'internal_error' }) }),
  );
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.locator('.bestiary-error')).toContainText('Could not load the Bestiary');
  await expect(sentinel).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Bestiary pages' })).toBeVisible();
  await axe(page);
  await page.unroute(listRoute);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('.bestiary-error')).toHaveCount(0);
  await expect(sentinel).toBeVisible();

  await kpis.getByRole('button', { name: /^Familiars/ }).click();
  await expect(builder).toBeVisible();
  await expect(page.locator('#bestiary-results')).toHaveAttribute('aria-busy', 'false');

  let polls = 0;
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === '/api/bots') polls += 1;
  });
  const setVisibility = async (state: 'hidden' | 'visible') => {
    await page.evaluate((value) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  };
  await setVisibility('hidden');
  await page.clock.fastForward(60_000);
  await page.waitForTimeout(200);
  expect(polls).toBe(0);
  await setVisibility('visible');
  await expect.poll(() => polls).toBe(1);
  await expect(page.locator('#bestiary-results')).toHaveAttribute('aria-busy', 'false');
  await page.clock.fastForward(60_000);
  await expect.poll(() => polls).toBe(2);
  await expect(page.locator('#bestiary-results')).toHaveAttribute('aria-busy', 'false');

  // Mixed live and seed data gets a small marker on each non-live card.
  await page.route(listRoute, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.bots = body.bots.map((bot: { bot_id: string }) =>
      bot.bot_id === IDS.scout ? { ...bot, provenance: 'live' } : bot,
    );
    body.provenance_counts = {
      live: 1,
      seed: body.bots.length - 1,
      synthetic: 0,
    };
    await route.fulfill({ response, json: body });
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(builder.locator('.bestiary-provenance-chip')).toContainText('◇ SEED');
  await expect(scout.locator('.bestiary-provenance-chip')).toHaveCount(0);
  await page.unroute(listRoute);

  await page.route((url) => url.pathname === '/api/bots/' + IDS.builder, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.bot.handoff_targets = ['demo-folio-unloaded'];
    await route.fulfill({ response, json: body });
  });
  gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route((url) => url.pathname === '/api/bots/demo-folio-unloaded', async (route) => {
    await gate;
    const response = await route.fetch({ url: origin + '/api/bots/' + IDS.scout });
    const body = await response.json();
    body.bot.bot_id = 'demo-folio-unloaded';
    body.bot.name = 'Demo Unloaded Familiar';
    await route.fulfill({ response, json: body });
  });
  await builder.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'demo-folio-unloaded' }).click();
  await expect(dialog.getByRole('heading', { name: 'Loading folio…' })).toBeVisible();
  await expect(dialog).not.toContainText('OFFLINE');
  await expect(dialog).not.toContainText('Visibility:');
  await axe(page);
  release();
  await expect(dialog.getByRole('heading', { name: 'Demo Unloaded Familiar' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Loading folio…' })).toHaveCount(0);

  expect(external).toEqual([]);
  expect(mutations).toEqual([]);
});

test('Bestiary fits a 375px mobile viewport in dark and light themes', async ({ page, context, request, baseURL }, testInfo) => {
  await seed(request);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await setAppTheme(page, 'dark');
  const external: string[] = [];
  const origin = new URL(baseURL ?? 'http://localhost:3001').origin;
  context.on('request', (req) => {
    const url = req.url();
    if (url.startsWith('data:') || url.startsWith('blob:')) return;
    const parsed = new URL(url);
    if (parsed.origin !== origin && !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) external.push(url);
  });
  await loginAsAdmin(page);
  await page.goto('/admin/bestiary');
  const plate = page.locator('section.bestiary[data-theme="grimoire-gold"]');
  await expect(card(page, IDS.builder)).toBeVisible();

  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((value) => {
      document.documentElement.classList.toggle('dark', value === 'dark');
    }, theme);
    const size = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(size.scrollWidth).toBeLessThanOrEqual(size.clientWidth + 1);
    const box = (await plate.boundingBox())!;
    expect(Math.abs(box.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.width - size.clientWidth)).toBeLessThanOrEqual(1);
    for (const element of await plate.locator('.bestiary-card').all()) {
      const overflow = await element.evaluate((node) => node.scrollWidth - node.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    }
    await axe(page);
    if (theme === 'dark') await screenshot(page, testInfo, 'bestiary-mobile-375');

    await card(page, IDS.builder).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Reviewing sample work');
    await dialog.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(dialog.getByRole('button', { name: 'Close folio' })).toBeInViewport();
    expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await axe(page);
    await dialog.getByRole('button', { name: 'Close folio' }).click();
    await expect(dialog).toHaveCount(0);
  }
  expect(external).toEqual([]);
});
