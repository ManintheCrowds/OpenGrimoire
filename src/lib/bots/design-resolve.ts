import { getBotDesignOverride, listBotDesignOverrides } from '@/lib/storage/repositories/bot-design-overrides';
import { inferBotDesignSpec, isPinnedDesign, type BotDesignInferInput } from './design-infer';
import type { BotDesignSpec } from './design-schema';

export function resolveBotDesignSpec(
  input: BotDesignInferInput,
  override: BotDesignSpec | null = getBotDesignOverride(input.bot_id)?.spec ?? null,
): BotDesignSpec {
  if (override) return { ...override, inferred: false };
  return inferBotDesignSpec(input);
}

export function resolveBotDesignTintStrength(
  input: BotDesignInferInput,
  spec: BotDesignSpec,
): number {
  if (!spec.inferred) return 0.72;
  if (isPinnedDesign(input)) return 0;
  return spec.baseKit === 'sigil' ? 0 : 0.72;
}

export function loadDesignOverrideMap(): Map<string, BotDesignSpec> {
  const rows = listBotDesignOverrides();
  const out = new Map<string, BotDesignSpec>();
  rows.forEach((row, id) => out.set(id, row.spec));
  return out;
}
