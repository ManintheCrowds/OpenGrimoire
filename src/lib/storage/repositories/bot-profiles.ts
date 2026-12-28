import { createHash, randomUUID } from 'crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { getDb, getSqlite } from '@/db/client';
import { botProfileRecords } from '@/db/schema';
import { DIGEST_HISTORY_DAYS, REPLAY_HISTORY_DAYS, daysBefore, type HistoryPage, type HistoryReadOptions } from '@/lib/storage/history-bounds';
import { mergeHistoryPages, readBaselineRows, readHistoryRows } from '@/lib/storage/history-query';
import {
  canonicalProfile,
  validateStoredBotProfile,
  type BotProfile,
  type ValidatedHeartbeat,
} from '@/lib/bots/schema';

/**
 * Append-only Bestiary profiles. Updates are always refused by triggers. The sole deletion path
 * is pruneExpiredBotProfiles, which removes records older than 90 days.
 */
export const BOT_PROFILE_RETENTION_DAYS = 90;
const RETENTION_MS = BOT_PROFILE_RETENTION_DAYS * 24 * 60 * 60 * 1000;

type Row = typeof botProfileRecords.$inferSelect;

export type BotProfileRecord = {
  seq: number;
  id: string;
  bot_id: string;
  received_at: string;
  heartbeat_id: string | null;
  /** null when the stored row fails re-validation. */
  profile: BotProfile | null;
};

export class BotProfileConflictError extends Error {
  constructor() {
    super('heartbeat_conflict');
  }
}

export class BotPersonalLaneError extends Error {
  constructor() {
    super('personal_lane_locked');
  }
}

export function isPersonalBot(botId: string): boolean {
  return getSqlite()
    .prepare('SELECT 1 FROM bot_personal_classifications WHERE bot_id = ?')
    .get(botId) !== undefined;
}

export function listPersonalBotIds(): Set<string> {
  const rows = getSqlite()
    .prepare('SELECT bot_id FROM bot_personal_classifications')
    .all() as { bot_id: string }[];
  return new Set(rows.map((r) => r.bot_id));
}

/**
 * Local operator override. Not exposed through HTTP or MCP. Releasing the marker does not itself
 * publish anything: the next heartbeat must explicitly request public visibility.
 */
export function releasePersonalBot(botId: string): boolean {
  const sqlite = getSqlite();
  return sqlite
    .transaction(() => sqlite.prepare('DELETE FROM bot_personal_classifications WHERE bot_id = ?').run(botId).changes > 0)
    .immediate();
}

export function botProfileRetentionCutoff(now: Date = new Date()): string {
  if (!Number.isFinite(now.getTime())) throw new Error('invalid retention clock');
  return new Date(now.getTime() - RETENTION_MS).toISOString();
}

function decode(row: Row): BotProfileRecord {
  let profile: BotProfile | null = null;
  try {
    const parsed = validateStoredBotProfile({
      schema_version: row.schemaVersion,
      bot_id: row.botId,
      name: row.name,
      lane: row.lane,
      current_work: row.currentWork,
      active_routines_count: row.activeRoutinesCount,
      open_prs: JSON.parse(row.openPrsJson),
      pending_approvals: JSON.parse(row.pendingApprovalsJson),
      recent_trophies: JSON.parse(row.recentTrophiesJson),
      skills: JSON.parse(row.skillsJson),
      handoff_targets: JSON.parse(row.handoffTargetsJson),
      usage_hint: row.usageHintJson === null ? null : JSON.parse(row.usageHintJson),
      sprite_ref: row.spriteRef,
      provenance: row.provenance,
      visibility: row.visibility,
      last_seen_at: row.lastSeenAt,
    });
    if (parsed.ok && Number.isFinite(Date.parse(row.receivedAt))) profile = parsed.value.profile;
  } catch {
    profile = null;
  }
  return {
    seq: row.seq,
    id: row.id,
    bot_id: row.botId,
    received_at: row.receivedAt,
    heartbeat_id: row.heartbeatId,
    profile,
  };
}

function pruneWithinTransaction(now: Date): number {
  const sqlite = getSqlite();
  const cutoff = botProfileRetentionCutoff(now);
  sqlite.prepare('INSERT INTO bot_profile_retention_guard (id, cutoff) VALUES (1, ?)').run(cutoff);
  const result = sqlite.prepare('DELETE FROM bot_profile_records WHERE received_at < ?').run(cutoff);
  sqlite.prepare('DELETE FROM bot_profile_retention_guard').run();
  return result.changes;
}

/**
 * Delete profile records whose server received_at is strictly older than 90 days.
 * A record exactly 90 days old is retained. Team status records are not touched.
 */
export function pruneExpiredBotProfiles(now: Date = new Date()): number {
  const sqlite = getSqlite();
  return sqlite.transaction(() => pruneWithinTransaction(now)).immediate();
}

export function findBotProfileByHeartbeatId(botId: string, heartbeatId: string): BotProfileRecord | null {
  const row = getDb()
    .select()
    .from(botProfileRecords)
    .where(and(eq(botProfileRecords.botId, botId), eq(botProfileRecords.heartbeatId, heartbeatId)))
    .get();
  return row ? decode(row) : null;
}

export type AppendBotProfileResult = { record: BotProfileRecord; created: boolean };

/**
 * Append one validated profile, or return the existing record for an idempotent replay.
 * Seed provenance is accepted only from the explicit local seed loader.
 */
export function appendBotProfileRecord(
  input: ValidatedHeartbeat,
  options: { now?: Date; seed?: boolean } = {},
): AppendBotProfileResult {
  const now = options.now ?? new Date();
  const sqlite = getSqlite();
  return sqlite
    .transaction((): AppendBotProfileResult => {
      pruneWithinTransaction(now);
      const checked = validateStoredBotProfile({
        ...input.profile,
        ...(input.heartbeat_id !== null ? { heartbeat_id: input.heartbeat_id } : {}),
      });
      if (!checked.ok) throw new Error('invalid bot profile');
      const profile = checked.value.profile;
      const heartbeatId = checked.value.heartbeat_id;
      if (profile.provenance === 'seed' && !options.seed) throw new Error('seed provenance not allowed');

      // Check before idempotent replays so an older public snapshot cannot be replayed as success.
      if (profile.visibility === 'public' && (profile.lane === 'personal' || isPersonalBot(profile.bot_id))) {
        throw new BotPersonalLaneError();
      }

      const hash = createHash('sha256').update(canonicalProfile(profile)).digest('hex');
      const db = getDb();
      const existing =
        heartbeatId !== null
          ? db
              .select()
              .from(botProfileRecords)
              .where(
                and(
                  eq(botProfileRecords.botId, profile.bot_id),
                  eq(botProfileRecords.heartbeatId, heartbeatId),
                ),
              )
              .get()
          : db
              .select()
              .from(botProfileRecords)
              .where(eq(botProfileRecords.botId, profile.bot_id))
              .orderBy(desc(botProfileRecords.seq))
              .limit(1)
              .get();

      if (existing) {
        if (existing.payloadHash === hash) return { record: decode(existing), created: false };
        if (heartbeatId !== null) throw new BotProfileConflictError();
      }

      const row = db
        .insert(botProfileRecords)
        .values({
          id: randomUUID(),
          schemaVersion: 1,
          botId: profile.bot_id,
          name: profile.name,
          lane: profile.lane,
          currentWork: profile.current_work,
          activeRoutinesCount: profile.active_routines_count,
          openPrsJson: JSON.stringify(profile.open_prs),
          pendingApprovalsJson: JSON.stringify(profile.pending_approvals),
          recentTrophiesJson: JSON.stringify(profile.recent_trophies),
          skillsJson: JSON.stringify(profile.skills),
          handoffTargetsJson: JSON.stringify(profile.handoff_targets),
          usageHintJson: profile.usage_hint === null ? null : JSON.stringify(profile.usage_hint),
          spriteRef: profile.sprite_ref,
          provenance: profile.provenance,
          visibility: profile.visibility,
          lastSeenAt: profile.last_seen_at,
          heartbeatId,
          payloadHash: hash,
          receivedAt: now.toISOString(),
        })
        .returning()
        .get();
      return { record: decode(row), created: true };
    })
    .immediate();
}

/** Latest retained profile per bot. Expired rows are pruned before reading. */
export function listLatestBotProfiles(now: Date = new Date()): BotProfileRecord[] {
  pruneExpiredBotProfiles(now);
  return getDb()
    .select()
    .from(botProfileRecords)
    .where(sql`${botProfileRecords.seq} IN (SELECT MAX(seq) FROM bot_profile_records GROUP BY bot_id)`)
    .orderBy(botProfileRecords.botId)
    .all()
    .map(decode);
}

type RawProfile = {
  seq: number; id: string; schema_version: number; bot_id: string; name: string; lane: string;
  current_work: string | null; active_routines_count: number | null; open_prs_json: string;
  pending_approvals_json: string; recent_trophies_json: string; skills_json: string;
  handoff_targets_json: string; usage_hint_json: string | null; sprite_ref: string | null;
  provenance: string; visibility: string; last_seen_at: string | null; heartbeat_id: string | null;
  payload_hash: string; received_at: string;
};

function decodeRaw(r: RawProfile): BotProfileRecord {
  return decode({
    seq: r.seq,
    id: r.id,
    schemaVersion: r.schema_version,
    botId: r.bot_id,
    name: r.name,
    lane: r.lane,
    currentWork: r.current_work,
    activeRoutinesCount: r.active_routines_count,
    openPrsJson: r.open_prs_json,
    pendingApprovalsJson: r.pending_approvals_json,
    recentTrophiesJson: r.recent_trophies_json,
    skillsJson: r.skills_json,
    handoffTargetsJson: r.handoff_targets_json,
    usageHintJson: r.usage_hint_json,
    spriteRef: r.sprite_ref,
    provenance: r.provenance,
    visibility: r.visibility,
    lastSeenAt: r.last_seen_at,
    heartbeatId: r.heartbeat_id,
    payloadHash: r.payload_hash,
    receivedAt: r.received_at,
  } as Row);
}

function decodePage(page: HistoryPage<RawProfile>): HistoryPage<BotProfileRecord> {
  return { records: page.records.map(decodeRaw), truncated: page.truncated };
}

/** Bounded retained profile history. Expired rows are ignored without writing. */
export function readBotProfileHistory(options: HistoryReadOptions): HistoryPage<BotProfileRecord> {
  const cutoff = botProfileRetentionCutoff(options.now);
  const until = options.until < options.now.toISOString() ? options.until : options.now.toISOString();
  return decodePage(readHistoryRows<RawProfile>(getSqlite(), 'profile', { ...options, until }, cutoff));
}

/** Latest retained profile before an interval, per bot, bounded and read-only. */
export function readBotProfileBaselines(options: HistoryReadOptions): HistoryPage<BotProfileRecord> {
  return decodePage(readBaselineRows<RawProfile>(
    getSqlite(), 'profile', options, botProfileRetentionCutoff(options.now),
  ));
}

/**
 * Retained profile records for a digest: every record in (since, now], plus the latest earlier
 * record per bot as a baseline. Expired rows are ignored without writing; normal bot reads prune them.
 */
export function readBotProfilesForDigest(
  since: string,
  now: Date = new Date(),
  publicOnly = false,
): HistoryPage<BotProfileRecord> {
  const lower = daysBefore(now, DIGEST_HISTORY_DAYS);
  const effective = Date.parse(since) < Date.parse(lower) ? lower : since;
  const options: HistoryReadOptions = { since: effective, until: now.toISOString(), now, publicOnly };
  const records = readBotProfileHistory(options);
  const baselines = readBotProfileBaselines(options);
  // A record exactly at the retention boundary is retained. When the caller asked for an earlier
  // start, include those boundary records in the interval rather than treating them as a baseline.
  return mergeHistoryPages(baselines, records);
}

export function listBotProfilesForDigest(since: string, now: Date = new Date()): BotProfileRecord[] {
  return readBotProfilesForDigest(since, now).records;
}

/** All retained profile records up to now, bounded, used to establish historical visibility. */
export function readRetainedBotProfilesForDigest(
  now: Date = new Date(),
  publicOnly = false,
): HistoryPage<BotProfileRecord> {
  return readBotProfileHistory({
    since: botProfileRetentionCutoff(now),
    until: now.toISOString(),
    now,
    inclusive: true,
    publicOnly,
  });
}

export function listRetainedBotProfilesForDigest(now: Date = new Date()): BotProfileRecord[] {
  return readRetainedBotProfilesForDigest(now).records;
}

/** Current retained profile for one bot, without pruning or other writes. */
export function readCurrentBotProfile(botId: string, now: Date = new Date()): BotProfileRecord | null {
  const row = getSqlite().prepare(
    'SELECT * FROM bot_profile_records WHERE bot_id = ? AND received_at >= ? AND received_at <= ? ORDER BY seq DESC LIMIT 1',
  ).get(botId, botProfileRetentionCutoff(now), now.toISOString()) as RawProfile | undefined;
  return row ? decodeRaw(row) : null;
}

/** Historical public profile applicable at a recorded time; mixed or private ties fail closed. */
export function readPublicBotProfileAt(botId: string, at: string, now: Date = new Date()): BotProfileRecord | null {
  const sqlite = getSqlite();
  const row = sqlite.prepare(
    'SELECT * FROM bot_profile_records WHERE bot_id = ? AND received_at >= ? AND received_at <= ? ORDER BY received_at DESC, seq DESC LIMIT 1',
  ).get(botId, botProfileRetentionCutoff(now), at) as RawProfile | undefined;
  if (!row) return null;
  const hiddenTie = sqlite.prepare(
    "SELECT 1 FROM bot_profile_records WHERE bot_id = ? AND received_at = ? AND (visibility <> 'public' OR lane = 'personal') LIMIT 1",
  ).get(botId, row.received_at);
  if (hiddenTie) return null;
  const record = decodeRaw(row);
  return record.profile?.visibility === 'public' && record.profile.lane !== 'personal' ? record : null;
}

/** Whether any retained or stored record identifies this bot, without writing. */
export function botHasReplayRecords(botId: string, now: Date = new Date()): boolean {
  const sqlite = getSqlite();
  if (readCurrentBotProfile(botId, now)) return true;
  const team = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'team_status_records'").get();
  if (!team) return false;
  return sqlite.prepare(
    'SELECT 1 FROM team_status_records WHERE agent_id = ? AND received_at >= ? AND received_at <= ? ORDER BY received_at DESC LIMIT 1',
  ).get(botId, daysBefore(now, REPLAY_HISTORY_DAYS), now.toISOString()) !== undefined;
}

export function listBotProfileHistory(botId: string, limit = 20, now: Date = new Date()): BotProfileRecord[] {
  pruneExpiredBotProfiles(now);
  const capped = Math.max(1, Math.min(20, Math.trunc(limit) || 1));
  return getDb()
    .select()
    .from(botProfileRecords)
    .where(eq(botProfileRecords.botId, botId))
    .orderBy(desc(botProfileRecords.seq))
    .limit(capped)
    .all()
    .map(decode);
}

/** Explicit local seed loader. Never called automatically by the server. */
export function seedBotProfiles(entries: unknown[], now: Date = new Date()): number {
  const validated = entries.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('invalid seed entry');
    const record = entry as Record<string, unknown>;
    if (record.provenance !== undefined && record.provenance !== 'seed') {
      throw new Error('invalid seed provenance');
    }
    const result = validateStoredBotProfile({ ...record, provenance: 'seed' });
    if (!result.ok) throw new Error('invalid seed entry');
    return result.value;
  });
  return getSqlite()
    .transaction(() => {
      let created = 0;
      for (const entry of validated) {
        if (appendBotProfileRecord(entry, { now, seed: true }).created) created++;
      }
      return created;
    })
    .immediate();
}
