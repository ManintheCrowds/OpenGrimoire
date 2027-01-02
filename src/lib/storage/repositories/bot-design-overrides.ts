import { getSqlite } from '@/db/client';
import { parseBotDesignSpec, serializeBotDesignSpec, type BotDesignSpec } from '@/lib/bots/design-schema';

export type BotDesignOverride = {
  bot_id: string;
  spec: BotDesignSpec;
  updated_at: string;
};

type Row = { bot_id: string; spec_json: string; updated_at: string };

function decode(row: Row): BotDesignOverride | null {
  try {
    const parsed = parseBotDesignSpec(JSON.parse(row.spec_json));
    if (!parsed.ok || parsed.value.inferred) return null;
    return { bot_id: row.bot_id, spec: { ...parsed.value, inferred: false }, updated_at: row.updated_at };
  } catch {
    return null;
  }
}

export function getBotDesignOverride(botId: string): BotDesignOverride | null {
  const row = getSqlite()
    .prepare('SELECT bot_id, spec_json, updated_at FROM bot_design_overrides WHERE bot_id = ?')
    .get(botId) as Row | undefined;
  return row ? decode(row) : null;
}

export function listBotDesignOverrides(): Map<string, BotDesignOverride> {
  const rows = getSqlite()
    .prepare('SELECT bot_id, spec_json, updated_at FROM bot_design_overrides')
    .all() as Row[];
  const out = new Map<string, BotDesignOverride>();
  for (const row of rows) {
    const decoded = decode(row);
    if (decoded) out.set(row.bot_id, decoded);
  }
  return out;
}

export function upsertBotDesignOverride(botId: string, spec: BotDesignSpec, now: Date = new Date()): BotDesignOverride {
  const stored = { ...spec, inferred: false as const };
  const updatedAt = now.toISOString();
  getSqlite()
    .prepare(
      `INSERT INTO bot_design_overrides (bot_id, spec_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(bot_id) DO UPDATE SET spec_json = excluded.spec_json, updated_at = excluded.updated_at`,
    )
    .run(botId, serializeBotDesignSpec(stored), updatedAt);
  return { bot_id: botId, spec: stored, updated_at: updatedAt };
}

/** Idempotent: missing rows are a successful no-op. */
export function deleteBotDesignOverride(botId: string): void {
  getSqlite().prepare('DELETE FROM bot_design_overrides WHERE bot_id = ?').run(botId);
}

export function botHasProfileRow(botId: string): boolean {
  return (
    getSqlite().prepare('SELECT 1 FROM bot_profile_records WHERE bot_id = ? LIMIT 1').get(botId) !== undefined
  );
}
