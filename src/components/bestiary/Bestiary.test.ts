import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ usePathname: () => '/admin/bestiary', useRouter: () => ({ replace: vi.fn() }) }));

import SharedNavBar from '@/components/SharedNavBar';
import { buildBotEntry, toPublicBot, type BotEntry } from '@/lib/bots/view';
import { validateStoredBotProfile } from '@/lib/bots/schema';
import type { TeamStatusRecord } from '@/lib/team/schema';
import { BestiaryCard, FolioDrawer } from './BestiaryCards';
import { BestiarySprite, LaneSigil } from './BestiarySprite';
import {
  EMPTY_FILTERS,
  LANE_SIGILS,
  buildDetailUrl,
  buildListUrl,
  resolveSigil,
  safeClarificationUrl,
  safePrUrl,
  spritePresentation,
} from './bestiaryLogic';

const NOW = new Date('2026-06-01T12:00:00.000Z');
const noop = () => {};

function makeBot(
  profile: Record<string, unknown> = {},
  team: Partial<TeamStatusRecord> | null = {},
  ageMinutes = 0,
): BotEntry {
  const parsed = validateStoredBotProfile({
    bot_id: 'demo-builder',
    name: 'Demo Builder',
    lane: 'builder',
    sprite_ref: '/sprites/opengrimoire-agent/',
    provenance: 'seed',
    active_routines_count: 3,
    open_prs: [{ repo: 'OpenGrimoire', number: 7, draft: true, ci_state: 'success' }],
    pending_approvals: [
      {
        id: 'approval-1',
        kind: 'pr_merge',
        summary: 'Review sample change',
        target: { type: 'github_pr', repo: 'OpenGrimoire', number: 7 },
        created_at: NOW.toISOString(),
      },
    ],
    ...profile,
  });
  if (!parsed.ok) throw new Error('invalid fixture');
  const received = new Date(NOW.getTime() - ageMinutes * 60_000).toISOString();
  const status: TeamStatusRecord | undefined =
    team === null
      ? undefined
      : {
          id: 'status-1',
          seq: 1,
          agent_id: 'demo-builder',
          name: 'Demo Builder',
          topic: null,
          task: 'Sample task',
          state: 'working',
          blocker: null,
          waiting_on_andre: { flag: true, ask: 'Review sample' },
          last_activity_at: null,
          updated_at: received,
          ...team,
        } as TeamStatusRecord;
  return buildBotEntry(
    'demo-builder',
    { seq: 1, id: 'profile-1', bot_id: 'demo-builder', received_at: received, heartbeat_id: null, profile: parsed.value.profile },
    status,
    NOW,
  );
}

function card(bot: BotEntry | ReturnType<typeof toPublicBot>, animate = false) {
  return renderToStaticMarkup(
    createElement(BestiaryCard, {
      bot,
      generatedAt: NOW.toISOString(),
      animate,
      onOpen: noop,
      onHover: noop,
      onFocusChange: noop,
    }),
  );
}

function drawer(bot: BotEntry | ReturnType<typeof toPublicBot>, reducedMotion = false) {
  return renderToStaticMarkup(
    createElement(FolioDrawer, {
      bot,
      history: [],
      generatedAt: NOW.toISOString(),
      loading: false,
      error: null,
      reducedMotion,
      onClose: noop,
      onSelect: noop,
    }),
  );
}

describe('Bestiary sprites and sigils', () => {
  it('maps six lanes to distinct local sigils and everything else to the fallback', () => {
    expect(LANE_SIGILS).toHaveLength(6);
    const rendered = LANE_SIGILS.map((lane) => {
      expect(resolveSigil(lane)).toBe(lane);
      return renderToStaticMarkup(createElement(LaneSigil, { sigil: lane }));
    });
    expect(new Set(rendered).size).toBe(6);
    for (const unknown of ['other', 'personal', 'unknown', '__proto__', 'constructor', null, 3]) {
      expect(resolveSigil(unknown)).toBe('fallback');
    }
    expect(renderToStaticMarkup(createElement(LaneSigil, { sigil: 'fallback' }))).toContain('data-sigil="fallback"');
  });

  it('renders a frozen 64px sprite with a second lane-sigil layer by default', () => {
    const html = card(makeBot());
    expect(html).toContain('data-sprite-state="threshold"');
    expect(html).toContain('--agent-sprite-width:64px');
    expect(html).toContain('data-static=""');
    expect(html).toContain('bestiary-stage-lane');
    expect(html).toContain('data-sigil="builder"');
  });

  it('animates an active card only when requested and never animates stale bots', () => {
    const active = card(makeBot(), true);
    expect(active).not.toContain('data-static=""');
    const stale = makeBot({}, {}, 180);
    expect(stale.effective_status).toBe('stale');
    const html = card(stale, true);
    expect(html).toContain('data-static=""');
    expect(html).toContain('STALE');
    expect(drawer(stale)).toContain('data-static=""');
  });

  it('labels unknown states explicitly instead of Idle', () => {
    const missing = makeBot({}, null);
    const html = card(missing);
    expect(html).toContain('>unknown<');
    expect(html).not.toContain('>Idle<');

    const strange = { ...makeBot(), sprite_state: 'unrecognized' };
    expect(spritePresentation(strange).label).toBe('unknown');
    expect(card(strange)).toContain('>unknown<');
    expect(card(toPublicBot(missing))).toContain('>unknown<');
  });

  it('uses local sigils for sigil references and unknown sprite directories', () => {
    const sigil = makeBot({ sprite_ref: 'sigil:research' });
    const html = renderToStaticMarkup(createElement(BestiarySprite, { bot: sigil, size: 128, animate: true }));
    expect(html).not.toContain('agent-sprite-root');
    expect(html).toContain('data-sigil="research"');

    const unknown = { ...makeBot(), sprite_ref: 'https://example.invalid/sprite.png', sprite_fallback: false };
    const fallback = renderToStaticMarkup(createElement(BestiarySprite, { bot: unknown, size: 64, animate: true }));
    expect(fallback).toContain('data-sigil="fallback"');
    expect(fallback).not.toContain('example.invalid');
  });
});

describe('Bestiary cards and folio', () => {
  it('shows seed, role and display-only Needs Andre indicators', () => {
    const html = card(makeBot());
    expect(html).toContain('SEED · NOT LIVE');
    expect(html).toContain('Demo Builder');
    expect(html).toContain('Builder');
    expect(html).toContain('Needs Andre');
    expect(html).toContain('1 pending');
    expect(html.match(/<button/g)).toHaveLength(1);
  });

  it('renders bot text as escaped text', () => {
    const bot = { ...makeBot(), name: '<script>alert(1)<\/script>' };
    const html = card(bot);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('renders a read-only folio with a live 128px sprite and joined details', () => {
    const html = drawer(makeBot());
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('--agent-sprite-width:128px');
    expect(html).not.toContain('data-static=""');
    expect(html).toContain('Sample task');
    expect(html).toContain('Active routines');
    expect(html).toContain('https://github.com/ManintheCrowds/OpenGrimoire/pull/7');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('ADVISORY · Andre decides');
    const buttons = Array.from(html.matchAll(/<button[^>]*>(.*?)<\/button>/g)).map((m) => m[1]);
    expect(buttons).toEqual(['Close folio']);
    expect(drawer(makeBot(), true)).toContain('data-static=""');
  });

  it('renders only public fields in a public folio', () => {
    const html = drawer(toPublicBot(makeBot({ visibility: 'public' })));
    expect(html).toContain('Public projection');
    expect(html).not.toContain('Sample task');
    expect(html).not.toContain('Review sample change');
  });

  it('refuses links that were not built by the server', () => {
    expect(safePrUrl('https://github.com/ManintheCrowds/OpenGrimoire/pull/7')).not.toBeNull();
    for (const url of [
      'javascript:alert(1)',
      'https://example.invalid/pull/7',
      'https://github.com/Other/OpenGrimoire/pull/7',
      'https://github.com/ManintheCrowds/../pull/7',
      '//github.com/ManintheCrowds/OpenGrimoire/pull/7',
    ]) {
      expect(safePrUrl(url)).toBeNull();
    }
    expect(safeClarificationUrl('/admin/clarification-queue#demo-1')).not.toBeNull();
    expect(safeClarificationUrl('https://example.invalid')).toBeNull();
  });

  it('builds filtered and paginated read requests', () => {
    const url = new URL(
      buildListUrl(
        { lane: 'scout', status: 'stale', has_pending_approvals: 'true', visibility: 'private' },
        'next',
      ),
      'http://localhost',
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      lane: 'scout',
      status: 'stale',
      has_pending_approvals: 'true',
      visibility: 'private',
      limit: '24',
      cursor: 'next',
    });
    expect(buildListUrl(EMPTY_FILTERS)).toBe('/api/bots?limit=24');
    expect(buildDetailUrl('demo-builder', true)).toBe('/api/bots/demo-builder?visibility=public');
  });

  it('adds the Bestiary link to the shared navigation', () => {
    const html = renderToStaticMarkup(createElement(SharedNavBar));
    expect(html).toMatch(/<a[^>]*href="\/admin\/bestiary"[^>]*>Bestiary<\/a>/);
  });
});

describe('Bestiary scoped theme', () => {
  const css = fs.readFileSync(path.join(process.cwd(), 'src/styles/grimoire-gold.css'), 'utf8');

  it('keeps every selector inside the Bestiary plate and loads no external assets', () => {
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors: string[] = [];
    for (const match of Array.from(clean.matchAll(/([^{}]+)\{/g))) {
      const selector = match[1].trim();
      if (selector.startsWith('@media')) continue;
      selectors.push(...selector.split(',').map((s) => s.trim()));
    }
    expect(selectors.length).toBeGreaterThan(10);
    for (const selector of selectors) {
      expect(selector.startsWith('.bestiary[data-theme="grimoire-gold"]'), selector).toBe(true);
    }
    expect(clean).not.toMatch(/:root|(^|[\s,{}])body\b/);
    expect(clean).not.toMatch(/@import|url\(|https?:\/\//);
    for (const color of [
      '#0C0A09', '#070606', '#120F0C', '#18140F', '#D4AF37', '#E6C76E', '#8E7538',
      '#6E5B34', '#B8975A', '#E0A050', '#D98A70', '#EDE6D6', '#D8CFBC',
    ]) {
      expect(clean).toContain(color);
    }
  });
});
