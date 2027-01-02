import type { BotDesignKit, BotDesignSpec } from '@/lib/bots/design-schema';
import { isPublicBot, type BestiaryBot } from './bestiaryLogic';
import {
  BUILDER_DETAIL_MANIFEST_URL,
  BUILDER_MODEL_URL,
  builderDetailManifest,
  showsBuilderDetailToggle,
  type BuilderDetailManifest,
} from './builderDetail';
import wardenManifest from '../../../public/sprites/opengrimoire-agent-detail/warden/animation.json';
import esotericaManifest from '../../../public/sprites/opengrimoire-agent-detail/esoterica/animation.json';
import forgeManifest from '../../../public/sprites/opengrimoire-agent-detail/forge/animation.json';
import homelabManifest from '../../../public/sprites/opengrimoire-agent-detail/homelab/animation.json';

export const FOLIO_DETAIL_ARCHETYPES = ['character', 'creature', 'object', 'place'] as const;
export type FolioDetailArchetype = (typeof FOLIO_DETAIL_ARCHETYPES)[number];

export const FOLIO_ARCHETYPE_LABEL: Record<FolioDetailArchetype, string> = {
  character: 'Character',
  creature: 'Creature',
  object: 'Object',
  place: 'Place',
};

export type FolioDetailBotRef = {
  bot_id: string;
  name: string;
  lane: string;
  sprite_ref?: string | null;
  sprite_fallback?: boolean;
};

type FolioDetailAssets = {
  title: string;
  subtitle: string;
  manifestUrl: string;
  modelUrl: string;
  accentHex: string;
  manifest: BuilderDetailManifest;
};

export type FolioDetailBotEntry = FolioDetailAssets & {
  kind: 'bot';
  slug: string;
  aliases: readonly string[];
  archetype: FolioDetailArchetype;
};

export type FolioDetailLaneEntry = FolioDetailAssets & {
  kind: 'lane';
  lane: 'builder';
  archetype: 'object';
};

export type FolioDetailResolution = FolioDetailBotEntry | FolioDetailLaneEntry;

function detailBase(slug: string): string {
  return `/sprites/opengrimoire-agent-detail/${slug}/`;
}

function botEntry(
  slug: string,
  aliases: readonly string[],
  archetype: FolioDetailArchetype,
  title: string,
  subtitle: string,
  accentHex: string,
  manifest: BuilderDetailManifest,
): FolioDetailBotEntry {
  return {
    kind: 'bot',
    slug,
    aliases,
    archetype,
    title,
    subtitle,
    manifestUrl: detailBase(slug) + 'animation.json',
    modelUrl: `/models/opengrimoire-agent/${slug}.glb`,
    accentHex,
    manifest,
  };
}

/** Wave 1 per-bot folio designs. Individual matches win over lane fallbacks. */
export const FOLIO_DETAIL_BOTS: readonly FolioDetailBotEntry[] = [
  botEntry(
    'warden',
    ['warden'],
    'character',
    'Warden',
    'Cyan-visor sentinel with a hex-pane firewall shield.',
    '#00E5FF',
    wardenManifest as BuilderDetailManifest,
  ),
  botEntry(
    'esoterica',
    ['esoterica'],
    'creature',
    'Esoterica',
    'Amethyst owl familiar perched inside a rune halo.',
    '#C470FF',
    esotericaManifest as BuilderDetailManifest,
  ),
  botEntry(
    'forge',
    ['forge'],
    'object',
    'Forge',
    'Cast-iron crucible with a molten inspection grate.',
    '#FF8A1A',
    forgeManifest as BuilderDetailManifest,
  ),
  botEntry(
    'homelab',
    ['homelab', 'homelab-build-forum', 'homelab-shrine'],
    'place',
    'Homelab Shrine',
    'Cutaway rack shrine with patch cables and a desk lamp.',
    '#00E676',
    homelabManifest as BuilderDetailManifest,
  ),
];

export const BUILDER_LANE_DETAIL: FolioDetailLaneEntry = {
  kind: 'lane',
  lane: 'builder',
  archetype: 'object',
  title: 'Arcane Gyro',
  subtitle: 'Shared Builder-lane gyro used when no per-bot design is registered.',
  manifestUrl: BUILDER_DETAIL_MANIFEST_URL,
  modelUrl: BUILDER_MODEL_URL,
  accentHex: '#E6C76E',
  manifest: builderDetailManifest,
};

export function normalizeFolioKey(value: string): string {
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

function botMatchKeys(bot: FolioDetailBotRef): string[] {
  return [bot.bot_id, bot.name].map(normalizeFolioKey).filter(Boolean);
}

export function matchFolioDetailBot(bot: FolioDetailBotRef): FolioDetailBotEntry | null {
  const keys = botMatchKeys(bot);
  for (const entry of FOLIO_DETAIL_BOTS) {
    const aliases = [entry.slug, ...entry.aliases].map(normalizeFolioKey);
    if (keys.some((key) => aliases.some((alias) => keyMatchesAlias(key, alias)))) {
      return entry;
    }
  }
  return null;
}

const KIT_DETAIL: Record<Exclude<BotDesignKit, 'sigil'>, FolioDetailResolution> = {
  sentry: FOLIO_DETAIL_BOTS[0],
  'spirit-owl': FOLIO_DETAIL_BOTS[1],
  'furnace-core': FOLIO_DETAIL_BOTS[2],
  'server-shrine': FOLIO_DETAIL_BOTS[3],
  'arcane-gyro': BUILDER_LANE_DETAIL,
};

export function botDesignSpec(bot: BestiaryBot): BotDesignSpec | null {
  if (isPublicBot(bot)) return null;
  return 'design_spec' in bot ? bot.design_spec : null;
}

export function resolveFolioDetailFromKit(kit: BotDesignKit): FolioDetailResolution | null {
  if (kit === 'sigil') return null;
  return KIT_DETAIL[kit];
}

export function resolveFolioDetail(bot: BestiaryBot): FolioDetailResolution | null {
  const spec = botDesignSpec(bot);
  if (spec) {
    const sigilSprite = typeof bot.sprite_ref === 'string' && bot.sprite_ref.startsWith('sigil:');
    if (spec.inferred && sigilSprite && !matchFolioDetailBot(bot)) return null;
    return resolveFolioDetailFromKit(spec.baseKit);
  }
  const perBot = matchFolioDetailBot(bot);
  if (perBot) return perBot;
  if (showsBuilderDetailToggle(bot)) return BUILDER_LANE_DETAIL;
  return null;
}

export function showsFolioDetailToggle(bot: BestiaryBot): boolean {
  return resolveFolioDetail(bot) !== null;
}

export function folioTintStrength(bot: BestiaryBot, spec: BotDesignSpec | null = botDesignSpec(bot)): number {
  if (!spec) return 0;
  if (!spec.inferred) return 0.72;
  if (matchFolioDetailBot(bot)) return 0;
  if (showsBuilderDetailToggle(bot) && spec.baseKit === 'arcane-gyro') return 0;
  return spec.baseKit === 'sigil' ? 0 : 0.72;
}

export function folioDesignLabel(entry: FolioDetailBotEntry): string {
  return `${FOLIO_ARCHETYPE_LABEL[entry.archetype]} · ${entry.title}`;
}

export function folioDesignLabelFromSpec(spec: BotDesignSpec, entry: FolioDetailResolution): string {
  return `${FOLIO_ARCHETYPE_LABEL[spec.archetype]} · ${entry.title}`;
}

export function isFolioDetailBotEntry(entry: FolioDetailResolution): entry is FolioDetailBotEntry {
  return entry.kind === 'bot';
}
