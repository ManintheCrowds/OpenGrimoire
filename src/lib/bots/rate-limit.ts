/**
 * Bounded in-memory sliding-window limiter for authenticated Bestiary writes (single Node process).
 */
export const BOTS_RATE_WINDOW_MS = 60_000;
export const BOTS_RATE_PER_BOT = 60;
export const BOTS_RATE_GLOBAL = 600;
export const BOTS_RATE_MAX_TRACKED = 1000;

export type BotRateResult = { ok: true } | { ok: false; retryAfter: number };

export function createBotRateLimiter(options?: {
  windowMs?: number;
  perBot?: number;
  global?: number;
  maxTracked?: number;
}) {
  const windowMs = options?.windowMs ?? BOTS_RATE_WINDOW_MS;
  const perBot = options?.perBot ?? BOTS_RATE_PER_BOT;
  const globalMax = options?.global ?? BOTS_RATE_GLOBAL;
  const maxTracked = options?.maxTracked ?? BOTS_RATE_MAX_TRACKED;
  let globalHits: number[] = [];
  const bots = new Map<string, number[]>();

  function current(times: number[], now: number): number[] {
    return times.filter((t) => t > now - windowMs);
  }

  function denied(times: number[], now: number): BotRateResult {
    const oldest = times.length ? times[0] : now;
    const retryAfter = Math.max(1, Math.min(Math.ceil(windowMs / 1000), Math.ceil((oldest + windowMs - now) / 1000)));
    return { ok: false, retryAfter };
  }

  return {
    /** Count every authenticated request before reading its body. */
    takeGlobal(now: number = Date.now()): BotRateResult {
      globalHits = current(globalHits, now);
      if (globalHits.length >= globalMax) return denied(globalHits, now);
      globalHits.push(now);
      return { ok: true };
    },
    takeBot(botId: string, now: number = Date.now()): BotRateResult {
      const existing = bots.get(botId);
      const times = existing ? current(existing, now) : [];
      if (times.length >= perBot) {
        bots.set(botId, times);
        return denied(times, now);
      }
      if (!bots.has(botId) && bots.size >= maxTracked) {
        let earliest = Infinity;
        bots.forEach((hits, key) => {
          const live = current(hits, now);
          if (live.length === 0) bots.delete(key);
          else {
            bots.set(key, live);
            earliest = Math.min(earliest, live[live.length - 1]);
          }
        });
        // Fail closed rather than evicting an active bot and resetting its limit.
        if (bots.size >= maxTracked) return denied(Number.isFinite(earliest) ? [earliest] : [], now);
      }
      times.push(now);
      bots.set(botId, times);
      return { ok: true };
    },
  };
}

const limiter = createBotRateLimiter();

export function getBotRateLimiter() {
  return limiter;
}
