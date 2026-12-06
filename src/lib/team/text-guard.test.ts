import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { scanTeamAgentId, scanTeamText, TEAM_TEXT_MAX_CHARS } from './text-guard';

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

  describe('round 2: normalization and evasions', () => {
    it.each([
      ['zero-width space', 'topic\u200Bone'],
      ['zero-width joiner', 'agent\u200Dalpha'],
      ['right-to-left override', 'topic\u202Eeno'],
      ['soft hyphen', 'topic\u00ADone'],
      ['byte order mark', '\uFEFFtopic-one'],
      ['tag character', 'topic\u{E0041}one'],
    ])('rejects invisible format characters (%s)', (_label, value) => {
      expect(scanTeamText(value)).toBe('invalid_characters');
    });

    it.each([
      ['fullwidth at and dot', 'name\uFF20corp\uFF0Elan'],
      ['small form at', 'name\uFE6Bcorp.lan'],
      ['ideographic full stop', 'name@corp\u3002lan'],
      ['spelled out', 'name [at] corp [dot] lan'],
      ['defanged', 'name[@]corp[.]lan'],
    ])('rejects disguised email (%s)', (_label, value) => {
      expect(scanTeamText(value)).toBe('contains_email');
    });

    it.each([
      ['fullwidth dot', 'deploy to build\uFF0Eexample\uFF0Ecom'],
      ['Cyrillic a and o', 'deploy to \u0430cme-cl\u043Eud.shop'],
      ['Greek omicron', 'ping h\u03BFst.example'],
      ['ideographic full stop', 'nas\u3002home'],
      ['defanged', 'build[.]acme-client[.]shop'],
    ])('rejects disguised hostname (%s)', (_label, value) => {
      expect(scanTeamText(value)).toBe('contains_hostname');
    });

    it.each([
      ['decimal IPv4', 'host 3232235777 down'],
      ['hex IPv4', 'host 0xC0A80101 down'],
      ['dotted hex IPv4', 'host 0xC0.0xA8.0x01.0x01 down'],
      ['mixed dotted hex', 'host 0x7f.0.0.1'],
      ['defanged dots', 'host 192[.]0[.]2[.]10'],
      ['defanged parens', 'host 10(.)0(.)0(.)1'],
      ['fullwidth digits', 'host \uFF11\uFF10.0.0.1'],
    ])('rejects alternate IP spellings (%s)', (_label, value) => {
      expect(scanTeamText(value)).toBe('contains_ip');
    });

    it.each(['see ~someone/notes', 'in $HOME/notes', 'in ${HOME}/x', '%USERPROFILE%\\x', 'open ../secrets', 'open ./a/b', 'home/someone/x', 'Users/someone/x'])(
      'rejects relative home or parent path %j',
      (value) => {
        expect(scanTeamText(value)).toBe('contains_path');
      },
    );

    it.each(['javascript:alert(1)', 'JaVaScRiPt:void(0)', 'vbscript:msgbox', 'file:secret', 'data:text/html,hi', '\uFF4Aavascript:x'])(
      'rejects script and local URIs %j',
      (value) => {
        expect(scanTeamText(value)).toBe('contains_url');
      },
    );

    it.each(['deploy acme-client.shop', 'ping host.example', 'see foo.bar', 'api.acme.dev up', 'acme.com.md'])(
      'treats any dotted name ending in letters as a hostname %j',
      (value) => {
        expect(scanTeamText(value)).toBe('contains_hostname');
      },
    );

    it.each([
      'next.js build passes; route.ts updated',
      'edited README.md and package.json',
      'foo.test.ts green',
      'schema.yaml + config.toml',
      'e.g. topic-one',
      'v1.2.3 release notes',
      'PR 12 review, round 2',
      'build 20261203 green',
      'step 1. done',
      'ticket 12345678',
      'café review',
    ])('still accepts ordinary status text %j', (value) => {
      expect(scanTeamText(value)).toBeNull();
    });
  });
});


describe('scanTeamAgentId: canonical UUID exemption (agent_id only)', () => {
  // Placeholder UUIDs only. Secret-shaped suffixes and prefixes are assembled at runtime.
  const uuid = '3f9c2a7e-61b4-4d58-9e0a-b7c1d4f82a65';
  const tokenTail = join('q7vx2pl9', 'mk4wr8tz', '1nb6cy3h');

  it('the placeholder UUID is refused as free text but accepted as an agent_id', () => {
    expect(scanTeamText(uuid)).toBe('contains_secret');
    expect(scanTeamAgentId(uuid)).toBeNull();
  });

  it('accepts 500 random v4 UUIDs, the nil UUID and an all-digit UUID', () => {
    const ids = [
      ...Array.from({ length: 500 }, () => randomUUID()),
      '00000000-0000-0000-0000-000000000000',
      '12345678-1234-1234-1234-123456789012',
    ];
    const refused = ids.filter((id) => scanTeamAgentId(id) !== null);
    expect(refused).toEqual([]);
  });

  it('a UUID inside body or note text still goes through the entropy check', () => {
    for (const text of [
      uuid,
      `waiting on ${uuid}`,
      `${uuid} is blocked`,
      `note: ${uuid}`,
      uuid.toUpperCase(),
      `{${uuid}}`,
      `urn:uuid:${uuid}`,
    ]) {
      expect(scanTeamText(text)).toBe('contains_secret');
    }
  });

  // None of these may be exempted. Each must be refused: some by the entropy check (contains_secret),
  // the rest by the invisible-character check or a stricter scanner.
  it.each([
    ['uuid then a secret', `${uuid}-${tokenTail}`],
    ['a secret then the uuid', `${tokenTail}${uuid}`],
    ['a secret, a hyphen, then the uuid', `${tokenTail}-${uuid}`],
    ['trailing newline', `${uuid}\n`],
    ['trailing carriage return', `${uuid}\r\n`],
    ['leading newline', `\n${uuid}`],
    ['newline in the middle (two lines)', `${uuid}\n${uuid}`],
    ['braces', `{${uuid}}`],
    ['urn:uuid: prefix', `urn:uuid:${uuid}`],
    ['32 hex, no dashes', uuid.replaceAll('-', '')],
    ['uppercase hex', uuid.toUpperCase()],
    ['mixed-case hex', `${uuid.slice(0, 20).toUpperCase()}${uuid.slice(20)}`],
    ['embedded in a longer string', `agent-${uuid}`],
    ['embedded with a suffix', `${uuid}-a`],
    ['trailing space', `${uuid} `],
    ['leading space', ` ${uuid}`],
    ['two UUIDs joined by a hyphen', `${uuid}-${uuid}`],
    ['groups 9-4-4-4-12', `3f9c2a7e1-61b4-4d58-9e0a-b7c1d4f82a65`],
    ['groups 8-5-4-4-12', `3f9c2a7e-61b4a-4d58-9e0a-b7c1d4f82a65`],
    ['groups 8-4-4-4-13', `${uuid}5`],
    ['groups 8-4-4-4-11', uuid.slice(0, -1)],
    ['groups 8-4-4-3-12', '3f9c2a7e-61b4-4d58-9e0-b7c1d4f82a65'],
    ['only 4 groups', '3f9c2a7e-61b4-4d58-b7c1d4f82a65'],
    ['non-hex letter in the last group', '3f9c2a7e-61b4-4d58-9e0a-b7c1d4f82a6g'],
    ['underscore separators', uuid.replaceAll('-', '_')],
    ['fullwidth hyphen separators', uuid.replaceAll('-', '\uff0d')],
  ])('does not exempt: %s', (_label, value) => {
    expect(scanTeamAgentId(value)).not.toBeNull();
  });

  it('a near-miss with enough entropy is refused as contains_secret, not just as some other class', () => {
    expect(scanTeamAgentId(`${uuid}-${tokenTail}`)).toBe('contains_secret');
    expect(scanTeamAgentId(`${tokenTail}${uuid}`)).toBe('contains_secret');
    expect(scanTeamAgentId(`${tokenTail}-${uuid}`)).toBe('contains_secret');
    expect(scanTeamAgentId(uuid.replaceAll('-', ''))).toBe('contains_secret');
    expect(scanTeamAgentId(`agent-${uuid}`)).toBe('contains_secret');
  });

  it('control characters after a UUID are refused (the anchor has no m flag)', () => {
    expect(scanTeamAgentId(`${uuid}\n`)).toBe('invalid_characters');
    expect(scanTeamAgentId(`${uuid}\n${tokenTail}`)).not.toBeNull();
  });

  it('the exemption drops only the entropy test: IP and credential-prefix checks still run', () => {
    expect(scanTeamAgentId('ip-10-0-0-1')).toBe('contains_ip');
    expect(scanTeamAgentId(join('ghp', '_', 'a1B2c3D4e5F6'))).toBe('contains_secret');
    expect(scanTeamAgentId(join('AKIA', 'Q7VX2PL9MK4WR8TZ'))).toBe('contains_secret');
  });

  it('slugs behave as before', () => {
    for (const id of ['agent-alpha', 'agent-beta-2', 'oracle', 'necromancer-01', 'bot-20261203']) {
      expect(scanTeamAgentId(id)).toBeNull();
    }
    expect(scanTeamAgentId(tokenTail)).toBe('contains_secret');
    expect(scanTeamAgentId('localhost')).toBe('contains_hostname');
  });
});
