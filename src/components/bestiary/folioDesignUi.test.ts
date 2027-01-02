import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { buildBotEntry, toPublicBot, type BotEntry } from '@/lib/bots/view';
import { validateStoredBotProfile } from '@/lib/bots/schema';
import { FolioDrawer } from './BestiaryCards';
import { folioDesignLabelFromSpec, folioTintStrength, resolveFolioDetail } from './folioDetailRegistry';
import { RELIT_FRAGMENT_SHADER } from './relitShader';

vi.mock('server-only', () => ({}));

const NOW = new Date('2026-06-01T12:00:00.000Z');

function makeBot(profile: Record<string, unknown> = {}): BotEntry {
  const parsed = validateStoredBotProfile({
    bot_id: 'demo-builder',
    name: 'Demo Builder',
    lane: 'builder',
    sprite_ref: '/sprites/opengrimoire-agent/',
    provenance: 'seed',
    ...profile,
  });
  if (!parsed.ok) throw new Error('invalid fixture');
  return buildBotEntry(
    parsed.value.profile.bot_id,
    {
      seq: 1,
      id: 'profile-1',
      bot_id: parsed.value.profile.bot_id,
      received_at: NOW.toISOString(),
      heartbeat_id: null,
      profile: parsed.value.profile,
    },
    undefined,
    NOW,
  );
}

describe('folio design UI contracts', () => {
  it('keeps the first folio paint on Pixel with no GLB or atlas URLs', () => {
    const html = renderToStaticMarkup(
      createElement(FolioDrawer, {
        bot: makeBot({ name: 'Warden', lane: 'security' }),
        history: [],
        generatedAt: NOW.toISOString(),
        loading: false,
        error: null,
        reducedMotion: false,
        onClose: () => {},
        onSelect: () => {},
      }),
    );
    expect(html).toContain('data-mode="pixel"');
    expect(html).not.toContain('builder-detail-canvas');
    expect(html).not.toContain('/models/opengrimoire-agent/');
    expect(html).not.toContain('/sprites/opengrimoire-agent-detail/');
    expect(html).toContain('data-tint="0"');
  });

  it('pins Wave 1 and Arcane Gyro tint strength at 0 until an override is saved', () => {
    const warden = makeBot({ name: 'Warden', lane: 'security' });
    const builder = makeBot();
    expect(folioTintStrength(warden)).toBe(0);
    expect(folioTintStrength(builder)).toBe(0);
    expect(resolveFolioDetail(warden)?.kind).toBe('bot');
    const overridden = {
      ...builder,
      design_spec: { ...builder.design_spec, inferred: false, palette: { ...builder.design_spec.palette, accent: '#C470FF' } },
    };
    expect(folioTintStrength(overridden)).toBeGreaterThan(0);
  });

  it('shows the spec archetype on the folio pill even when only archetype changes', () => {
    const warden = makeBot({ name: 'Warden', lane: 'security' });
    const detail = resolveFolioDetail(warden);
    expect(detail).not.toBeNull();
    if (!detail) return;
    expect(folioDesignLabelFromSpec({ ...warden.design_spec, archetype: 'place' }, detail)).toBe('Place · Warden');
  });

  it('applies grayscale after tinting in the relit shader and keeps ops emission states distinct', () => {
    const tintAt = RELIT_FRAGMENT_SHADER.indexOf('oklchTint(albedo');
    const grayAt = RELIT_FRAGMENT_SHADER.lastIndexOf('uGrayscale');
    expect(tintAt).toBeGreaterThan(0);
    expect(grayAt).toBeGreaterThan(tintAt);
    expect(RELIT_FRAGMENT_SHADER).toContain('uTintStrength');
  });

  it('disables customizer writes for read-only viewers and omits public lore', () => {
    const html = renderToStaticMarkup(
      createElement(FolioDrawer, {
        bot: makeBot(),
        history: [],
        generatedAt: NOW.toISOString(),
        loading: false,
        error: null,
        reducedMotion: true,
        onClose: () => {},
        onSelect: () => {},
        canWriteDesign: false,
      }),
    );
    expect(html).toContain('folio-design-toggle');
    expect(html).not.toContain('folio-design-save');
    const publicHtml = renderToStaticMarkup(
      createElement(FolioDrawer, {
        bot: toPublicBot(makeBot({ visibility: 'public' })),
        history: [],
        generatedAt: NOW.toISOString(),
        loading: false,
        error: null,
        reducedMotion: false,
        onClose: () => {},
        onSelect: () => {},
        canWriteDesign: false,
      }),
    );
    expect(publicHtml).not.toContain('folio-design-customizer');
    expect(publicHtml).not.toContain('design_spec');
  });
});
