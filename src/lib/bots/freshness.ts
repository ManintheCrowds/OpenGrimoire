export const BESTIARY_FRESH_MAX_MIN = 15;
export const BESTIARY_ACTIVE_MAX_MIN = 60;
export const BESTIARY_STALE_MIN = 120;
export const BESTIARY_OFFLINE_MIN = 1440;

export type BotFreshness = 'fresh' | 'aging' | 'stale' | 'offline';

/** Freshness from server receipt times only. Any missing or unparsable time fails closed. */
export function computeBotFreshness(
  received: Array<string | null | undefined>,
  now: Date = new Date(),
): { freshness: BotFreshness; received_at: string | null; age_ms: number | null } {
  const offline = { freshness: 'offline' as const, received_at: null, age_ms: null };
  if (received.length === 0 || !Number.isFinite(now.getTime())) return offline;
  let newest = -Infinity;
  for (const value of received) {
    if (typeof value !== 'string' || !value) return offline;
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) return offline;
    if (ms > newest) newest = ms;
  }
  const age = now.getTime() - newest;
  const received_at = new Date(newest).toISOString();
  // A server receipt in the future indicates clock trouble; do not present it as fresh.
  if (age < 0) return { freshness: 'offline', received_at, age_ms: null };
  const minutes = age / 60_000;
  let freshness: BotFreshness;
  if (minutes <= BESTIARY_FRESH_MAX_MIN) freshness = 'fresh';
  else if (minutes <= BESTIARY_STALE_MIN) freshness = 'aging';
  else if (minutes <= BESTIARY_OFFLINE_MIN) freshness = 'stale';
  else freshness = 'offline';
  return { freshness, received_at, age_ms: age };
}
