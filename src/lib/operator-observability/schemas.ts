import { z } from 'zod';

export const operatorProbeRunnerTypeSchema = z.enum(['laptop_script', 'ci', 'og_server']);

/** Network/path probe (v1). Target host is checked against the allowlist in the ingest route. */
export const cursorPathAnalysisIngestBodySchema = z.object({
  probe_type: z.literal('cursor_path_analysis'),
  target_host: z.string().min(1).max(253),
  runner_id: z.string().min(1).max(200),
  runner_type: operatorProbeRunnerTypeSchema,
  summary: z.record(z.string(), z.unknown()),
  raw_blob: z.string().max(512_000).optional(),
});

/**
 * Routine run records are not network probes: rows store this sentinel in `target_host`
 * (the column is NOT NULL) so the list/detail API shape stays unchanged.
 */
export const ROUTINE_RUN_TARGET_HOST = 'routine';

export const ROUTINE_RUN_OUTCOMES = ['done', 'nothing_to_do', 'failed'] as const;
export const ROUTINE_RUN_REASON_MAX = 500;

/** Stable identifiers (bots are keyed by agent id because display names change). */
const stableIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 'must be a stable id ([A-Za-z0-9._:-], no spaces)');

/**
 * Scheduled bot routine outcome. Strict: unknown keys are rejected so free-form message
 * text, transcripts, or credentials cannot ride along in the stored summary.
 */
export const routineRunSummarySchema = z
  .object({
    agent_id: stableIdSchema,
    routine_id: stableIdSchema,
    routine_name: z.string().trim().min(1).max(200).optional(),
    fired_at: z.string().datetime({ offset: true }),
    finished_at: z.string().datetime({ offset: true }).optional(),
    outcome: z.enum(ROUTINE_RUN_OUTCOMES),
    reason: z.string().trim().min(1).max(ROUTINE_RUN_REASON_MAX).optional(),
  })
  .strict()
  .refine(
    (v) => v.finished_at === undefined || Date.parse(v.finished_at) >= Date.parse(v.fired_at),
    { message: 'finished_at must not be before fired_at', path: ['finished_at'] }
  );

export type RoutineRunSummary = z.infer<typeof routineRunSummarySchema>;

/** Routine run ingest body. Strict: no target_host, no raw_blob, no extra top-level keys. */
export const routineRunIngestBodySchema = z
  .object({
    probe_type: z.literal('routine_run'),
    runner_id: z.string().min(1).max(200),
    runner_type: operatorProbeRunnerTypeSchema,
    summary: routineRunSummarySchema,
  })
  .strict();

/**
 * Watchtower scan records are not network probes: rows store this sentinel in `target_host`
 * (the column is NOT NULL) so the list/detail API shape stays unchanged.
 */
export const WATCHTOWER_SCAN_TARGET_HOST = 'scan';

export const WATCHTOWER_SCAN_FAIL_ON = ['high', 'medium', 'low', 'none'] as const;
export const WATCHTOWER_SCAN_SEVERITIES = ['high', 'medium', 'low'] as const;
export const WATCHTOWER_SCAN_EXIT_CODES = [0, 1, 2] as const;
export const WATCHTOWER_SCAN_FINDINGS_MAX = 50;
export const WATCHTOWER_SCAN_ANALYZER_COUNTS_MAX = 16;

const analyzerIdSchema = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[a-z][a-z0-9_]*$/, 'must be an analyzer id ([a-z0-9_])');

const ruleIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 'must be a rule id ([A-Za-z0-9._:-], no spaces)');

/**
 * Source is a stable label (repo id, relative path label). Absolute paths are rejected so
 * host filesystem layout cannot ride along in the stored summary.
 */
export const watchtowerScanSourceLabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/,
    'must be a source label ([A-Za-z0-9._:/-], no spaces or absolute paths)'
  )
  .refine((s) => !s.includes('..') && !s.includes('//') && !s.includes('\\'), {
    message: 'must not contain .., //, or backslashes',
  });

const scannerVersionSchema = z.union([
  z.number().int().min(0).max(9999),
  z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'must be a scanner version token'),
]);

const nonNegIntSchema = z.number().int().nonnegative().max(1_000_000);

export const watchtowerScanFindingMetaSchema = z
  .object({
    rule_id: ruleIdSchema,
    severity: z.enum(WATCHTOWER_SCAN_SEVERITIES),
    analyzer: analyzerIdSchema,
    line: z.number().int().positive().max(10_000_000).optional(),
  })
  .strict();

export type WatchtowerScanFindingMeta = z.infer<typeof watchtowerScanFindingMetaSchema>;

/**
 * Watchtower scan summary. Strict and metadata-only: snippets, raw text, and unknown keys
 * are rejected so redacted (or unredacted) file content cannot ride along.
 */
export const watchtowerScanSummarySchema = z
  .object({
    scanner_version: scannerVersionSchema,
    scanned_at: z.string().datetime({ offset: true }),
    source: watchtowerScanSourceLabelSchema,
    exit_code: z.union([z.literal(0), z.literal(1), z.literal(2)]),
    fail_on: z.enum(WATCHTOWER_SCAN_FAIL_ON),
    counts_by_severity: z
      .object({
        total: nonNegIntSchema,
        high: nonNegIntSchema,
        medium: nonNegIntSchema,
        low: nonNegIntSchema,
      })
      .strict(),
    counts_by_analyzer: z
      .record(analyzerIdSchema, nonNegIntSchema)
      .refine((v) => Object.keys(v).length <= WATCHTOWER_SCAN_ANALYZER_COUNTS_MAX, {
        message: `counts_by_analyzer must have at most ${WATCHTOWER_SCAN_ANALYZER_COUNTS_MAX} keys`,
      }),
    findings: z.array(watchtowerScanFindingMetaSchema).max(WATCHTOWER_SCAN_FINDINGS_MAX),
  })
  .strict();

export type WatchtowerScanSummary = z.infer<typeof watchtowerScanSummarySchema>;

/** Watchtower scan ingest body. Strict: no target_host, no raw_blob, no extra top-level keys. */
export const watchtowerScanIngestBodySchema = z
  .object({
    probe_type: z.literal('watchtower_scan'),
    runner_id: z.string().min(1).max(200),
    runner_type: operatorProbeRunnerTypeSchema,
    summary: watchtowerScanSummarySchema,
  })
  .strict();

export const operatorProbeIngestBodySchema = z.discriminatedUnion('probe_type', [
  cursorPathAnalysisIngestBodySchema,
  routineRunIngestBodySchema,
  watchtowerScanIngestBodySchema,
]);

export type OperatorProbeIngestBody = z.infer<typeof operatorProbeIngestBodySchema>;
