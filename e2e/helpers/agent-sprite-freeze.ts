import percySnapshot from '@percy/playwright';
import type { Page } from '@playwright/test';

const PERCY_FREEZE_CSS =
  '.agent-sprite { animation: none !important; background-position: var(--agent-sprite-static-position, 0px) 0 !important; }';

/** Freeze agent sprites for a capture and restore the previous page state afterwards. */
export async function withFrozenAgentSprites<T>(
  page: Page,
  capture: () => Promise<T>,
): Promise<T> {
  const previous = await page.evaluate(() => ({
    reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    staticAttribute: document.documentElement.getAttribute('data-static'),
  }));

  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(async () => {
      document.documentElement.setAttribute('data-static', '');
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
    });
    return await capture();
  } finally {
    try {
      await page.evaluate((attribute) => {
        if (attribute === null) document.documentElement.removeAttribute('data-static');
        else document.documentElement.setAttribute('data-static', attribute);
      }, previous.staticAttribute);
    } finally {
      await page.emulateMedia({
        reducedMotion: previous.reducedMotion ? 'reduce' : 'no-preference',
      });
    }
  }
}

export async function frozenPercySnapshot(
  page: Page,
  name: string,
  options?: Parameters<typeof percySnapshot>[2],
): Promise<void> {
  await withFrozenAgentSprites(page, () =>
    percySnapshot(page, name, {
      ...options,
      percyCSS: options?.percyCSS ? `${options.percyCSS}\n${PERCY_FREEZE_CSS}` : PERCY_FREEZE_CSS,
    }),
  );
}

export async function frozenAgentSpriteScreenshot(
  page: Page,
  options?: Parameters<Page['screenshot']>[0],
): Promise<Buffer> {
  return withFrozenAgentSprites(page, () => page.screenshot(options));
}
