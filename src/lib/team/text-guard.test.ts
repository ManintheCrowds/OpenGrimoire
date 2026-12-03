import { describe, expect, it } from 'vitest';
import { scanTeamText, TEAM_TEXT_MAX_CHARS } from './text-guard';

// Placeholder values only. Credential-shaped strings are assembled at runtime from short
// fragments so no secret-looking literal sits in the repo.
const join = (...parts: string[]) => parts.join('');

describe('scanTeamText', () => {
  it.each([
    'reviewing topic-one',
    'agent-alpha waiting on topic-two',
    'PR 12 review, round 2',
    'blocked: needs a decision on scoped keys',
    'next.js build passes; route.ts updated',
    'ratio 3:2 at 10:30',
    'std::fmt style label',
    'working/blocked split',
    'v1.2.3 release notes',
  ])('accepts plain status text %j', (value) => {
    expect(scanTeamText(value)).toBeNull();
  });

  it(`caps text at ${TEAM_TEXT_MAX_CHARS} characters`, () => {
    expect(scanTeamText('a'.repeat(TEAM_TEXT_MAX_CHARS))).toBeNull();
    expect(scanTeamText('a'.repeat(TEAM_TEXT_MAX_CHARS + 1))).toBe('field_too_long');
  });

  it('counts characters, not UTF-16 units', () => {
    expect(scanTeamText('\u{1F9EA}'.repeat(TEAM_TEXT_MAX_CHARS))).toBeNull();
  });

  it('rejects control characters', () => {
    expect(scanTeamText('line one\nline two')).toBe('invalid_characters');
  });

  it.each(['ping someone@example.test', 'a.b+c@corp-mail.lan'])('rejects email %j', (value) => {
    expect(scanTeamText(value)).toBe('contains_email');
  });

  it.each(['host 192.0.2.10 down', 'via 10.0.0.1', '::1 refused', 'fe80::1 link', join('2001:db8:', '0:0:0:0:0:1')])(
    'rejects IP address %j',
    (value) => {
      expect(scanTeamText(value)).toBe('contains_ip');
    },
  );

  it.each(['see https://example.test/x', 'ftp://files', 'mirror //cdn.example', 'www.example'])(
    'rejects URL with a host %j',
    (value) => {
      expect(scanTeamText(value)).toBe('contains_url');
    },
  );

  it.each(['deploy to build.example.com', 'nas.home', 'localhost down', 'db.internal slow'])(
    'rejects bare hostname %j',
    (value) => {
      expect(scanTeamText(value)).toBe('contains_hostname');
    },
  );

  it.each([
    'log in /home/someone/x',
    'edit /srv/app',
    'file at /tmp',
    'C:\\Users\\someone\\x',
    'D:/data/x',
    '\\\\server\\share',
    'see ~/notes',
  ])('rejects absolute filesystem path %j', (value) => {
    expect(scanTeamText(value)).toBe('contains_path');
  });

  it.each([
    ['GitHub token prefix', join('gh', 'p_', 'a'.repeat(36))],
    ['Slack token prefix', join('xo', 'xb-', '1'.repeat(10), '-abc')],
    ['AWS key prefix', join('AK', 'IA', 'X'.repeat(16))],
    ['OpenAI-style prefix', join('s', 'k-', 'b'.repeat(24))],
    ['JWT', join('ey', 'J', 'h'.repeat(10), '.', 'ey', 'J', 'p'.repeat(10))],
    ['PEM header', join('-----BEGIN ', 'PRIVATE KEY-----')],
    ['bearer token', join('Bear', 'er ', 'c'.repeat(20))],
    ['high-entropy token', join('Q7vX2pL9', 'mK4wR8tZ', '1nB6cY3h', 'J5dF0sGa')],
  ])('rejects secret-looking string (%s)', (_label, value) => {
    expect(scanTeamText(value)).toBe('contains_secret');
  });
});
