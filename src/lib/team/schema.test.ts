import { describe, expect, it } from 'vitest';
import { validateTeamStatusInput } from './schema';

const base = { agent_id: 'agent-alpha', name: 'agent-alpha' };

describe('validateTeamStatusInput', () => {
  it('accepts a minimal record and fills omitted fields with null', () => {
    const r = validateTeamStatusInput(base);
    expect(r).toEqual({
      ok: true,
      value: {
        agent_id: 'agent-alpha',
        name: 'agent-alpha',
        topic: null,
        task: null,
        state: null,
        blocker: null,
        waiting_on_andre: null,
        last_activity_at: null,
      },
    });
  });

  it('accepts a full record and normalises the timestamp to UTC', () => {
    const r = validateTeamStatusInput({
      ...base,
      schema_version: 1,
      topic: 'topic-one',
      task: 'drafting topic-one',
      state: 'waiting',
      blocker: 'needs a decision',
      waiting_on_andre: { flag: true, ask: 'approve topic-one' },
      last_activity_at: '2026-12-03T00:15:00-06:00',
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.last_activity_at).toBe('2026-12-03T06:15:00.000Z');
  });

  it('rejects source in the body (server sets it)', () => {
    expect(validateTeamStatusInput({ ...base, source: 'routine' })).toEqual({
      ok: false,
      errorClass: 'source_not_allowed',
      field: 'source',
    });
  });

  it('rejects resolved_by_andre_at at top level and nested', () => {
    for (const body of [
      { ...base, resolved_by_andre_at: '2026-12-03T00:00:00Z' },
      { ...base, waiting_on_andre: { flag: true, ask: null, resolved_by_andre_at: null } },
    ]) {
      expect(validateTeamStatusInput(body)).toEqual({
        ok: false,
        errorClass: 'field_not_allowed',
        field: 'resolved_by_andre_at',
      });
    }
  });

  it('rejects unknown fields without naming them', () => {
    expect(validateTeamStatusInput({ ...base, extra: 1 })).toEqual({ ok: false, errorClass: 'unknown_field' });
  });

  it.each([
    [{ name: 'x' }, 'missing_field', 'agent_id'],
    [{ agent_id: 'Agent Alpha', name: 'x' }, 'invalid_agent_id', 'agent_id'],
    [{ agent_id: 'agent-alpha' }, 'missing_field', 'name'],
    [{ ...base, state: 'asleep' }, 'invalid_state', 'state'],
    [{ ...base, task: 5 }, 'invalid_type', 'task'],
    [{ ...base, last_activity_at: '2026-12-03T00:15:00' }, 'invalid_timestamp', 'last_activity_at'],
    [{ ...base, waiting_on_andre: { ask: 'x' } }, 'missing_field', 'waiting_on_andre.flag'],
    [{ ...base, schema_version: 2 }, 'invalid_body', 'schema_version'],
  ])('rejects %j with %s', (body, errorClass, field) => {
    expect(validateTeamStatusInput(body)).toEqual({ ok: false, errorClass, field });
  });

  it.each(['topic', 'task', 'blocker', 'name'] as const)('caps %s at 80 characters', (field) => {
    expect(validateTeamStatusInput({ ...base, [field]: 'x'.repeat(80) }).ok).toBe(true);
    expect(validateTeamStatusInput({ ...base, [field]: 'x'.repeat(81) })).toEqual({
      ok: false,
      errorClass: 'field_too_long',
      field,
    });
  });

  it('caps and scans waiting_on_andre.ask', () => {
    expect(validateTeamStatusInput({ ...base, waiting_on_andre: { flag: true, ask: 'x'.repeat(81) } })).toEqual({
      ok: false,
      errorClass: 'field_too_long',
      field: 'waiting_on_andre.ask',
    });
    expect(
      validateTeamStatusInput({ ...base, waiting_on_andre: { flag: true, ask: 'mail someone@example.test' } }),
    ).toEqual({ ok: false, errorClass: 'contains_email', field: 'waiting_on_andre.ask' });
  });

  it.each([
    ['topic', 'host 192.0.2.10', 'contains_ip'],
    ['task', 'open https://example.test', 'contains_url'],
    ['blocker', 'C:\\Users\\someone', 'contains_path'],
    ['name', 'agent at build.example.com', 'contains_hostname'],
  ] as const)('scans %s (%s -> %s)', (field, value, errorClass) => {
    expect(validateTeamStatusInput({ ...base, [field]: value })).toEqual({ ok: false, errorClass, field });
  });
});

describe('agent_id is scanned like free text', () => {
  // Placeholder values only; the token-shaped id is assembled at runtime.
  const tokenId = ['q7vx2pl9', 'mk4wr8tz', '1nb6cy3h', 'j5df0sga'].join('');

  it.each([
    ['hyphenated IPv4', 'ip-10-0-0-1', 'contains_ip'],
    ['hyphenated IPv4 alone', '192-168-1-5', 'contains_ip'],
    ['decimal IPv4', '3232235777', 'contains_ip'],
    ['decimal IPv4 in a name', 'host-3232235777', 'contains_ip'],
    ['high-entropy token', tokenId, 'contains_secret'],
    ['localhost', 'localhost', 'contains_hostname'],
  ])('rejects %s', (_label, agentId, errorClass) => {
    expect(validateTeamStatusInput({ agent_id: agentId, name: 'agent-alpha' })).toEqual({
      ok: false,
      errorClass,
      field: 'agent_id',
    });
  });

  it.each(['agent-alpha', 'agent-beta-2', 'oracle', 'necromancer-01', 'bot-20261203'])('accepts %j', (agentId) => {
    expect(validateTeamStatusInput({ agent_id: agentId, name: 'agent-alpha' }).ok).toBe(true);
  });
});
