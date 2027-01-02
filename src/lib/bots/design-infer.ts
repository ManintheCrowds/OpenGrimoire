import { BOT_LANES } from './schema';
import type { BotDesignFinish, BotDesignKit, BotDesignPalette, BotDesignSpec } from './design-schema';

export type BotDesignInferInput = {
  bot_id: string;
  name?: string | null;
  lane?: string | null;
  skills?: readonly string[] | null;
  sprite_ref?: string | null;
  sprite_fallback?: boolean;
};

type KitChoice = {
  kit: BotDesignKit;
  archetype: BotDesignSpec['archetype'];
  finish: BotDesignFinish;
};

const KIT_META: Record<BotDesignKit, KitChoice> = {
  sentry: { kit: 'sentry', archetype: 'character', finish: 'metallic' },
  'spirit-owl': { kit: 'spirit-owl', archetype: 'creature', finish: 'arcane' },
  'furnace-core': { kit: 'furnace-core', archetype: 'object', finish: 'metallic' },
  'server-shrine': { kit: 'server-shrine', archetype: 'place', finish: 'satin' },
  'arcane-gyro': { kit: 'arcane-gyro', archetype: 'object', finish: 'arcane' },
  sigil: { kit: 'sigil', archetype: 'object', finish: 'matte' },
};

/** Standby palettes keep amber/red out of emissive; those hues stay reserved for ops alerts. */
const KIT_PALETTES: Record<BotDesignKit, readonly BotDesignPalette[]> = {
  sentry: [
    { primary: '#1B3A4B', secondary: '#4F7C8A', accent: '#00E5FF', emissive: '#3DDCFF' },
    { primary: '#163044', secondary: '#3E6A7A', accent: '#5CE1FF', emissive: '#7AF0FF' },
    { primary: '#1A3340', secondary: '#567888', accent: '#2EC4B6', emissive: '#4EE0D0' },
  ],
  'spirit-owl': [
    { primary: '#2A1840', secondary: '#5A3A78', accent: '#C470FF', emissive: '#D7A6FF' },
    { primary: '#241536', secondary: '#4E3270', accent: '#B388FF', emissive: '#CDB4FF' },
    { primary: '#1E1A38', secondary: '#4A4570', accent: '#9B8CFF', emissive: '#B8AEFF' },
  ],
  'furnace-core': [
    { primary: '#2A211C', secondary: '#6B5344', accent: '#C4A574', emissive: '#E6C76E' },
    { primary: '#241E1A', secondary: '#5C4A3E', accent: '#D4B483', emissive: '#F0D7A2' },
    { primary: '#2C2420', secondary: '#6A5648', accent: '#B08968', emissive: '#E0C090' },
  ],
  'server-shrine': [
    { primary: '#14241C', secondary: '#2F5A45', accent: '#00E676', emissive: '#5CFFB0' },
    { primary: '#122018', secondary: '#2A4E3C', accent: '#3DDC97', emissive: '#7DFFC3' },
    { primary: '#16241E', secondary: '#355848', accent: '#7DCEA0', emissive: '#A8E6C1' },
  ],
  'arcane-gyro': [
    { primary: '#1A1610', secondary: '#6B5A32', accent: '#E6C76E', emissive: '#F0D7A2' },
    { primary: '#1C1812', secondary: '#5E5130', accent: '#D4AF37', emissive: '#E8D48B' },
    { primary: '#18140F', secondary: '#645838', accent: '#C9B27A', emissive: '#E6D3A3' },
  ],
  sigil: [
    { primary: '#1A1814', secondary: '#4A453C', accent: '#C9B27A', emissive: '#D9CBB0' },
    { primary: '#161410', secondary: '#3F3B34', accent: '#B8A888', emissive: '#CFC3AE' },
    { primary: '#1C1A16', secondary: '#4E4940', accent: '#A89878', emissive: '#C4B8A4' },
  ],
};

const NAME_RULES: ReadonlyArray<{ tokens: readonly string[]; kit: BotDesignKit }> = [
  { tokens: ['warden', 'sentry', 'sentinel', 'guard'], kit: 'sentry' },
  { tokens: ['esoterica', 'owl', 'spirit', 'familiar'], kit: 'spirit-owl' },
  { tokens: ['forge', 'furnace', 'crucible', 'kiln'], kit: 'furnace-core' },
  { tokens: ['homelab', 'shrine', 'rack'], kit: 'server-shrine' },
  { tokens: ['gyro', 'builder'], kit: 'arcane-gyro' },
  { tokens: ['sigil'], kit: 'sigil' },
];

const SKILL_RULES: ReadonlyArray<{ tokens: readonly string[]; kit: BotDesignKit }> = [
  { tokens: ['security', 'firewall', 'sentry', 'guard', 'watch'], kit: 'sentry' },
  { tokens: ['research', 'owl', 'spirit', 'lore', 'occult'], kit: 'spirit-owl' },
  { tokens: ['forge', 'furnace', 'ops', 'crucible'], kit: 'furnace-core' },
  { tokens: ['homelab', 'shrine', 'rack', 'server'], kit: 'server-shrine' },
  { tokens: ['builder', 'build', 'gyro'], kit: 'arcane-gyro' },
  { tokens: ['sigil'], kit: 'sigil' },
];

const LANE_KITS: Record<(typeof BOT_LANES)[number], BotDesignKit> = {
  builder: 'arcane-gyro',
  scout: 'sigil',
  security: 'sentry',
  creative: 'spirit-owl',
  ops: 'furnace-core',
  pm: 'sigil',
  necromancer: 'spirit-owl',
  research: 'spirit-owl',
  personal: 'sigil',
  other: 'sigil',
};

const EPITHETS: Record<BotDesignKit, readonly string[]> = {
  sentry: ['Night Watch', 'Cyan Sentinel', 'Quiet Aegis'],
  'spirit-owl': ['Rune Familiar', 'Amethyst Witness', 'Halo Scribe'],
  'furnace-core': ['Crucible Hand', 'Iron Temper', 'Hearth Keeper'],
  'server-shrine': ['Rack Keeper', 'Patch Warden', 'Lamp Steward'],
  'arcane-gyro': ['Orbitwright', 'Brass Gyre', 'Gilded Axis'],
  sigil: ['Quiet Mark', 'Neutral Sign', 'Still Glyph'],
};

const WAVE1_PINS: ReadonlyArray<{
  aliases: readonly string[];
  spec: Omit<BotDesignSpec, 'inferred' | 'lore'> & { lore: { epithet: string; visualNote: string } };
}> = [
  {
    aliases: ['warden'],
    spec: {
      version: 1,
      archetype: 'character',
      baseKit: 'sentry',
      palette: { primary: '#1B3A4B', secondary: '#4F7C8A', accent: '#00E5FF', emissive: '#3DDCFF' },
      finish: 'metallic',
      lore: { epithet: 'Cyan Watch', visualNote: 'Cyan-visor sentinel with a hex-pane firewall shield.' },
    },
  },
  {
    aliases: ['esoterica'],
    spec: {
      version: 1,
      archetype: 'creature',
      baseKit: 'spirit-owl',
      palette: { primary: '#2A1840', secondary: '#5A3A78', accent: '#C470FF', emissive: '#D7A6FF' },
      finish: 'arcane',
      lore: { epithet: 'Rune Familiar', visualNote: 'Amethyst owl familiar perched inside a rune halo.' },
    },
  },
  {
    aliases: ['forge'],
    spec: {
      version: 1,
      archetype: 'object',
      baseKit: 'furnace-core',
      palette: { primary: '#2A211C', secondary: '#6B5344', accent: '#C4A574', emissive: '#E6C76E' },
      finish: 'metallic',
      lore: { epithet: 'Crucible Hand', visualNote: 'Cast-iron crucible with a molten inspection grate.' },
    },
  },
  {
    aliases: ['homelab', 'homelab-build-forum', 'homelab-shrine'],
    spec: {
      version: 1,
      archetype: 'place',
      baseKit: 'server-shrine',
      palette: { primary: '#14241C', secondary: '#2F5A45', accent: '#00E676', emissive: '#5CFFB0' },
      finish: 'satin',
      lore: { epithet: 'Rack Keeper', visualNote: 'Cutaway rack shrine with patch cables and a desk lamp.' },
    },
  },
];

const BUILDER_PIN: BotDesignSpec = {
  version: 1,
  archetype: 'object',
  baseKit: 'arcane-gyro',
  palette: { primary: '#1A1610', secondary: '#6B5A32', accent: '#E6C76E', emissive: '#F0D7A2' },
  finish: 'arcane',
  lore: { epithet: 'Brass Gyre', visualNote: 'Shared Builder-lane gyro used when no per-bot design is registered.' },
  inferred: true,
};

/** FNV-1a 32-bit, coerced to unsigned so high-bit hashes never become negative indices. */
export function fnv1a32(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function normalizeDesignKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function keyMatchesAlias(key: string, alias: string): boolean {
  if (!key || !alias) return false;
  if (key === alias) return true;
  return key.startsWith(alias + '-') || key.endsWith('-' + alias) || key.includes('-' + alias + '-');
}

function tokensOf(value: string): string[] {
  return normalizeDesignKey(value).split('-').filter(Boolean);
}

function matchRules(fields: readonly string[], rules: ReadonlyArray<{ tokens: readonly string[]; kit: BotDesignKit }>): BotDesignKit | null {
  for (const field of fields) {
    const tokens = tokensOf(field);
    if (tokens.length === 0) continue;
    for (const rule of rules) {
      if (rule.tokens.some((token) => tokens.includes(token))) return rule.kit;
    }
  }
  return null;
}

function wave1Pin(input: BotDesignInferInput): BotDesignSpec | null {
  const keys = [input.bot_id, input.name ?? ''].map(normalizeDesignKey).filter(Boolean);
  for (const pin of WAVE1_PINS) {
    if (keys.some((key) => pin.aliases.some((alias) => keyMatchesAlias(key, alias)))) {
      return { ...pin.spec, inferred: true };
    }
  }
  return null;
}

function builderPin(input: BotDesignInferInput): BotDesignSpec | null {
  const sprite = input.sprite_ref ?? '';
  if (input.lane === 'builder' && sprite === '/sprites/opengrimoire-agent/' && input.sprite_fallback !== true) {
    return { ...BUILDER_PIN };
  }
  return null;
}

function laneKit(lane: string | null | undefined): BotDesignKit {
  if (typeof lane === 'string' && (BOT_LANES as readonly string[]).includes(lane)) {
    return LANE_KITS[lane as (typeof BOT_LANES)[number]];
  }
  return 'sigil';
}

function hashedIndex(botId: string, size: number): number {
  if (size <= 0) return 0;
  return fnv1a32(botId) % size;
}

function inferredFromKit(botId: string, kit: BotDesignKit): BotDesignSpec {
  const meta = KIT_META[kit];
  const palettes = KIT_PALETTES[kit];
  const epithets = EPITHETS[kit];
  const hash = fnv1a32(botId);
  return {
    version: 1,
    archetype: meta.archetype,
    baseKit: kit,
    palette: palettes[hashedIndex(botId, palettes.length)] ?? palettes[0],
    finish: meta.finish,
    lore: { epithet: epithets[hash % epithets.length] ?? epithets[0] },
    inferred: true,
  };
}

/**
 * Deterministic design inference. `current_work` is never consulted.
 * Personal-lane bots skip name/skill scanning and stay on the quiet sigil kit
 * unless a Wave 1 pin already matched.
 */
export function inferBotDesignSpec(input: BotDesignInferInput): BotDesignSpec {
  const pinned = wave1Pin(input);
  if (pinned) return pinned;
  const gyro = builderPin(input);
  if (gyro) return gyro;

  if (input.lane === 'personal') {
    return inferredFromKit(input.bot_id, 'sigil');
  }

  const nameHit = typeof input.name === 'string' ? matchRules([input.name], NAME_RULES) : null;
  if (nameHit) return inferredFromKit(input.bot_id, nameHit);

  const skills = Array.isArray(input.skills) ? input.skills.filter((skill) => typeof skill === 'string' && skill) : [];
  const skillHit = skills.length > 0 ? matchRules(skills, SKILL_RULES) : null;
  if (skillHit) return inferredFromKit(input.bot_id, skillHit);

  return inferredFromKit(input.bot_id, laneKit(input.lane));
}

export function isPinnedDesign(input: BotDesignInferInput): boolean {
  return wave1Pin(input) !== null || builderPin(input) !== null;
}

export const BOT_DESIGN_PALETTE_PRESETS: ReadonlyArray<{ id: string; label: string; palette: BotDesignPalette }> = [
  { id: 'sentry-cyan', label: 'Sentry cyan', palette: KIT_PALETTES.sentry[0] },
  { id: 'owl-amethyst', label: 'Owl amethyst', palette: KIT_PALETTES['spirit-owl'][0] },
  { id: 'forge-brass', label: 'Forge brass', palette: KIT_PALETTES['furnace-core'][0] },
  { id: 'shrine-emerald', label: 'Shrine emerald', palette: KIT_PALETTES['server-shrine'][0] },
  { id: 'gyro-gold', label: 'Gyro gold', palette: KIT_PALETTES['arcane-gyro'][0] },
  { id: 'sigil-neutral', label: 'Sigil neutral', palette: KIT_PALETTES.sigil[0] },
];
