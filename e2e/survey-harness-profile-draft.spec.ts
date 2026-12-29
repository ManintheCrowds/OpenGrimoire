import { test, expect, type BrowserContext, type Page } from '@playwright/test';

import { loginAsAdmin } from './helpers/admin-login';

/**
 * Regression coverage for the Sync Session harness profile picker.
 *
 * AttendeeStep loads GET /api/harness-profiles/select once on mount. Draft restore
 * runs in the parent effect after that first render, so a fix that reads the
 * profile id captured at mount replaces the restored (or newly chosen) profile
 * with the server default and writes the default back into the draft.
 */

const DRAFT_KEY = 'opengrimoire.syncSession.v2';
const ALT_NAME = 'E2E Alternate Harness Profile';
const SELECT_DELAY_MS = 1500;

/**
 * Sign in once for the whole file. The login route allows 10 attempts per minute
 * per IP, and the full E2E suite already signs in about two dozen times, so each
 * extra UI login makes unrelated admin specs more likely to hit HTTP 429.
 */
let operatorCookies: Awaited<ReturnType<BrowserContext['cookies']>> = [];

type Profile = { id: string; name: string; is_default?: boolean };

async function ensureProfiles(page: Page): Promise<{ defaultId: string; altId: string }> {
  const create = async (name: string, isDefault: boolean) => {
    const res = await page.request.post('/api/harness-profiles', {
      data: {
        name,
        purpose: 'E2E harness profile draft regression',
        question_strategy: 'default',
        risk_posture: 'low',
        output_style: 'plain',
        is_default: isDefault,
      },
    });
    expect(res.status(), 'create harness profile').toBe(201);
  };

  const list = await page.request.get('/api/harness-profiles');
  expect(list.ok()).toBeTruthy();
  const items = ((await list.json()) as { items: Profile[] }).items;
  if (items.length === 0) await create('E2E Default Harness Profile', true);
  if (!items.some((item) => item.name === ALT_NAME)) await create(ALT_NAME, false);

  const sel = await page.request.get('/api/harness-profiles/select');
  expect(sel.ok()).toBeTruthy();
  const payload = (await sel.json()) as { selected: Profile | null; items: Profile[] };
  const alt = payload.items.find((item) => item.name === ALT_NAME);
  expect(payload.selected?.id, 'server default profile').toBeTruthy();
  expect(alt?.id, 'alternate profile').toBeTruthy();
  expect(alt!.id).not.toBe(payload.selected!.id);
  return { defaultId: payload.selected!.id, altId: alt!.id };
}

/** Hold the profile list response so draft restore always lands while it is in flight. */
async function delayProfileList(page: Page) {
  await page.route('**/api/harness-profiles/select', async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, SELECT_DELAY_MS));
    await route.fulfill({ response });
  });
}

async function draftProfileId(page: Page): Promise<string | null> {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { formData?: { harness_profile_id?: string } };
    return parsed.formData?.harness_profile_id ?? null;
  }, DRAFT_KEY);
}

test.describe('Sync Session harness profile draft', () => {
  test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const page = await context.newPage();
    await loginAsAdmin(page);
    operatorCookies = await context.cookies();
    await context.close();
  });

  test.beforeEach(async ({ context }) => {
    await context.addCookies(operatorCookies);
  });

  test('reloading a draft keeps the chosen non-default profile', async ({ page }) => {
    const { altId } = await ensureProfiles(page);

    await page.goto('/operator-intake');
    const select = page.locator('#harness_profile_id');
    await expect(select).toBeVisible({ timeout: 15000 });
    await select.selectOption(altId);
    await expect.poll(() => draftProfileId(page)).toBe(altId);

    await delayProfileList(page);
    const listLoaded = page.waitForResponse((res) =>
      res.url().includes('/api/harness-profiles/select')
    );
    await page.reload();
    await listLoaded;

    await expect(select).toBeVisible({ timeout: 15000 });
    await expect(select).toHaveValue(altId);
    await expect.poll(() => draftProfileId(page)).toBe(altId);
  });

  test('a first visit with no draft still selects the server default', async ({ page }) => {
    const { defaultId } = await ensureProfiles(page);

    await page.goto('/operator-intake');
    await expect(page.getByTestId('sync-session-form-container')).toBeVisible({ timeout: 15000 });
    await page.evaluate((key) => localStorage.removeItem(key), DRAFT_KEY);

    await delayProfileList(page);
    await page.reload();

    const select = page.locator('#harness_profile_id');
    await expect(select).toBeVisible({ timeout: 15000 });
    await expect(select).toHaveValue(defaultId);
    await expect.poll(() => draftProfileId(page)).toBe(defaultId);
  });
});
