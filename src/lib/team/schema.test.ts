import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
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

describe('agent_id: canonical UUID is accepted at the top level only', () => {
  const uuid = '3f9c2a7e-61b4-4d58-9e0a-b7c1d4f82a65';
  const tokenTail = ['q7vx2pl9', 'mk4wr8tz', '1nb6cy3h'].join('');

  it('accepts a canonical lowercase UUID agent_id and stores it unchanged', () => {
    expect(validateTeamStatusInput({ agent_id: uuid, name: 'agent-alpha' })).toMatchObject({
      ok: true,
      value: { agent_id: uuid },
    });
  });

  it('accepts 200 random v4 UUIDs as agent_id', () => {
    for (let i = 0; i < 200; i += 1) {
      const id = randomUUID();
      expect(validateTeamStatusInput({ agent_id: id, name: 'agent-alpha' }).ok, id).toBe(true);
    }
  });

  it('a UUID in name, topic, task, blocker or the ask still hits the entropy check', () => {
    for (const field of ['name', 'topic', 'task', 'blocker'] as const) {
      expect(validateTeamStatusInput({ ...base, [field]: uuid })).toEqual({
        ok: false,
        errorClass: 'contains_secret',
        field,
      });
    }
    expect(
      validateTeamStatusInput({ ...base, waiting_on_andre: { flag: true, ask: `review ${uuid}` } }),
    ).toEqual({ ok: false, errorClass: 'contains_secret', field: 'waiting_on_andre.ask' });
  });

  it.each([
    ['uuid then a secret', `${uuid}-${tokenTail}`, 'contains_secret'],
    ['a secret then the uuid', `${tokenTail}${uuid}`, 'contains_secret'],
    ['trailing newline', `${uuid}\n`, 'invalid_agent_id'],
    ['braces', `{${uuid}}`, 'invalid_agent_id'],
    ['urn:uuid: prefix', `urn:uuid:${uuid}`, 'invalid_agent_id'],
    ['32 hex, no dashes', uuid.replaceAll('-', ''), 'contains_secret'],
    ['uppercase hex', uuid.toUpperCase(), 'invalid_agent_id'],
    ['embedded in a longer slug', `agent-${uuid}`, 'contains_secret'],
    ['wrong group lengths', '3f9c2a7e1-61b4-4d58-9e0a-b7c1d4f82a65', 'contains_secret'],
    ['extra trailing char', `${uuid}5`, 'contains_secret'],
  ] as const)('refuses a near-miss agent_id: %s', (_label, agentId, errorClass) => {
    expect(validateTeamStatusInput({ agent_id: agentId, name: 'agent-alpha' })).toEqual({
      ok: false,
      errorClass,
      field: 'agent_id',
    });
  });

  it.each([
    ['an array of one UUID', [uuid]],
    ['an array of a UUID string and more', [uuid, 'agent-alpha']],
    ['a nested object', { id: uuid }],
    ['a nested agent_id object', { agent_id: uuid }],
    ['a number', 3232235777],
    ['null', null],
  ])('refuses agent_id as %s', (_label, agentId) => {
    expect(validateTeamStatusInput({ agent_id: agentId, name: 'agent-alpha' })).toEqual({
      ok: false,
      errorClass: 'invalid_type',
      field: 'agent_id',
    });
  });

  it('refuses a UUID smuggled into a nested or array value of another field', () => {
    for (const bad of [[uuid], { x: uuid }]) {
      expect(validateTeamStatusInput({ ...base, topic: bad }).ok).toBe(false);
      expect(validateTeamStatusInput({ ...base, task: bad }).ok).toBe(false);
    }
    expect(validateTeamStatusInput({ ...base, extra: { agent_id: uuid } })).toEqual({
      ok: false,
      errorClass: 'unknown_field',
      field: undefined,
    });
  });
});
