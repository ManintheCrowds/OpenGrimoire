import { z } from 'zod';
import type { TeamErrorClass } from '@/lib/team/errors';
import { isTeamAgentId } from '@/lib/team/schema';
import { scanTeamAgentId, scanTeamText, teamTextVariants } from '@/lib/team/text-guard';

export const BOTS_HEARTBEAT_MAX_BODY_BYTES = 16384;
export const BOT_LANES = ['builder','scout','security','creative','ops','pm','necromancer','research','personal','other'] as const;
export const BOT_PROVENANCE_CLIENT = ['live', 'synthetic'] as const;
export const BOT_PROVENANCE = ['live', 'synthetic', 'seed'] as const;
export const BOT_VISIBILITY = ['private', 'public'] as const;
export const CI_STATES = ['success','failure','pending','error','none','unknown'] as const;
export const APPROVAL_KINDS = ['pr_merge','pr_close','clarification','noca_gate','routine_budget','other'] as const;
export const BOT_EFFECTIVE_STATUSES = ['active','idle','blocked','sleeping','stale','offline'] as const;

export type BotErrorClass =
  | TeamErrorClass
  | 'invalid_filter'
  | 'not_found'
  | 'heartbeat_conflict'
  | 'loopback_required'
  | 'method_not_allowed'
  | 'rate_limited'
  | 'personal_lane_locked';

export type BotValidation<T> =
  | { ok: true; value: T }
  | { ok: false; errorClass: BotErrorClass; field?: string };

const SSN = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/;
const PHONE = /(?:(?<![\w])(?:\+?1[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]\d{3}[ .-]\d{4}(?!\d))|(?:\+\d[\d ().-]{8,}\d)/;
const CARD = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Additional PII checks; a match rejects the whole request. */
function extraPii(value: string): TeamErrorClass | null {
  for (const v of teamTextVariants(value)) {
    if (SSN.test(v) || PHONE.test(v)) return 'invalid_body';
    for (const m of Array.from(v.matchAll(CARD))) {
      const digits = m[0].replace(/[ -]/g, '');
      if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return 'invalid_body';
    }
  }
  return null;
}

export function scanBotText(value: string): TeamErrorClass | null {
  return scanTeamText(value) ?? extraPii(value);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Scan structured identifiers, including repository names up to 100 characters. */
export function scanBotId(value: string): TeamErrorClass | null {
  if (value.length > 80) {
    // Overlapping windows keep every 40-character run intact.
    for (let start = 0; start < value.length; start += 40) {
      const part = value.slice(start, start + 80);
      const problem = scanBotId(part);
      if (problem) return problem;
      if (start + 80 >= value.length) break;
    }
    return null;
  }
  const lower = value.toLowerCase();
  const problem = UUID.test(value) ? scanTeamAgentId(lower) : scanTeamAgentId(value);
  if (problem) return problem;
  if (UUID.test(value)) return null;
  return extraPii(value);
}

export const RESERVED_BOT_IDS = ['heartbeat', 'digest', 'replay'] as const;

export function isReservedBotId(value: string): boolean {
  return (RESERVED_BOT_IDS as readonly string[]).includes(value.normalize('NFKC').trim().toLowerCase());
}

export function isBotId(value: string): boolean {
  return !isReservedBotId(value) && isTeamAgentId(value) && (UUID.test(value) || extraPii(value) === null);
}

function checked(schema: z.ZodString, scan: (v: string) => TeamErrorClass | null) {
  return schema.superRefine((v, ctx) => {
    const problem = scan(v);
    if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  });
}

const botId = checked(z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/), (v) => {
  if (isReservedBotId(v)) return 'invalid_agent_id';
  if (isBotId(v)) return null;
  return scanTeamAgentId(v) ?? 'invalid_agent_id';
});
const label = checked(z.string().min(1).max(80), (v) => scanBotText(v) ?? (v.trim() ? null : 'invalid_body'));
const slug = checked(z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/), scanBotId);
const repoName = checked(
  z.string().regex(/^[A-Za-z0-9._-]{1,100}$/),
  (v) => (v === '.' || v === '..' || v.includes('..') ? 'invalid_body' : scanBotId(v)),
);
const prNumber = z.number().int().positive().max(1_000_000);
const isoUtc = z
  .string()
  .max(40)
  .datetime({ offset: true })
  .refine((v) => /(?:Z|[+-]\d{2}:\d{2})$/.test(v) && Number.isFinite(Date.parse(v)));

export function githubPrUrl(repo: string, number: number): string {
  return `https://github.com/ManintheCrowds/${encodeURIComponent(repo)}/pull/${number}`;
}

const githubPr = z.object({ type: z.literal('github_pr'), repo: repoName, number: prNumber }).strict();
const noTarget = z.object({ type: z.literal('none') }).strict();

export const openPrSchema = z.object({
  repo: repoName,
  number: prNumber,
  draft: z.boolean(),
  ci_state: z.enum(CI_STATES),
}).strict();

export const pendingApprovalSchema = z.object({
  id: checked(z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/), scanBotId),
  kind: z.enum(APPROVAL_KINDS),
  summary: label,
  target: z.discriminatedUnion('type', [
    githubPr,
    z.object({
      type: z.literal('clarification'),
      id: checked(z.string().regex(/^[A-Za-z0-9-]{1,64}$/), scanBotId),
    }).strict(),
    noTarget,
  ]),
  created_at: isoUtc,
}).strict();

export const trophySchema = z.object({
  label,
  ref: z.discriminatedUnion('type', [githubPr, noTarget]),
  completed_at: isoUtc,
}).strict();

export const SPRITE_DIR = /^\/sprites\/[a-z0-9][a-z0-9/_-]{0,80}\/$/;
export const SPRITE_SIGIL = /^sigil:[a-z0-9][a-z0-9-]{0,63}$/;

export const spriteRefSchema = z.string().max(100).superRefine((v, ctx) => {
  const valid =
    (SPRITE_DIR.test(v) || SPRITE_SIGIL.test(v)) &&
    !v.includes('..') &&
    !v.includes('//') &&
    !/[\r\n]/.test(v);
  if (!valid) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'invalid_body' });
    return;
  }
  const parts = v.startsWith('sigil:') ? [v.slice(6)] : v.slice('/sprites/'.length, -1).split('/');
  for (const part of parts) {
    const problem = scanBotId(part);
    if (problem) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
      return;
    }
  }
});

export const usageHintSchema = z.object({
  tier: z.enum(['low', 'medium', 'high']).optional(),
  runs_24h: z.number().int().min(0).max(100_000).optional(),
}).strict();

const shape = {
  schema_version: z.literal(1).optional(),
  bot_id: botId,
  name: label,
  lane: z.enum(BOT_LANES),
  current_work: label.nullable().optional(),
  active_routines_count: z.number().int().min(0).max(999).nullable().optional(),
  open_prs: z.array(openPrSchema).max(20).optional(),
  pending_approvals: z.array(pendingApprovalSchema).max(20).optional(),
  recent_trophies: z.array(trophySchema).max(5).optional(),
  skills: z.array(slug).max(30).optional(),
  handoff_targets: z.array(botId).max(20).optional(),
  usage_hint: usageHintSchema.nullable().optional(),
  sprite_ref: spriteRefSchema.nullable().optional(),
  provenance: z.enum(BOT_PROVENANCE_CLIENT).optional(),
  visibility: z.enum(BOT_VISIBILITY).optional(),
  last_seen_at: isoUtc.nullable().optional(),
  heartbeat_id: checked(z.string().regex(/^[A-Za-z0-9-]{8,64}$/), scanBotId).optional(),
};

export const familiarHeartbeatV1 = z.object(shape).strict();
export const storedHeartbeatV1 = z.object({
  ...shape,
  provenance: z.enum(BOT_PROVENANCE).optional(),
}).strict();

export type FamiliarHeartbeat = z.infer<typeof storedHeartbeatV1>;

export type BotProfile = {
  schema_version: 1;
  bot_id: string;
  name: string;
  lane: (typeof BOT_LANES)[number];
  current_work: string | null;
  active_routines_count: number | null;
  open_prs: z.infer<typeof openPrSchema>[];
  pending_approvals: z.infer<typeof pendingApprovalSchema>[];
  recent_trophies: z.infer<typeof trophySchema>[];
  skills: string[];
  handoff_targets: string[];
  usage_hint: z.infer<typeof usageHintSchema> | null;
  sprite_ref: string | null;
  provenance: (typeof BOT_PROVENANCE)[number];
  visibility: (typeof BOT_VISIBILITY)[number];
  last_seen_at: string | null;
};

const SERVER_ONLY: Record<string, BotErrorClass> = {
  source: 'source_not_allowed',
  resolved_by_andre_at: 'field_not_allowed',
  received_at: 'field_not_allowed',
  seq: 'field_not_allowed',
};

function findServerOnly(value: unknown, depth = 0): string | null {
  if (!value || typeof value !== 'object' || depth > 12) return null;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (Object.prototype.hasOwnProperty.call(SERVER_ONLY, key)) return key;
    const nested = findServerOnly(child, depth + 1);
    if (nested) return nested;
  }
  return null;
}

const SCAN_ERRORS = new Set<string>([
  'field_too_long', 'invalid_characters', 'contains_email', 'contains_ip', 'contains_url',
  'contains_hostname', 'contains_path', 'contains_secret', 'invalid_agent_id',
]);

const KNOWN_FIELDS = new Set(Object.keys(shape));

function utc(v: string): string {
  return new Date(v).toISOString();
}

function normalize(input: FamiliarHeartbeat): BotProfile {
  return {
    schema_version: 1,
    bot_id: input.bot_id,
    name: input.name,
    lane: input.lane,
    current_work: input.current_work ?? null,
    active_routines_count: input.active_routines_count ?? null,
    open_prs: input.open_prs ?? [],
    pending_approvals: (input.pending_approvals ?? []).map((a) => ({ ...a, created_at: utc(a.created_at) })),
    recent_trophies: (input.recent_trophies ?? []).map((t) => ({ ...t, completed_at: utc(t.completed_at) })),
    skills: input.skills ?? [],
    handoff_targets: input.handoff_targets ?? [],
    usage_hint: input.usage_hint ?? null,
    sprite_ref: input.sprite_ref ?? null,
    provenance: input.provenance ?? 'live',
    visibility: input.visibility ?? 'private',
    last_seen_at: input.last_seen_at ? utc(input.last_seen_at) : null,
  };
}

export type ValidatedHeartbeat = { profile: BotProfile; heartbeat_id: string | null };

function validate(body: unknown, stored: boolean): BotValidation<ValidatedHeartbeat> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, errorClass: 'invalid_body' };
  const record = body as Record<string, unknown>;
  const forbidden = findServerOnly(record);
  if (forbidden) return { ok: false, errorClass: SERVER_ONLY[forbidden], field: forbidden };
  if (!stored && record.provenance === 'seed') {
    return { ok: false, errorClass: 'source_not_allowed', field: 'provenance' };
  }

  const parsed = (stored ? storedHeartbeatV1 : familiarHeartbeatV1).safeParse(body);
  if (!parsed.success) {
    const issues = parsed.error.issues;
    const unknown = issues.find((i) => i.code === 'unrecognized_keys');
    const issue = unknown ?? issues[0];
    const top = issue.path[0];
    const field = typeof top === 'string' && KNOWN_FIELDS.has(top) ? top : undefined;
    let errorClass: BotErrorClass = 'invalid_body';
    if (unknown) errorClass = 'unknown_field';
    else if (SCAN_ERRORS.has(issue.message)) errorClass = issue.message as BotErrorClass;
    else if (field === 'last_seen_at') errorClass = 'invalid_timestamp';
    else if (field === 'bot_id') errorClass = 'invalid_agent_id';
    else if (issue.code === 'too_big') errorClass = 'field_too_long';
    else if (issue.code === 'invalid_type') {
      const missing = (issue as { received?: string }).received === 'undefined';
      errorClass = missing ? 'missing_field' : 'invalid_type';
    }
    return field ? { ok: false, errorClass, field } : { ok: false, errorClass };
  }

  const profile = normalize(parsed.data);
  if (profile.lane === 'personal' && profile.visibility !== 'private') {
    return { ok: false, errorClass: 'field_not_allowed', field: 'visibility' };
  }
  return { ok: true, value: { profile, heartbeat_id: parsed.data.heartbeat_id ?? null } };
}

/** Validate a client heartbeat against the server clock. Nothing is redacted: bad input is refused. */
export function validateBotHeartbeat(body: unknown, now: Date = new Date()): BotValidation<ValidatedHeartbeat> {
  const result = validate(body, false);
  if (!result.ok) return result;
  const seen = result.value.profile.last_seen_at;
  if (seen !== null && Date.parse(seen) - now.getTime() > 5 * 60_000) {
    return { ok: false, errorClass: 'invalid_timestamp', field: 'last_seen_at' };
  }
  return result;
}

/** Re-validate stored data and seed fixtures; only these paths may carry provenance `seed`. */
export function validateStoredBotProfile(body: unknown): BotValidation<ValidatedHeartbeat> {
  return validate(body, true);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonical((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export function canonicalProfile(profile: BotProfile): string {
  return JSON.stringify(canonical(profile));
}
