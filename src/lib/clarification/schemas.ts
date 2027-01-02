import { z } from 'zod';
import { isTeamAgentId } from '../team/schema';

export const clarificationOptionSchema = z.object({
  id: z.string().min(1).max(256),
  label: z.string().min(1).max(2000),
});

export const clarificationAgentMetadataSchema = z
  .object({
    /** When true, item is a blocking intent gap (full queue only). When false/absent, eligible for Sync Session Success parking lot. */
    blocking: z.boolean().optional(),
    /** Project / repo label for parking-lot grouping (e.g. MiscRepos, OpenGrimoire). */
    project: z.string().min(1).max(256).optional(),
    reason: z.string().max(4000).optional(),
    harnessRunId: z.string().max(512).optional(),
    toolCallId: z.string().max(512).optional(),
    opengrimoireRef: z.string().max(512).optional(),
    /**
     * Asking bot. Same rules as team status `agent_id`: lowercase slug or canonical lowercase UUID.
     * Display names are not accepted; they change.
     */
    agent_id: z
      .string()
      .refine((value) => isTeamAgentId(value), { message: 'invalid agent_id' })
      .optional(),
    /**
     * Set when the asking bot labeled this question advisory. A resolution is advisory either way:
     * it never authorizes an irreversible action.
     */
    advisory_only: z.boolean().optional(),
  })
  .passthrough();

/**
 * Inclusive integer points for a likert scale.
 * Returns null when the bounds cannot be rendered (inverted or non-integers).
 * Callers must not pass a null result to `Array.from({ length })` — a negative
 * length throws RangeError and unmounts the clarification queue.
 */
export function likertScaleValues(min: number, max: number): number[] | null {
  if (!Number.isInteger(min) || !Number.isInteger(max) || min > max) return null;
  const count = max - min + 1;
  // Bounds are 0..10 and 1..11, so a valid pair is at most 12 points.
  if (count > 12) return null;
  return Array.from({ length: count }, (_, i) => min + i);
}

export const clarificationQuestionSpecSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('single_choice'),
    prompt: z.string().min(1).max(8000),
    options: z.array(clarificationOptionSchema).min(1).max(50),
    allowFreeText: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('multi_choice'),
    prompt: z.string().min(1).max(8000),
    options: z.array(clarificationOptionSchema).min(1).max(50),
  }),
  z.object({
    kind: z.literal('text'),
    prompt: z.string().min(1).max(8000),
    multiline: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('likert'),
    prompt: z.string().min(1).max(8000),
    min: z.number().int().min(0).max(10).default(1),
    max: z.number().int().min(1).max(11).default(5),
    minLabel: z.string().max(500).optional(),
    maxLabel: z.string().max(500).optional(),
  }),
]).superRefine((spec, ctx) => {
  if (spec.kind !== 'likert') return;
  if (likertScaleValues(spec.min, spec.max)) return;
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    message: 'Likert min must be less than or equal to max',
    path: ['max'],
  });
});

export const clarificationResolutionSchema = z.object({
  selectedOptionIds: z.array(z.string()).optional(),
  freeText: z.string().max(16000).optional(),
  likertValue: z.number().optional(),
});

export const clarificationCreateBodySchema = z.object({
  question_spec: clarificationQuestionSpecSchema,
  agent_metadata: clarificationAgentMetadataSchema.optional(),
  linked_node_id: z.string().min(1).max(256).nullable().optional(),
});

export const clarificationResolveBodySchema = z
  .object({
    resolution: clarificationResolutionSchema.optional(),
    status: z.enum(['answered', 'superseded']).optional(),
  })
  .refine(
    (d) => (d.status ?? 'answered') !== 'answered' || d.resolution !== undefined,
    { message: 'resolution is required when status is answered (or omit status)' }
  );

export type ClarificationQuestionSpec = z.infer<typeof clarificationQuestionSpecSchema>;
export type ClarificationResolution = z.infer<typeof clarificationResolutionSchema>;
export type ClarificationAgentMetadata = z.infer<typeof clarificationAgentMetadataSchema>;
