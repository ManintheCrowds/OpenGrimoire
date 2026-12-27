import type { AutoresearchExperimentSummary } from '@/lib/autoresearch/events';
import type { TeamAgentState } from '@/lib/team/schema';
import type { ClarificationStatus } from '@/lib/storage/repositories/clarification';

import type { AgentSpriteState } from './AgentSprite';

/** Preserve autocomplete for known values while accepting unrecognized runtime values. */
type OpenStatus<T extends string> = T | (string & {}) | null | undefined;

export type AgentStatus =
  | TeamAgentState
  | 'thinking'
  | 'tool_use'
  | 'awaiting_approval'
  | 'error';

export function mapAgentStateToSpriteState(
  state: OpenStatus<AgentStatus>,
  opts?: { loading?: boolean; error?: boolean },
): AgentSpriteState {
  if (opts?.error) return 'fracture';
  if (opts?.loading) return 'invocation';
  switch (state) {
    case 'thinking':
      return 'invocation';
    case 'working':
    case 'tool_use':
      return 'conduit';
    case 'waiting':
    case 'awaiting_approval':
      return 'threshold';
    case 'blocked':
    case 'error':
      return 'fracture';
    default:
      return 'standby';
  }
}

export function mapClarificationStatusToSpriteState(input: {
  loading?: boolean;
  busy?: boolean;
  error?: boolean;
  status?: OpenStatus<ClarificationStatus>;
  pendingCount?: number;
}): AgentSpriteState {
  if (!input) return 'standby';
  if (input.error) return 'fracture';
  if (input.busy) return 'conduit';
  if (input.loading) return 'invocation';
  if (input.status === 'pending' || hasPending(input.pendingCount)) return 'threshold';
  return 'standby';
}

function hasPending(count: number | undefined): boolean {
  return typeof count === 'number' && Number.isFinite(count) && count > 0;
}

/** Returns null unless the viewer is an operator, keeping the parking lot quiet for others. */
export function mapParkingLotToSpriteState(input: {
  auth?: OpenStatus<'loading' | 'anonymous' | 'operator'>;
  loading?: boolean;
  busy?: boolean;
  error?: boolean;
  pendingCount?: number;
}): AgentSpriteState | null {
  if (!input) return null;
  if (input.auth === 'loading') return 'invocation';
  if (input.auth !== 'operator') return null;
  return mapClarificationStatusToSpriteState({
    loading: input.loading,
    busy: input.busy,
    error: input.error,
    pendingCount: input.pendingCount,
  });
}

export type JobStatus = AutoresearchExperimentSummary['status'];

export function mapJobStatusToSpriteState(
  status: OpenStatus<JobStatus>,
  opts?: { loading?: boolean; error?: boolean; killSwitchBlocked?: boolean },
): AgentSpriteState {
  if (opts?.error) return 'fracture';
  if (opts?.loading) return 'invocation';
  switch (status) {
    case 'running':
      return 'conduit';
    case 'merge_eligible':
      return 'threshold';
    case 'blocked':
      return opts?.killSwitchBlocked ? 'threshold' : 'fracture';
    case 'merged':
      return 'standby';
    default:
      return 'standby';
  }
}

export function mapExperimentStatusToSpriteState(
  status: OpenStatus<JobStatus>,
  opts?: {
    loading?: boolean;
    error?: boolean;
    killSwitchBlocked?: boolean;
    policyViolation?: boolean;
  },
): AgentSpriteState {
  if (opts?.error) return 'fracture';
  if (opts?.loading) return 'invocation';
  if (status === 'blocked' || opts?.killSwitchBlocked) {
    return opts?.policyViolation ? 'fracture' : 'threshold';
  }
  return mapJobStatusToSpriteState(status);
}

export function mapSyncSessionSubmitToSpriteState(input: {
  isSubmitting?: boolean;
  error?: string | boolean | null;
  bootstrapFailed?: boolean;
}): AgentSpriteState {
  if (!input) return 'standby';
  if (input.error || input.bootstrapFailed) return 'fracture';
  if (input.isSubmitting) return 'conduit';
  return 'standby';
}

export function mapRoutineOutcomeToSpriteState(
  outcome: OpenStatus<'done' | 'nothing_to_do' | 'failed'>,
): AgentSpriteState {
  return outcome === 'failed' ? 'fracture' : 'standby';
}
