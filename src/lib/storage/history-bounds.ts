/** Hard bounds for read-only Bestiary history queries. */
export const HISTORY_DAY_MS = 24 * 60 * 60 * 1000;
export const HISTORY_SCAN_LIMIT = 1000;
export const DIGEST_HISTORY_DAYS = 90;
export const REPLAY_HISTORY_DAYS = 365;

export type HistoryPage<T> = { records: T[]; truncated: boolean };

export type HistoryReadOptions = {
  since: string;
  until: string;
  now: Date;
  inclusive?: boolean;
  publicOnly?: boolean;
  botId?: string;
  limit?: number;
};

export function historyLimit(limit: number | undefined): number {
  if (limit === undefined) return HISTORY_SCAN_LIMIT;
  if (!Number.isFinite(limit)) throw new Error('invalid history limit');
  return Math.max(1, Math.min(HISTORY_SCAN_LIMIT, Math.trunc(limit)));
}

export function clampHistorySince(since: string, lower: string): string {
  const ms = Date.parse(since);
  if (!Number.isFinite(ms)) throw new Error('invalid history interval');
  return ms < Date.parse(lower) ? lower : new Date(ms).toISOString();
}

export function daysBefore(now: Date | string, days: number): string {
  const ms = typeof now === 'string' ? Date.parse(now) : now.getTime();
  if (!Number.isFinite(ms)) throw new Error('invalid history clock');
  return new Date(ms - days * HISTORY_DAY_MS).toISOString();
}

/** The profile state applicable at a given time must be public, including every tied record. */
export function historicalPublicFilter(idExpr: string, timeExpr: string): string {
  return "EXISTS (" +
    " SELECT 1 FROM bot_profile_records hp WHERE hp.seq = (" +
    " SELECT h.seq FROM bot_profile_records h WHERE h.bot_id = " + idExpr +
    " AND h.received_at >= ? AND h.received_at <= " + timeExpr +
    " ORDER BY h.received_at DESC, h.seq DESC LIMIT 1)" +
    " AND hp.visibility = 'public' AND hp.lane <> 'personal'" +
    " AND NOT EXISTS (SELECT 1 FROM bot_profile_records tie" +
    " WHERE tie.bot_id = hp.bot_id AND tie.received_at = hp.received_at" +
    " AND (tie.visibility <> 'public' OR tie.lane = 'personal')))";
}

/**
 * SQL prefilter for the public projection. Filtering before LIMIT keeps private records from
 * consuming the public row budget or changing its truncation flag. The service revalidates rows.
 */
export function publicHistoryFilter(
  kind: 'profile' | 'team',
  alias: string,
  now: Date,
): { sql: string; params: string[] } {
  const until = now.toISOString();
  const cutoff = daysBefore(now, 90);
  const id = alias + (kind === 'profile' ? '.bot_id' : '.agent_id');
  const current =
    "EXISTS (SELECT 1 FROM bot_profile_records cur WHERE cur.seq = (" +
    "SELECT c.seq FROM bot_profile_records c WHERE c.bot_id = " + id +
    " AND c.received_at >= ? AND c.received_at <= ? ORDER BY c.seq DESC LIMIT 1)" +
    " AND cur.visibility = 'public' AND cur.lane <> 'personal')" +
    " AND NOT EXISTS (SELECT 1 FROM bot_personal_classifications pc WHERE pc.bot_id = " + id + ")";
  if (kind === 'profile') {
    // Only changes visible in the public projection count toward its budget.
    const changed =
      "NOT EXISTS (SELECT 1 FROM bot_profile_records prev WHERE prev.seq = (" +
      "SELECT p2.seq FROM bot_profile_records p2 WHERE p2.bot_id = " + alias + ".bot_id" +
      " AND p2.received_at >= ? AND p2.received_at <= ?" +
      " AND (p2.received_at < " + alias + ".received_at OR (p2.received_at = " + alias +
      ".received_at AND p2.seq < " + alias + ".seq))" +
      " AND p2.visibility = 'public' AND p2.lane <> 'personal'" +
      " ORDER BY p2.received_at DESC, p2.seq DESC LIMIT 1)" +
      " AND prev.name = " + alias + ".name AND prev.lane = " + alias + ".lane" +
      " AND prev.provenance = " + alias + ".provenance)";
    return {
      sql: alias + ".visibility = 'public' AND " + alias + ".lane <> 'personal' AND " + current + " AND " + changed,
      params: [cutoff, until, cutoff, until],
    };
  }
  return {
    sql: current + " AND " + historicalPublicFilter(alias + '.agent_id', alias + '.received_at'),
    params: [cutoff, until, cutoff],
  };
}
