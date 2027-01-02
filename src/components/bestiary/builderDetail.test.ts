import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILDER_DETAIL_BASE,
  BUILDER_MODEL_URL,
  atlasFrameUv,
  builderDetailAssetUrls,
  builderDetailManifest,
  resolveBuilderDetailUrl,
  showsBuilderDetailToggle,
} from './builderDetail';
import type { BotEntry } from '@/lib/bots/view';

const STATES = ['standby', 'invocation', 'conduit', 'threshold', 'fracture'] as const;
const PASSES = ['albedo', 'normal', 'orm', 'height', 'motion'] as const;

function pngSize(buffer: Buffer) {
  expect(buffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

describe('builder detail assets', () => {
  it('keeps the 4x3 relit atlas contract and 8px albedo dilation note', () => {
    expect(builderDetailManifest).toMatchObject({
      asset: 'opengrimoire-builder-arcane-gyro',
      lane: 'builder',
      model: BUILDER_MODEL_URL,
      cellWidth: 256,
      cellHeight: 256,
      layout: 'grid',
      columns: 4,
      rows: 3,
    });
    expect(builderDetailManifest.encoding.albedo).toContain('8px');
    expect(builderDetailManifest.encoding.albedo).not.toContain('12px');
    expect(builderDetailManifest.states.standby.fps).toBe(8);
    expect(builderDetailManifest.states.threshold.fps).toBe(8);
    expect(builderDetailManifest.states.invocation.fps).toBe(12);
    expect(builderDetailManifest.states.conduit.fps).toBe(12);
    expect(builderDetailManifest.states.fracture.fps).toBe(12);
    expect(builderDetailManifest.states.fracture.coreEmissionHex).toBe('#D97736');
  });

  it('resolves every manifest URL under the public builder detail paths', () => {
    for (const url of builderDetailAssetUrls()) {
      expect(url.startsWith('/models/opengrimoire-agent/') || url.startsWith(BUILDER_DETAIL_BASE)).toBe(true);
      const file = path.join(process.cwd(), 'public', url.replace(/^\//, ''));
      expect(fs.existsSync(file), url).toBe(true);
    }
    expect(resolveBuilderDetailUrl('atlases/standby_albedo.png')).toBe(
      BUILDER_DETAIL_BASE + 'atlases/standby_albedo.png',
    );
  });

  it('ships a glTF binary and 1024x768 atlases for every state pass', () => {
    const glb = fs.readFileSync(path.join(process.cwd(), 'public', BUILDER_MODEL_URL.replace(/^\//, '')));
    expect(glb.subarray(0, 4).toString()).toBe('glTF');
    expect(glb.readUInt32LE(4)).toBe(2);

    for (const state of STATES) {
      for (const pass of PASSES) {
        const file = path.join(
          process.cwd(),
          'public',
          'sprites',
          'opengrimoire-agent-detail',
          'builder',
          'atlases',
          `${state}_${pass}.png`,
        );
        expect(pngSize(fs.readFileSync(file))).toEqual({ width: 1024, height: 768 });
      }
    }
  });

  it('maps frames onto the 4x3 grid without leaving the atlas', () => {
    expect(atlasFrameUv(0)).toMatchObject({ col: 0, row: 0, u0: 0, v1: 1 });
    expect(atlasFrameUv(4)).toMatchObject({ col: 0, row: 1 });
    expect(atlasFrameUv(11)).toMatchObject({ col: 3, row: 2, u1: 1, v0: 0 });
  });

  it('offers the detail toggle only for builder-lane bots on the shared pixel sprite', () => {
    const bot = {
      lane: 'builder',
      sprite_ref: '/sprites/opengrimoire-agent/',
      sprite_fallback: false,
    } as BotEntry;
    expect(showsBuilderDetailToggle(bot)).toBe(true);
    expect(showsBuilderDetailToggle({ ...bot, lane: 'scout' })).toBe(false);
    expect(showsBuilderDetailToggle({ ...bot, sprite_ref: 'sigil:builder' })).toBe(false);
    expect(showsBuilderDetailToggle({ ...bot, sprite_fallback: true })).toBe(false);
  });
});
