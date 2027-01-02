import type { AgentSpriteState } from '@/components/agent-sprite/AgentSprite';
import { isAgentSpriteState } from '@/components/agent-sprite/AgentSprite';
import manifest from '../../../public/sprites/opengrimoire-agent-detail/builder/animation.json';
import { spritePresentation, type BestiaryBot } from './bestiaryLogic';

export const BUILDER_DETAIL_BASE = '/sprites/opengrimoire-agent-detail/builder/';
export const BUILDER_MODEL_URL = '/models/opengrimoire-agent/builder.glb';
export const BUILDER_DETAIL_MANIFEST_URL = BUILDER_DETAIL_BASE + 'animation.json';
export const BUILDER_PIXEL_SPRITE_REF = '/sprites/opengrimoire-agent/';

export const BUILDER_DETAIL_MODES = ['pixel', 'relit', 'model'] as const;
export type BuilderDetailMode = (typeof BUILDER_DETAIL_MODES)[number];

export type BuilderDetailMaps = {
  albedo: string;
  normal: string;
  orm: string;
  height: string;
  motion: string;
};

export type BuilderDetailState = {
  clip: string;
  frames: number;
  fps: number;
  loop: boolean;
  reducedMotionFrame: number;
  coreEmissionHex: string;
  sheet: string;
  maps: BuilderDetailMaps;
};

export type BuilderDetailManifest = {
  asset: string;
  lane: string;
  model: string;
  cellWidth: number;
  cellHeight: number;
  rendering: string;
  layout: string;
  columns: number;
  rows: number;
  encoding: {
    albedo: string;
    normal: string;
    orm: string;
    height: Record<string, unknown> | string;
    motion: Record<string, unknown> | string;
  };
  states: Record<AgentSpriteState, BuilderDetailState>;
};

export const builderDetailManifest = manifest as BuilderDetailManifest;

export function isBuilderDetailMode(value: unknown): value is BuilderDetailMode {
  return typeof value === 'string' && (BUILDER_DETAIL_MODES as readonly string[]).includes(value);
}

/** Builder-lane bots that currently show the shared pixel sprite, not a sigil fallback. */
export function showsBuilderDetailToggle(bot: BestiaryBot): boolean {
  return (
    bot.lane === 'builder' &&
    bot.sprite_ref === BUILDER_PIXEL_SPRITE_REF &&
    !bot.sprite_fallback &&
    spritePresentation(bot).kind === 'sprite'
  );
}

export function detailState(manifest: BuilderDetailManifest, state: unknown): BuilderDetailState {
  const key: AgentSpriteState = isAgentSpriteState(state) ? state : 'standby';
  return manifest.states[key];
}

export function builderDetailState(state: unknown): BuilderDetailState {
  return detailState(builderDetailManifest, state);
}

export function resolveDetailUrl(path: string, base: string): string {
  if (path.startsWith('/')) return path;
  return base + path.replace(/^\.\//, '');
}

export function resolveBuilderDetailUrl(path: string): string {
  return resolveDetailUrl(path, BUILDER_DETAIL_BASE);
}

export function detailAssetUrls(data: BuilderDetailManifest, manifestUrl: string): string[] {
  const urls = [data.model, manifestUrl];
  for (const state of Object.values(data.states)) {
    urls.push(state.sheet, ...Object.values(state.maps));
  }
  return urls;
}

export function builderDetailAssetUrls(data: BuilderDetailManifest = builderDetailManifest): string[] {
  return detailAssetUrls(data, BUILDER_DETAIL_MANIFEST_URL);
}

export type BuilderLightDir = { x: number; y: number; z: number };

export function detectWebGL(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

export function atlasFrameUv(
  frame: number,
  columns = builderDetailManifest.columns,
  rows = builderDetailManifest.rows,
): { col: number; row: number; u0: number; v0: number; u1: number; v1: number } {
  const col = frame % columns;
  const row = Math.floor(frame / columns);
  return {
    col,
    row,
    u0: col / columns,
    v0: 1 - (row + 1) / rows,
    u1: (col + 1) / columns,
    v1: 1 - row / rows,
  };
}
