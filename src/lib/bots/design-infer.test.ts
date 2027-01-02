import { describe, expect, it } from 'vitest';
import { BOT_LANES } from './schema';
import { fnv1a32, inferBotDesignSpec } from './design-infer';
import { parseBotDesignSpec, validateBotDesignWrite } from './design-schema';

describe('bot design schema', () => {
  const valid = {
    version: 1 as const,
    archetype: 'character' as const,
    baseKit: 'sentry' as const,
    palette: { primary: '#1B3A4B', secondary: '#4F7C8A', accent: '#00E5FF', emissive: '#3DDCFF' },
    finish: 'metallic' as const,
    inferred: false,
  };

  it('accepts a strict v1 spec and rejects unknown keys, bad hex, and bad slugs', () => {
    expect(parseBotDesignSpec(valid).ok).toBe(true);
    expect(parseBotDesignSpec({ ...valid, extra: true }).ok).toBe(false);
    expect(parseBotDesignSpec({ ...valid, palette: { ...valid.palette, primary: '#fff' } }).ok).toBe(false);
    expect(parseBotDesignSpec({ ...valid, baseKit: 'dragon' }).ok).toBe(false);
    expect(parseBotDesignSpec({ ...valid, finish: 'gloss' }).ok).toBe(false);
  });

  it('rejects inferred true on operator writes', () => {
    const result = validateBotDesignWrite({ ...valid, inferred: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.field).toBe('inferred');
  });

  it('strips C0/C1 controls from lore and scans remaining text', () => {
    const stripped = validateBotDesignWrite({
      ...valid,
      lore: { epithet: 'Night\u0007 Watch', visualNote: 'Quiet\u0085 mark' },
    });
    expect(stripped.ok).toBe(true);
    if (stripped.ok) {
      expect(stripped.value.lore?.epithet).toBe('Night Watch');
      expect(stripped.value.lore?.visualNote).toBe('Quiet mark');
    }
    expect(validateBotDesignWrite({ ...valid, lore: { epithet: 'mail me at ops@example.invalid' } }).ok).toBe(false);
  });
});

describe('bot design inference', () => {
  it('keeps unsigned FNV hashes stable and non-negative for high-bit ids', () => {
    const high = 'zzzz-high-bit-bot-id-ffff';
    const hash = fnv1a32(high);
    expect(hash).toBe(fnv1a32(high));
    expect(hash).toBeGreaterThanOrEqual(0);
    expect(hash >>> 0).toBe(hash);
    const signed = hash | 0;
    if (signed < 0) {
      expect(hash).toBe(signed >>> 0);
    }
    const a = inferBotDesignSpec({ bot_id: high, name: 'Renamed One', lane: 'other' });
    const b = inferBotDesignSpec({ bot_id: high, name: 'Completely Different', lane: 'other' });
    expect(a.palette).toEqual(b.palette);
    expect(a.lore?.epithet).toBe(b.lore?.epithet);
  });

  it('pins Wave 1 bots and unmatched builder gyros without scanning current work', () => {
    expect(inferBotDesignSpec({ bot_id: 'warden', name: 'Night Watch', lane: 'security' }).baseKit).toBe('sentry');
    expect(inferBotDesignSpec({ bot_id: 'x', name: 'Esoterica', lane: 'research' }).baseKit).toBe('spirit-owl');
    expect(inferBotDesignSpec({ bot_id: 'forge', name: 'Forge', lane: 'ops' }).baseKit).toBe('furnace-core');
    expect(inferBotDesignSpec({ bot_id: 'homelab-build-forum', name: 'Forum', lane: 'ops' }).baseKit).toBe('server-shrine');
    expect(
      inferBotDesignSpec({
        bot_id: 'demo-builder',
        name: 'Demo Builder',
        lane: 'builder',
        sprite_ref: '/sprites/opengrimoire-agent/',
      }).baseKit,
    ).toBe('arcane-gyro');
  });

  it('matches name before skills before lane', () => {
    const spec = inferBotDesignSpec({
      bot_id: 'agent-9',
      name: 'Warden',
      lane: 'ops',
      skills: ['homelab', 'build'],
    });
    expect(spec.baseKit).toBe('sentry');
    const skillWins = inferBotDesignSpec({
      bot_id: 'agent-10',
      name: 'Helper',
      lane: 'ops',
      skills: ['research'],
    });
    expect(skillWins.baseKit).toBe('spirit-owl');
  });

  it('does not scan personal-lane names or skills', () => {
    const spec = inferBotDesignSpec({
      bot_id: 'private-one',
      name: 'Quiet Personal Familiar',
      lane: 'personal',
      skills: ['security', 'builder', 'homelab'],
    });
    expect(spec.baseKit).toBe('sigil');
    expect(spec.finish).toBe('matte');
  });

  it('covers every lane and survives empty or unknown inputs', () => {
    for (const lane of BOT_LANES) {
      const spec = inferBotDesignSpec({ bot_id: `lane-${lane}`, name: 'Plain', lane, skills: null });
      expect(spec.version).toBe(1);
      expect(spec.inferred).toBe(true);
      expect(spec.lore?.epithet).toBeTruthy();
    }
    expect(inferBotDesignSpec({ bot_id: 'empty', name: '', lane: 'not-a-lane', skills: [] }).baseKit).toBe('sigil');
    expect(inferBotDesignSpec({ bot_id: 'none' }).baseKit).toBe('sigil');
  });
});
