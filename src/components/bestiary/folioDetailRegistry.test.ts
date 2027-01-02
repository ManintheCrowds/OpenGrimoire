import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detailAssetUrls } from './builderDetail';
import {
  BUILDER_LANE_DETAIL,
  FOLIO_DETAIL_BOTS,
  folioDesignLabel,
  matchFolioDetailBot,
  resolveFolioDetail,
} from './folioDetailRegistry';
import type { BotEntry } from '@/lib/bots/view';

const STATES = ['standby', 'invocation', 'conduit', 'threshold', 'fracture'] as const;
const PASSES = ['albedo', 'normal', 'orm', 'height', 'motion'] as const;

function pngSize(buffer: Buffer) {
  expect(buffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function bot(partial: Partial<BotEntry> & Pick<BotEntry, 'bot_id' | 'name' | 'lane'>): BotEntry {
  return {
    sprite_ref: '/sprites/opengrimoire-agent/',
    sprite_fallback: false,
    sprite_state: 'standby',
    sprite_static: false,
    team_state: 'idle',
    effective_status: 'idle',
    freshness: 'fresh',
    ...partial,
  } as BotEntry;
}

describe('folio detail registry', () => {
  it('registers the four Wave 1 bots with archetype metadata and public asset URLs', () => {
    expect(FOLIO_DETAIL_BOTS.map((entry) => entry.slug)).toEqual(['warden', 'esoterica', 'forge', 'homelab']);
    expect(FOLIO_DETAIL_BOTS.map((entry) => [entry.archetype, entry.title, folioDesignLabel(entry)])).toEqual([
      ['character', 'Warden', 'Character · Warden'],
      ['creature', 'Esoterica', 'Creature · Esoterica'],
      ['object', 'Forge', 'Object · Forge'],
      ['place', 'Homelab Shrine', 'Place · Homelab Shrine'],
    ]);
    for (const entry of FOLIO_DETAIL_BOTS) {
      expect(entry.manifestUrl).toBe(`/sprites/opengrimoire-agent-detail/${entry.slug}/animation.json`);
      expect(entry.modelUrl).toBe(`/models/opengrimoire-agent/${entry.slug}.glb`);
      expect(entry.manifest.model).toBe(entry.modelUrl);
      expect(entry.accentHex).toMatch(/^#[0-9A-F]{6}$/i);
      expect(entry.subtitle.length).toBeGreaterThan(8);
    }
  });

  it('matches Wave 1 bots by id, display name, and documented aliases', () => {
    expect(matchFolioDetailBot({ bot_id: 'warden', name: 'Night Watch', lane: 'security' })?.slug).toBe('warden');
    expect(matchFolioDetailBot({ bot_id: 'demo-warden', name: 'Demo', lane: 'other' })?.slug).toBe('warden');
    expect(matchFolioDetailBot({ bot_id: 'agent-7', name: 'Esoterica', lane: 'research' })?.slug).toBe('esoterica');
    expect(matchFolioDetailBot({ bot_id: 'forge', name: 'Forge', lane: 'ops' })?.slug).toBe('forge');
    expect(matchFolioDetailBot({ bot_id: 'homelab', name: 'Lab', lane: 'ops' })?.slug).toBe('homelab');
    expect(matchFolioDetailBot({ bot_id: 'homelab-build-forum', name: 'Forum', lane: 'other' })?.slug).toBe('homelab');
    expect(matchFolioDetailBot({ bot_id: 'homelab-shrine', name: 'Shrine', lane: 'personal' })?.slug).toBe('homelab');
    expect(matchFolioDetailBot({ bot_id: 'demo-homelab', name: 'Homelab Shrine', lane: 'ops' })?.slug).toBe('homelab');
  });

  it('prefers a per-bot Wave 1 match over the Builder lane fallback', () => {
    const wardenBuilder = bot({ bot_id: 'warden', name: 'Warden', lane: 'builder' });
    expect(resolveFolioDetail(wardenBuilder)?.kind).toBe('bot');
    expect(resolveFolioDetail(wardenBuilder)?.modelUrl).toBe('/models/opengrimoire-agent/warden.glb');
  });

  it('falls back to the Builder Arcane Gyro for unmatched builder-lane pixel bots', () => {
    const builder = bot({ bot_id: 'demo-builder', name: 'Demo Builder', lane: 'builder' });
    expect(matchFolioDetailBot(builder)).toBeNull();
    expect(resolveFolioDetail(builder)).toMatchObject({
      kind: 'lane',
      modelUrl: BUILDER_LANE_DETAIL.modelUrl,
      manifestUrl: BUILDER_LANE_DETAIL.manifestUrl,
    });
  });

  it('leaves unmatched non-builder bots on their existing pixel or sigil rendering', () => {
    expect(resolveFolioDetail(bot({ bot_id: 'demo-scout', name: 'Demo Scout', lane: 'scout' }))).toBeNull();
    expect(
      resolveFolioDetail(
        bot({ bot_id: 'demo-sigil', name: 'Demo Sigil', lane: 'builder', sprite_ref: 'sigil:builder' }),
      ),
    ).toBeNull();
    expect(
      resolveFolioDetail(
        bot({
          bot_id: 'demo-fallback',
          name: 'Demo Fallback',
          lane: 'builder',
          sprite_ref: 'sigil:builder',
          sprite_fallback: true,
        }),
      ),
    ).toBeNull();
  });

  it('resolves every Wave 1 manifest URL under the public detail and model paths', () => {
    for (const entry of FOLIO_DETAIL_BOTS) {
      const base = `/sprites/opengrimoire-agent-detail/${entry.slug}/`;
      for (const url of detailAssetUrls(entry.manifest, entry.manifestUrl)) {
        expect(url.startsWith('/models/opengrimoire-agent/') || url.startsWith(base), url).toBe(true);
        const file = path.join(process.cwd(), 'public', url.replace(/^\//, ''));
        expect(fs.existsSync(file), url).toBe(true);
      }
      const glb = fs.readFileSync(path.join(process.cwd(), 'public', entry.modelUrl.replace(/^\//, '')));
      expect(glb.subarray(0, 4).toString()).toBe('glTF');
      expect(glb.readUInt32LE(4)).toBe(2);
      for (const state of STATES) {
        expect(entry.manifest.states[state].coreEmissionHex).toMatch(/^#[0-9A-F]{6}$/i);
        for (const pass of PASSES) {
          const file = path.join(
            process.cwd(),
            'public',
            'sprites',
            'opengrimoire-agent-detail',
            entry.slug,
            'atlases',
            `${state}_${pass}.png`,
          );
          expect(pngSize(fs.readFileSync(file))).toEqual({ width: 1024, height: 768 });
        }
      }
    }
  });

  it('documents Wave 1 seed fixtures that resolve through the registry', () => {
    const seed = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'docs/examples/bot-profiles.wave1.seed.json'), 'utf8'),
    ) as Array<{ bot_id: string; name: string; lane: string }>;
    expect(seed.map((entry) => matchFolioDetailBot(entry)?.slug)).toEqual([
      'warden',
      'esoterica',
      'forge',
      'homelab',
    ]);
  });
});
