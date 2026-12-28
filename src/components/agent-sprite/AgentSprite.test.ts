import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import manifest from '../../../public/sprites/opengrimoire-agent/animation.json';
import { AgentSprite, isAgentSpriteState, type AgentSpriteProps, type AgentSpriteState } from './AgentSprite';

const assetDir = path.join(process.cwd(), 'public', 'sprites', 'opengrimoire-agent');
const css = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'agent-sprite', 'AgentSprite.css'), 'utf8');

const expected = {
  standby: { fps: 8, label: 'Idle', ariaLabel: 'Agent on standby' },
  invocation: { fps: 12, label: 'Thinking', ariaLabel: 'Agent thinking' },
  conduit: { fps: 12, label: 'Tool use', ariaLabel: 'Agent using a tool' },
  threshold: { fps: 8, label: 'Awaiting approval', ariaLabel: 'Agent awaiting approval' },
  fracture: { fps: 12, label: 'Error', ariaLabel: 'Agent error' },
} as const;

const states = Object.keys(expected) as AgentSpriteState[];
const render = (props: AgentSpriteProps) => renderToStaticMarkup(createElement(AgentSprite, props));

function pngInfo(buffer: Buffer) {
  expect(buffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  const chunks: string[] = [];
  let offset = 8;
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    chunks.push(buffer.toString('ascii', offset + 4, offset + 8));
    offset += 12 + length;
  }
  expect(offset).toBe(buffer.length);
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
    bitDepth: buffer[24],
    colorType: buffer[25],
    chunks,
  };
}

describe('agent sprite manifest', () => {
  it('defines the five-state single-row 64px contract', () => {
    expect(manifest).toMatchObject({
      id: 'opengrimoire-agent',
      cellWidth: 64,
      cellHeight: 64,
      rendering: 'pixelated',
      layout: 'single-row',
      staticHook: 'data-static',
      reducedMotion: {
        mediaQuery: '(prefers-reduced-motion: reduce)',
        frameProperty: 'reducedMotionFrame',
      },
    });
    expect(Object.keys(manifest.states).sort()).toEqual([...states].sort());
  });

  it('contains only the manifest and the five sprite sheets', () => {
    expect(fs.readdirSync(assetDir).sort()).toEqual(
      ['animation.json', ...states.map((state) => `${state}.png`)].sort(),
    );
  });

  it.each(states)('%s matches its indexed transparent sprite sheet', (state) => {
    const sprite = manifest.states[state];
    expect(sprite).toEqual({
      sheet: `${state}.png`,
      frameWidth: 64,
      frameHeight: 64,
      frames: 12,
      loop: true,
      reducedMotionFrame: 0,
      ...expected[state],
    });
    const buffer = fs.readFileSync(path.join(assetDir, sprite.sheet));
    expect(pngInfo(buffer)).toEqual({
      width: sprite.frameWidth * sprite.frames,
      height: sprite.frameHeight,
      bitDepth: 8,
      colorType: 3,
      chunks: ['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'],
    });
  });

  it('preserves the approved asset bytes', () => {
    const hashes: Record<string, string> = {
      'animation.json': '510da60facbb40c257766eb5dea3396fd95fb8572c1658f8bcece2c147dacb4e',
      'standby.png': '850c54c5f8df5a35b2fcd83b8e122ea31507e553b8e17b94fdd2b5ccf9176d37',
      'invocation.png': 'c5cb1155e6239aecf61ffd98cc3af4b57e2169c5e4e1701026a6d2744fa0b344',
      'conduit.png': 'cc369892eeb771d191b043bf0a6818e6f92dae50f253fd359268098ae3d4988c',
      'threshold.png': '3a2e4a908e12c129cb2ae2fa015a3ff3819bc11e79adaf81185d7a49c4aba612',
      'fracture.png': '8b04967f8fd3b639d8382706bb0c42a0591503dcd5d7d905e3fe23e25a1aba40',
    };
    for (const [file, hash] of Object.entries(hashes)) {
      expect(createHash('sha256').update(fs.readFileSync(path.join(assetDir, file))).digest('hex')).toBe(hash);
    }
  });
});

describe('AgentSprite', () => {
  it.each(states)('renders %s from the manifest with a visible label', (state) => {
    const html = render({ state });
    const sprite = manifest.states[state];
    expect(html).toContain(`data-sprite-state="${state}"`);
    expect(html).toContain(`/sprites/opengrimoire-agent/${sprite.sheet}`);
    expect(html).toContain('--agent-sprite-frames:12');
    expect(html).toContain(`--agent-sprite-fps:${sprite.fps}`);
    expect(html).toContain('--agent-sprite-width:64px');
    expect(html).toContain('--agent-sprite-height:64px');
    expect(html).toContain('--agent-sprite-iterations:infinite');
    expect(html).toContain('--agent-sprite-static-position:0px');
    expect(html).toContain(`<span class="agent-sprite-label">${sprite.label}</span>`);
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('role="img"');
    expect(html).not.toContain('data-static');
    for (const other of states.filter((item) => item !== state)) {
      expect(html).not.toContain(`/sprites/opengrimoire-agent/${other}.png`);
    }
  });

  it.each([32, 64, 128] as const)('scales both dimensions to %ipx', (size) => {
    const html = render({ state: 'standby', size });
    expect(html).toContain(`--agent-sprite-width:${size}px`);
    expect(html).toContain(`--agent-sprite-height:${size}px`);
  });

  it('falls back to the native size for unsupported runtime sizes', () => {
    const html = render({ state: 'standby', size: 50 as AgentSpriteProps['size'] });
    expect(html).toContain('--agent-sprite-width:64px');
  });

  it('uses a custom visible label without duplicating it for screen readers', () => {
    const html = render({ state: 'threshold', label: '3 questions awaiting you' });
    expect(html).toContain('3 questions awaiting you');
    expect(html).not.toContain('>Awaiting approval<');
    expect(html).toContain('aria-hidden="true"');
  });

  it.each(states)('gives a standalone %s sprite an accessible image name', (state) => {
    const html = render({ state, label: null });
    expect(html).toContain('role="img"');
    expect(html).toContain(`aria-label="${expected[state].ariaLabel}"`);
    expect(html).not.toContain('aria-hidden');
    expect(html).not.toContain('agent-sprite-label');
  });

  it.each(['', '   '])('treats an empty label (%j) as a standalone sprite', (label) => {
    const html = render({ state: 'conduit', label });
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Agent using a tool"');
  });

  it('escapes custom labels and adds no interactive or live-region attributes', () => {
    const html = render({ state: 'fracture', label: '<b>Failed</b>' });
    expect(html).toContain('&lt;b&gt;Failed&lt;/b&gt;');
    expect(html).not.toMatch(/tabindex|aria-live|role="(alert|status|button)"|<button|<img/);
  });

  it('marks static sprites with data-static and forwards presentation attributes', () => {
    const html = render({
      state: 'invocation',
      static: true,
      className: 'custom',
      'data-testid': 'sprite',
    });
    expect(html).toContain('class="agent-sprite-root custom"');
    expect(html).toContain('data-static=""');
    expect(html).toContain('data-testid="sprite"');
    expect(render({ state: 'invocation', static: false })).not.toContain('data-static');
  });

  it.each(['missing', '', '__proto__', 'constructor', null, undefined, 3])(
    'falls back to standby for unknown state %j',
    (value) => {
      expect(isAgentSpriteState(value)).toBe(false);
      const html = render({ state: value as AgentSpriteState });
      expect(html).toContain('data-sprite-state="standby"');
      expect(html).toContain('/sprites/opengrimoire-agent/standby.png');
    },
  );

  it('recognizes every manifest state', () => {
    for (const state of states) expect(isAgentSpriteState(state)).toBe(true);
  });
});

describe('AgentSprite CSS', () => {
  const frozen = /animation:\s*none;\s*background-position:\s*var\(--agent-sprite-static-position, 0px\) 0;/;

  it('uses stepped animation and pixelated rendering', () => {
    expect(css).toMatch(/animation:\s*agent-sprite-frames\s+calc\(var\(--agent-sprite-frames\) \/ var\(--agent-sprite-fps\) \* 1s\)\s+steps\(var\(--agent-sprite-frames\), end\)/);
    expect(css).toContain('image-rendering: pixelated;');
    expect(css).toContain('background-repeat: no-repeat;');
    expect(css).toMatch(/@keyframes agent-sprite-frames/);
    expect(css).toContain('calc(-1 * var(--agent-sprite-frames) * var(--agent-sprite-width))');
  });

  it('freezes sprites on or inside a data-static element', () => {
    const rule = css.match(/\[data-static\] \.agent-sprite,\s*\.agent-sprite\[data-static\]\s*\{([^}]*)\}/);
    expect(rule?.[1]).toMatch(frozen);
  });

  it('freezes sprites when reduced motion is preferred', () => {
    const rule = css.match(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.agent-sprite\s*\{([^}]*)\}/);
    expect(rule?.[1]).toMatch(frozen);
  });
});
