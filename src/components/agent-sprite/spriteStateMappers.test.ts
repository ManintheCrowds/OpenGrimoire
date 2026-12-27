import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  mapAgentStateToSpriteState,
  mapClarificationStatusToSpriteState,
  mapExperimentStatusToSpriteState,
  mapJobStatusToSpriteState,
  mapParkingLotToSpriteState,
  mapRoutineOutcomeToSpriteState,
  mapSyncSessionSubmitToSpriteState,
} from './spriteStateMappers';

describe('mapAgentStateToSpriteState', () => {
  it.each([
    ['idle', 'standby'],
    ['thinking', 'invocation'],
    ['working', 'conduit'],
    ['tool_use', 'conduit'],
    ['waiting', 'threshold'],
    ['awaiting_approval', 'threshold'],
    ['blocked', 'fracture'],
    ['error', 'fracture'],
  ] as const)('maps %s to %s', (input, output) => {
    expect(mapAgentStateToSpriteState(input)).toBe(output);
  });

  it('prioritizes errors over loading and the underlying state', () => {
    expect(mapAgentStateToSpriteState('working', { loading: true })).toBe('invocation');
    expect(mapAgentStateToSpriteState('working', { loading: true, error: true })).toBe('fracture');
  });
});

describe('mapClarificationStatusToSpriteState', () => {
  it.each([
    [{}, 'standby'],
    [{ status: 'pending' }, 'threshold'],
    [{ status: 'answered' }, 'standby'],
    [{ status: 'superseded' }, 'standby'],
    [{ pendingCount: 3 }, 'threshold'],
    [{ pendingCount: 0 }, 'standby'],
    [{ status: 'answered', pendingCount: 2 }, 'threshold'],
    [{ loading: true, pendingCount: 2 }, 'invocation'],
    [{ busy: true, loading: true, pendingCount: 2 }, 'conduit'],
    [{ error: true, busy: true, loading: true, status: 'pending' }, 'fracture'],
  ] as const)('maps %j to %s', (input, output) => {
    expect(mapClarificationStatusToSpriteState(input)).toBe(output);
  });

  it.each([-1, 0, NaN, Infinity, -Infinity])('ignores invalid or empty pending count %s', (pendingCount) => {
    expect(mapClarificationStatusToSpriteState({ pendingCount })).toBe('standby');
  });

  it('handles a missing runtime input', () => {
    expect(mapClarificationStatusToSpriteState(undefined as never)).toBe('standby');
    expect(mapClarificationStatusToSpriteState(null as never)).toBe('standby');
  });
});

describe('mapParkingLotToSpriteState', () => {
  it.each([
    [{ auth: 'loading' }, 'invocation'],
    [{ auth: 'anonymous', pendingCount: 4, error: true }, null],
    [{ auth: 'unknown', pendingCount: 4 }, null],
    [{}, null],
    [{ auth: 'operator' }, 'standby'],
    [{ auth: 'operator', loading: true }, 'invocation'],
    [{ auth: 'operator', pendingCount: 1 }, 'threshold'],
    [{ auth: 'operator', busy: true, pendingCount: 1 }, 'conduit'],
    [{ auth: 'operator', error: true, busy: true }, 'fracture'],
  ] as const)('maps %j to %s', (input, output) => {
    expect(mapParkingLotToSpriteState(input)).toBe(output);
  });

  it('renders no sprite for missing input', () => {
    expect(mapParkingLotToSpriteState(null as never)).toBeNull();
  });
});

describe('mapJobStatusToSpriteState', () => {
  it.each([
    ['running', 'conduit'],
    ['merge_eligible', 'threshold'],
    ['merged', 'standby'],
    ['blocked', 'fracture'],
    ['unknown', 'standby'],
    ['link_only', 'standby'],
  ] as const)('maps %s to %s', (input, output) => {
    expect(mapJobStatusToSpriteState(input)).toBe(output);
  });

  it('distinguishes kill-switch holds and prioritizes errors and loading', () => {
    expect(mapJobStatusToSpriteState('blocked', { killSwitchBlocked: true })).toBe('threshold');
    expect(mapJobStatusToSpriteState('running', { loading: true })).toBe('invocation');
    expect(mapJobStatusToSpriteState('running', { error: true, loading: true })).toBe('fracture');
  });
});

describe('mapExperimentStatusToSpriteState', () => {
  it.each([
    ['running', {}, 'conduit'],
    ['merge_eligible', {}, 'threshold'],
    ['merged', {}, 'standby'],
    ['unknown', {}, 'standby'],
    ['blocked', {}, 'threshold'],
    ['running', { killSwitchBlocked: true }, 'threshold'],
    ['blocked', { killSwitchBlocked: true }, 'threshold'],
    ['blocked', { policyViolation: true }, 'fracture'],
    ['running', { killSwitchBlocked: true, policyViolation: true }, 'fracture'],
    ['running', { loading: true }, 'invocation'],
    ['blocked', { loading: true, error: true }, 'fracture'],
    ['merged', { error: true }, 'fracture'],
  ] as const)('maps %s with %j to %s', (input, opts, output) => {
    expect(mapExperimentStatusToSpriteState(input, opts)).toBe(output);
  });
});

describe('mapSyncSessionSubmitToSpriteState', () => {
  it.each([
    [{}, 'standby'],
    [{ isSubmitting: false, error: null }, 'standby'],
    [{ error: '' }, 'standby'],
    [{ error: false }, 'standby'],
    [{ isSubmitting: true }, 'conduit'],
    [{ error: 'Submission failed' }, 'fracture'],
    [{ error: true }, 'fracture'],
    [{ bootstrapFailed: true }, 'fracture'],
    [{ isSubmitting: true, error: 'Submission failed' }, 'fracture'],
  ] as const)('maps %j to %s', (input, output) => {
    expect(mapSyncSessionSubmitToSpriteState(input)).toBe(output);
  });

  it('handles missing runtime input', () => {
    expect(mapSyncSessionSubmitToSpriteState(null as never)).toBe('standby');
  });
});

describe('mapRoutineOutcomeToSpriteState', () => {
  it.each([
    ['done', 'standby'],
    ['nothing_to_do', 'standby'],
    ['failed', 'fracture'],
  ] as const)('maps %s to %s', (input, output) => {
    expect(mapRoutineOutcomeToSpriteState(input)).toBe(output);
  });
});

describe('unknown values and purity', () => {
  const unknownValues = [undefined, null, '', 'unexpected', 'RUNNING', '__proto__', 'constructor', 'toString', 42, {}, []];

  it.each(unknownValues.map((value) => [value]))('falls back safely for %j', (value) => {
    const input = value as never;
    expect(mapAgentStateToSpriteState(input)).toBe('standby');
    expect(mapJobStatusToSpriteState(input)).toBe('standby');
    expect(mapExperimentStatusToSpriteState(input)).toBe('standby');
    expect(mapRoutineOutcomeToSpriteState(input)).toBe('standby');
    expect(mapClarificationStatusToSpriteState({ status: input })).toBe('standby');
    expect(mapParkingLotToSpriteState({ auth: input })).toBeNull();
  });

  it('does not mutate frozen inputs and returns deterministic results', () => {
    const input = Object.freeze({
      loading: false,
      busy: false,
      error: false,
      status: 'pending' as const,
      pendingCount: 2,
      auth: 'operator',
      isSubmitting: true,
      killSwitchBlocked: true,
    });
    const before = JSON.stringify(input);
    const run = () => [
      mapAgentStateToSpriteState('working', input),
      mapClarificationStatusToSpriteState(input),
      mapParkingLotToSpriteState(input),
      mapJobStatusToSpriteState('blocked', input),
      mapExperimentStatusToSpriteState('blocked', input),
      mapSyncSessionSubmitToSpriteState(input),
      mapRoutineOutcomeToSpriteState('done'),
    ];
    expect(run()).toEqual(['conduit', 'threshold', 'threshold', 'threshold', 'threshold', 'conduit', 'standby']);
    expect(run()).toEqual(run());
    expect(JSON.stringify(input)).toBe(before);
  });

  it('has only type imports and no runtime side effects', () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), 'src', 'components', 'agent-sprite', 'spriteStateMappers.ts'),
      'utf8',
    );
    const imports = source.match(/^import[\s\S]*?;$/gm) ?? [];
    expect(imports.length).toBeGreaterThan(0);
    for (const statement of imports) expect(statement).toMatch(/^import type /);
    expect(source).not.toMatch(/\b(window|document|fetch|localStorage|setTimeout|setInterval|Date|Math\.random)\b/);
  });
});
