import { describe, expect, it } from 'vitest';
import {
  clarificationAgentMetadataSchema,
  clarificationCreateBodySchema,
  likertScaleValues,
} from './schemas';

describe('clarificationAgentMetadataSchema parking fields', () => {
  it('accepts blocking false and project tag', () => {
    const parsed = clarificationAgentMetadataSchema.safeParse({
      blocking: false,
      project: 'MiscRepos',
      reason: 'Deferred until after Sync Session',
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.blocking).toBe(false);
      expect(parsed.data.project).toBe('MiscRepos');
    }
  });

  it('rejects empty project', () => {
    const parsed = clarificationAgentMetadataSchema.safeParse({ project: '' });
    expect(parsed.success).toBe(false);
  });

  it('rejects a likert scale whose min is greater than max', () => {
    const parsed = clarificationCreateBodySchema.safeParse({
      question_spec: { kind: 'likert', prompt: 'Rate confidence', min: 10, max: 1 },
    });
    expect(parsed.success).toBe(false);
  });

  it('accepts a likert scale with min equal to max', () => {
    const parsed = clarificationCreateBodySchema.safeParse({
      question_spec: { kind: 'likert', prompt: 'Rate confidence', min: 3, max: 3 },
    });
    expect(parsed.success).toBe(true);
  });

  it('does not build a negative likert point list', () => {
    expect(likertScaleValues(10, 1)).toBeNull();
    expect(likertScaleValues(1, 5)).toEqual([1, 2, 3, 4, 5]);
  });

  it('accepts create body with parked metadata', () => {
    const parsed = clarificationCreateBodySchema.safeParse({
      question_spec: { kind: 'text', prompt: 'What is next focus after Sync?', multiline: true },
      agent_metadata: { blocking: false, project: 'OpenGrimoire' },
    });
    expect(parsed.success).toBe(true);
  });
});

describe('clarificationAgentMetadataSchema agent_id and advisory_only', () => {
  const uuid = '3f9c2a7e-61b4-4d58-9e0a-b7c1d4f82a65';
  const tokenId = ['q7vx2pl9', 'mk4wr8tz', '1nb6cy3h', 'j5df0sga'].join('');

  it('accepts a lowercase slug and a canonical lowercase UUID, plus advisory_only', () => {
    const slug = clarificationAgentMetadataSchema.safeParse({
      agent_id: 'agent-alpha',
      advisory_only: false,
      blocking: true,
      project: 'OpenGrimoire',
    });
    expect(slug.success).toBe(true);
    if (slug.success) {
      expect(slug.data.agent_id).toBe('agent-alpha');
      expect(slug.data.advisory_only).toBe(false);
      expect(slug.data.blocking).toBe(true);
    }

    const canonical = clarificationAgentMetadataSchema.safeParse({
      agent_id: uuid,
      advisory_only: true,
    });
    expect(canonical.success).toBe(true);
    if (canonical.success) {
      expect(canonical.data.agent_id).toBe(uuid);
      expect(canonical.data.advisory_only).toBe(true);
    }
  });

  it('keeps agent_id and advisory_only optional', () => {
    const parsed = clarificationAgentMetadataSchema.safeParse({ reason: 'later' });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.agent_id).toBeUndefined();
      expect(parsed.data.advisory_only).toBeUndefined();
    }
  });

  it.each([
    ['uppercase slug', 'Agent-Alpha'],
    ['uppercase UUID', uuid.toUpperCase()],
    ['braced UUID', `{${uuid}}`],
    ['urn UUID', `urn:uuid:${uuid}`],
    ['display name', 'Grok Bot'],
    ['empty', ''],
    ['hyphenated IPv4', 'ip-10-0-0-1'],
    ['high-entropy token', tokenId],
  ])('rejects agent_id %s', (_label, agentId) => {
    expect(clarificationAgentMetadataSchema.safeParse({ agent_id: agentId }).success).toBe(false);
  });

  it('rejects a non-boolean advisory_only flag', () => {
    expect(clarificationAgentMetadataSchema.safeParse({ advisory_only: 'true' }).success).toBe(false);
    expect(clarificationAgentMetadataSchema.safeParse({ advisory_only: 1 }).success).toBe(false);
  });

  it('accepts a create body tagged with the asking bot', () => {
    const parsed = clarificationCreateBodySchema.safeParse({
      question_spec: { kind: 'text', prompt: 'Ship the webhook?' },
      agent_metadata: { agent_id: 'agent-alpha', advisory_only: true, reason: 'needs a look' },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.agent_metadata?.agent_id).toBe('agent-alpha');
      expect(parsed.data.agent_metadata?.advisory_only).toBe(true);
    }
  });
});
