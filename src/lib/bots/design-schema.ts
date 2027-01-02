import { z } from 'zod';
import type { BotErrorClass, BotValidation } from './schema';
import { scanBotText } from './schema';

export const BOT_DESIGN_MAX_BODY_BYTES = 4096;
export const BOT_DESIGN_EPITHET_MAX = 48;
export const BOT_DESIGN_VISUAL_NOTE_MAX = 160;

export const BOT_DESIGN_ARCHETYPES = ['character', 'creature', 'object', 'place'] as const;
export const BOT_DESIGN_KITS = [
  'sentry',
  'spirit-owl',
  'furnace-core',
  'server-shrine',
  'arcane-gyro',
  'sigil',
] as const;
export const BOT_DESIGN_FINISHES = ['matte', 'satin', 'metallic', 'arcane'] as const;

export type BotDesignArchetype = (typeof BOT_DESIGN_ARCHETYPES)[number];
export type BotDesignKit = (typeof BOT_DESIGN_KITS)[number];
export type BotDesignFinish = (typeof BOT_DESIGN_FINISHES)[number];

const HEX = /^#[0-9A-Fa-f]{6}$/;
const C0_C1 = /[\u0000-\u001F\u007F-\u009F]/g;

export function stripDesignControls(value: string): string {
  return value.replace(C0_C1, '');
}

const hexColor = z.string().regex(HEX);

export const botDesignPaletteSchema = z
  .object({
    primary: hexColor,
    secondary: hexColor,
    accent: hexColor,
    emissive: hexColor,
  })
  .strict();

export const botDesignLoreSchema = z
  .object({
    epithet: z.string().max(BOT_DESIGN_EPITHET_MAX).optional(),
    visualNote: z.string().max(BOT_DESIGN_VISUAL_NOTE_MAX).optional(),
  })
  .strict();

export const botDesignSpecV1 = z
  .object({
    version: z.literal(1),
    archetype: z.enum(BOT_DESIGN_ARCHETYPES),
    baseKit: z.enum(BOT_DESIGN_KITS),
    palette: botDesignPaletteSchema,
    finish: z.enum(BOT_DESIGN_FINISHES),
    lore: botDesignLoreSchema.optional(),
    inferred: z.boolean(),
  })
  .strict();

export type BotDesignPalette = z.infer<typeof botDesignPaletteSchema>;
export type BotDesignLore = z.infer<typeof botDesignLoreSchema>;
export type BotDesignSpec = z.infer<typeof botDesignSpecV1>;

export const botDesignWriteSchema = botDesignSpecV1;

const SCAN_ERRORS = new Set<string>([
  'field_too_long',
  'invalid_characters',
  'contains_email',
  'contains_ip',
  'contains_url',
  'contains_hostname',
  'contains_path',
  'contains_secret',
  'invalid_agent_id',
]);

function loreField(value: string | undefined, max: number): { ok: true; value?: string } | { ok: false; errorClass: BotErrorClass } {
  if (value === undefined) return { ok: true };
  const stripped = stripDesignControls(value).trim();
  if (!stripped) return { ok: true };
  if (stripped.length > max) return { ok: false, errorClass: 'field_too_long' };
  const problem = scanBotText(stripped);
  if (problem) return { ok: false, errorClass: problem };
  return { ok: true, value: stripped };
}

function normalizePalette(palette: BotDesignPalette): BotDesignPalette {
  return {
    primary: palette.primary.toUpperCase(),
    secondary: palette.secondary.toUpperCase(),
    accent: palette.accent.toUpperCase(),
    emissive: palette.emissive.toUpperCase(),
  };
}

/** Validate a stored or resolved spec. Inference may set `inferred: true`. */
export function parseBotDesignSpec(body: unknown): BotValidation<BotDesignSpec> {
  const parsed = botDesignSpecV1.safeParse(body);
  if (!parsed.success) {
    const issues = parsed.error.issues;
    const unknown = issues.find((issue) => issue.code === 'unrecognized_keys');
    const issue = unknown ?? issues[0];
    const top = issue.path[0];
    const field = typeof top === 'string' ? top : undefined;
    let errorClass: BotErrorClass = 'invalid_body';
    if (unknown) errorClass = 'unknown_field';
    else if (issue.code === 'too_big') errorClass = 'field_too_long';
    else if (issue.code === 'invalid_type') {
      errorClass = (issue as { received?: string }).received === 'undefined' ? 'missing_field' : 'invalid_type';
    }
    return field ? { ok: false, errorClass, field } : { ok: false, errorClass };
  }
  return { ok: true, value: { ...parsed.data, palette: normalizePalette(parsed.data.palette) } };
}

/**
 * Validate an operator override. Stored overrides always persist `inferred: false`.
 * `inferred: true` is refused so a saved row can never be skipped at resolve time.
 */
export function validateBotDesignWrite(body: unknown): BotValidation<BotDesignSpec> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, errorClass: 'invalid_body' };
  }
  const record = body as Record<string, unknown>;
  if (record.inferred === true) {
    return { ok: false, errorClass: 'invalid_body', field: 'inferred' };
  }

  const loreRaw = record.lore;
  let lore: BotDesignLore | undefined;
  if (loreRaw !== undefined) {
    if (!loreRaw || typeof loreRaw !== 'object' || Array.isArray(loreRaw)) {
      return { ok: false, errorClass: 'invalid_type', field: 'lore' };
    }
    const loreRecord = loreRaw as Record<string, unknown>;
    for (const key of Object.keys(loreRecord)) {
      if (key !== 'epithet' && key !== 'visualNote') {
        return { ok: false, errorClass: 'unknown_field', field: 'lore' };
      }
    }
    const epithet =
      loreRecord.epithet === undefined
        ? { ok: true as const }
        : typeof loreRecord.epithet === 'string'
          ? loreField(loreRecord.epithet, BOT_DESIGN_EPITHET_MAX)
          : { ok: false as const, errorClass: 'invalid_type' as const };
    if (!epithet.ok) return { ok: false, errorClass: epithet.errorClass, field: 'lore.epithet' };
    const visualNote =
      loreRecord.visualNote === undefined
        ? { ok: true as const }
        : typeof loreRecord.visualNote === 'string'
          ? loreField(loreRecord.visualNote, BOT_DESIGN_VISUAL_NOTE_MAX)
          : { ok: false as const, errorClass: 'invalid_type' as const };
    if (!visualNote.ok) return { ok: false, errorClass: visualNote.errorClass, field: 'lore.visualNote' };
    if (epithet.value || visualNote.value) {
      lore = {
        ...(epithet.value ? { epithet: epithet.value } : {}),
        ...(visualNote.value ? { visualNote: visualNote.value } : {}),
      };
    }
  }

  const candidate = {
    ...record,
    inferred: false,
    ...(lore ? { lore } : { lore: undefined }),
  };
  if (!lore) delete (candidate as { lore?: unknown }).lore;

  const parsed = parseBotDesignSpec(candidate);
  if (!parsed.ok) {
    if (SCAN_ERRORS.has(parsed.errorClass)) return parsed;
    return parsed;
  }
  return { ok: true, value: { ...parsed.value, inferred: false, ...(lore ? { lore } : {}) } };
}

export function serializeBotDesignSpec(spec: BotDesignSpec): string {
  return JSON.stringify({
    version: 1,
    archetype: spec.archetype,
    baseKit: spec.baseKit,
    palette: spec.palette,
    finish: spec.finish,
    ...(spec.lore ? { lore: spec.lore } : {}),
    inferred: spec.inferred,
  });
}
