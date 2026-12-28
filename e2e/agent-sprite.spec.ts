import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { test, expect, type Page } from '@playwright/test';

import manifest from '../public/sprites/opengrimoire-agent/animation.json';
import { AgentSprite, type AgentSpriteState } from '../src/components/agent-sprite/AgentSprite';
import { frozenPercySnapshot, withFrozenAgentSprites } from './helpers/agent-sprite-freeze';

const states = Object.keys(manifest.states) as AgentSpriteState[];

async function mountSprites(page: Page) {
  const css = fs.readFileSync(
    path.join(process.cwd(), 'src', 'components', 'agent-sprite', 'AgentSprite.css'),
    'utf8',
  );
  const sprites = states
    .map((state) => renderToStaticMarkup(createElement(AgentSprite, { state, 'data-testid': state })))
    .join('');
  const staticSprite = renderToStaticMarkup(
    createElement(AgentSprite, { state: 'standby', static: true, size: 128, 'data-testid': 'static' }),
  );
  const smallSprite = renderToStaticMarkup(
    createElement(AgentSprite, { state: 'conduit', size: 32, label: null, 'data-testid': 'small' }),
  );

  await page.route('http://agent-sprite.test/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      await route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><head><style>${css}</style></head><body><section id="panel">${sprites}</section>${staticSprite}${smallSprite}</body></html>`,
      });
      return;
    }
    const state = states.find((item) => url.pathname === `/sprites/opengrimoire-agent/${item}.png`);
    if (state) {
      await route.fulfill({
        contentType: 'image/png',
        body: fs.readFileSync(path.join(process.cwd(), 'public', 'sprites', 'opengrimoire-agent', `${state}.png`)),
      });
      return;
    }
    await route.fulfill({ status: 404, body: '' });
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('http://agent-sprite.test/');
}

async function spriteStyles(page: Page) {
  return page.locator('.agent-sprite').evaluateAll((elements) =>
    elements.map((element) => {
      const style = getComputedStyle(element);
      return {
        animation: style.animationName,
        duration: style.animationDuration,
        timing: style.animationTimingFunction,
        position: style.backgroundPositionX,
        width: style.width,
        height: style.height,
        backgroundSize: style.backgroundSize,
        rendering: style.imageRendering,
      };
    }),
  );
}

test.describe('AgentSprite', () => {
  test('animates through every frame and scales crisply', async ({ page }) => {
    await mountSprites(page);
    const styles = await spriteStyles(page);
    for (let index = 0; index < states.length; index++) {
      const state = states[index];
      const sprite = manifest.states[state];
      expect(styles[index]).toMatchObject({
        animation: 'agent-sprite-frames',
        duration: `${sprite.frames / sprite.fps}s`,
        timing: `steps(${sprite.frames})`,
        width: '64px',
        height: '64px',
        backgroundSize: '768px 64px',
        rendering: 'pixelated',
      });
      const frames = await page.getByTestId(state).locator('.agent-sprite').evaluate((element) => {
        const animation = element.getAnimations()[0];
        animation.pause();
        const duration = Number(animation.effect!.getTiming().duration);
        return Array.from({ length: 12 }, (_, frame) => {
          animation.currentTime = ((frame + 0.5) / 12) * duration;
          return getComputedStyle(element).backgroundPositionX;
        });
      });
      expect(frames).toEqual(Array.from({ length: 12 }, (_, frame) => `${frame === 0 ? 0 : -frame * 64}px`));
    }
    expect(styles[states.length]).toMatchObject({
      animation: 'none',
      position: '0px',
      width: '128px',
      height: '128px',
      backgroundSize: '1536px 128px',
    });
    expect(styles[states.length + 1]).toMatchObject({
      width: '32px',
      height: '32px',
      backgroundSize: '384px 32px',
    });
    await expect(page.getByRole('img', { name: manifest.states.conduit.ariaLabel })).toHaveCount(1);
  });

  test('freezes on frame zero for reduced motion and data-static', async ({ page }) => {
    await mountSprites(page);
    const expectFrozen = async () => {
      for (const style of await spriteStyles(page)) {
        expect(style).toMatchObject({ animation: 'none', position: '0px' });
      }
    };

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expectFrozen();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    expect((await spriteStyles(page))[0].animation).toBe('agent-sprite-frames');

    await page.locator('#panel').evaluate((element) => element.setAttribute('data-static', ''));
    const panelStyles = await spriteStyles(page);
    for (const style of panelStyles.slice(0, states.length)) {
      expect(style).toMatchObject({ animation: 'none', position: '0px' });
    }
    // A container freeze must not affect sprites outside that container.
    expect(panelStyles[panelStyles.length - 1].animation).toBe('agent-sprite-frames');
    await page.locator('#panel').evaluate((element) => element.removeAttribute('data-static'));

    await page.getByTestId('standby').locator('.agent-sprite').evaluate((element) => {
      element.setAttribute('data-static', '');
    });
    expect((await spriteStyles(page))[0]).toMatchObject({ animation: 'none', position: '0px' });
  });

  test('freezes during capture and restores the page afterwards', async ({ page }) => {
    await mountSprites(page);
    await withFrozenAgentSprites(page, async () => {
      await expect(page.locator('html')).toHaveAttribute('data-static', '');
      for (const style of await spriteStyles(page)) {
        expect(style).toMatchObject({ animation: 'none', position: '0px' });
      }
    });
    await expect(page.locator('html')).not.toHaveAttribute('data-static');
    expect((await spriteStyles(page))[0].animation).toBe('agent-sprite-frames');

    await expect(
      withFrozenAgentSprites(page, async () => {
        throw new Error('capture failed');
      }),
    ).rejects.toThrow('capture failed');
    await expect(page.locator('html')).not.toHaveAttribute('data-static');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('html').evaluate((element) => element.setAttribute('data-static', 'existing'));
    await frozenPercySnapshot(page, 'agent-sprite-test');
    await expect(page.locator('html')).toHaveAttribute('data-static', 'existing');
    expect(await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
  });
});
