import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { TEAM_HANDOFF_KINDS, validateTeamHandoffInput } from './handoff-schema';

const base = {
  from_agent_id: 'agent-alpha',
  to_agent_id: 'agent-beta',
  kind: 'brief',
  at: '2026-12-03T00:15:00-06:00',
};

describe('validateTeamHandoffInput', () => {
  it('accepts a minimal handoff, fills label with null and normalises at to UTC', () => {
    expect(validateTeamHandoffInput(base)).toEqual({
      ok: true,
      value: {
        from_agent_id: 'agent-alpha',
        to_agent_id: 'agent-beta',
        kind: 'brief',
        at: '2026-12-03T06:15:00.000Z',
        label: null,
      },
    });
  });

  it.each(TEAM_HANDOFF_KINDS)('accepts kind %s and an optional label', (kind) => {
    const r = validateTeamHandoffInput({ ...base, schema_version: 1, kind, label: '  topic-one brief  ' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toMatchObject({ kind, label: 'topic-one brief' });
  });

  it('accepts canonical UUID agent ids on both ends', () => {
    const r = validateTeamHandoffInput({ ...base, from_agent_id: randomUUID(), to_agent_id: randomUUID() });
    expect(r.ok).toBe(true);
  });

  it('rejects source in the body (server sets it)', () => {
    expect(validateTeamHandoffInput({ ...base, source: 'routine' })).toEqual({
      ok: false,
      errorClass: 'source_not_allowed',
      field: 'source',
    });
  });

  it('rejects resolved_by_andre_at', () => {
    expect(validateTeamHandoffInput({ ...base, resolved_by_andre_at: '2026-12-03T00:00:00Z' })).toEqual({
      ok: false,
      errorClass: 'field_not_allowed',
      field: 'resolved_by_andre_at',
    });
  });

  it.each(['message', 'text', 'body', 'note', 'extra'])('rejects unknown field %s (no message text)', (field) => {
    expect(validateTeamHandoffInput({ ...base, [field]: 'hello' })).toEqual({ ok: false, errorClass: 'unknown_field' });
  });

  it.each([
    [null, 'invalid_body', undefined],
    [[base], 'invalid_body', undefined],
    [{ ...base, schema_version: 2 }, 'invalid_body', 'schema_version'],
    [{ ...base, from_agent_id: undefined }, 'missing_field', 'from_agent_id'],
    [{ ...base, to_agent_id: undefined }, 'missing_field', 'to_agent_id'],
    [{ ...base, from_agent_id: 5 }, 'invalid_type', 'from_agent_id'],
    [{ ...base, to_agent_id: 'Agent Beta' }, 'invalid_agent_id', 'to_agent_id'],
    [{ ...base, from_agent_id: 'ip-10-0-0-1' }, 'contains_ip', 'from_agent_id'],
    [{ ...base, to_agent_id: 'agent-alpha' }, 'same_agent', 'to_agent_id'],
    [{ ...base, kind: undefined }, 'missing_field', 'kind'],
    [{ ...base, kind: 'pr' }, 'invalid_kind', 'kind'],
    [{ ...base, kind: 1 }, 'invalid_kind', 'kind'],
    [{ ...base, at: undefined }, 'missing_field', 'at'],
    [{ ...base, at: '2026-12-03T00:15:00' }, 'invalid_timestamp', 'at'],
    [{ ...base, at: 'yesterday' }, 'invalid_timestamp', 'at'],
    [{ ...base, at: '2026-13-45T00:15:00Z' }, 'invalid_timestamp', 'at'],
    [{ ...base, label: 7 }, 'invalid_type', 'label'],
    [{ ...base, label: 'x'.repeat(81) }, 'field_too_long', 'label'],
    [{ ...base, label: 'two\nlines' }, 'invalid_characters', 'label'],
    [{ ...base, label: 'mail someone@example.test' }, 'contains_email', 'label'],
    [{ ...base, label: 'see https://example.test/x' }, 'contains_url', 'label'],
    [{ ...base, label: 'host 192.0.2.10' }, 'contains_ip', 'label'],
    [{ ...base, label: 'build.example.com' }, 'contains_hostname', 'label'],
    [{ ...base, label: 'C:\\Users\\someone\\x' }, 'contains_path', 'label'],
  ] as const)('rejects %j with %s', (body, errorClass, field) => {
    const r = validateTeamHandoffInput(body);
    expect(r).toEqual({ ok: false, errorClass, ...(field ? { field } : {}) });
  });

  it('scans label for token-shaped secrets', () => {
    const token = ['gh', 'p_', 'a'.repeat(36)].join('');
    expect(validateTeamHandoffInput({ ...base, label: token })).toEqual({
      ok: false,
      errorClass: 'contains_secret',
      field: 'label',
    });
  });

  it('accepts an 80-character label', () => {
    expect(validateTeamHandoffInput({ ...base, label: 'x'.repeat(80) }).ok).toBe(true);
  });
});
