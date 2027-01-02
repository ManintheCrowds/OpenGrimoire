import fs from 'node:fs';
import path from 'node:path';
import { createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ usePathname: () => '/admin/bestiary', useRouter: () => ({ replace: vi.fn() }) }));

import SharedNavBar from '@/components/SharedNavBar';
import { buildBotEntry, toPublicBot, type BotEntry } from '@/lib/bots/view';
import { validateStoredBotProfile } from '@/lib/bots/schema';
import type { TeamStatusRecord } from '@/lib/team/schema';
import { BestiaryCard, BestiaryKpis, FolioDrawer } from './BestiaryCards';
import { startVisiblePolling } from './bestiaryPolling';
import { BestiarySprite, LaneSigil } from './BestiarySprite';
import {
  EMPTY_FILTERS,
  LANE_SIGILS,
  buildDetailUrl,
  buildListUrl,
  resolveSigil,
  safeClarificationUrl,
  safePrUrl,
  selectTriage,
  spritePresentation,
  formatTime,
  type BestiaryFilters,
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

  it('uses pixel sprites with local sigils and keeps a fallback for unknown sprite directories', () => {
    const sigil = makeBot({ sprite_ref: 'sigil:research' });
    const html = card(sigil);
    expect(html).toContain('agent-sprite-root');
    expect(html).toContain('data-sigil="research"');

    const artist = makeBot(
      { name: 'Demo Artist', lane: 'creative', sprite_ref: 'sigil:creative' },
      { state: 'idle', waiting_on_andre: { flag: false, ask: null } } as Partial<TeamStatusRecord>,
    );
    const idle = card(artist);
    expect(idle).toContain('data-sprite-state="standby"');
    expect(idle).toContain('--agent-sprite-width:64px');
    expect(idle).toContain('--agent-sprite-height:64px');
    expect(idle).not.toContain('bestiary-stage-sigil');

    const unknown = { ...makeBot(), sprite_ref: 'https://example.invalid/sprite.png', sprite_fallback: false };
    const fallback = renderToStaticMarkup(createElement(BestiarySprite, { bot: unknown, size: 64, animate: true }));
    expect(fallback).toContain('data-sigil="fallback"');
    expect(fallback).not.toContain('example.invalid');
  });
});

describe('Bestiary cards and folio', () => {
  it('shows role and display-only NEEDS OPERATOR indicators without repeating seed banners', () => {
    const html = card(makeBot());
    expect(html).not.toContain('SEED · NOT LIVE');
    expect(html).not.toContain('bestiary-provenance-chip');
    expect(html).toContain('Demo Builder');
    expect(html).toContain('Builder');
    expect(html).toContain('NEEDS OPERATOR');
    expect(html).not.toMatch(/Needs Andre|Waiting on Andre|Andre decides/i);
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
    expect(html).toContain('ADVISORY · Operator decides');
    expect(html).toContain('Waiting on operator');
    expect(html).not.toMatch(/Needs Andre|Waiting on Andre|Andre decides/i);
    expect(html).toContain('Jun 1, 2026, 7:00 AM CT');
    expect(html).not.toContain(' UTC');
    const buttons = Array.from(html.matchAll(/<button[^>]*>(.*?)<\/button>/g)).map((m) => m[1]);
    expect(buttons).toEqual(['Close folio', 'Pixel', 'Relit', '3D', 'Design']);
    expect(html).toContain('data-testid="builder-folio-visual"');
    expect(html).toContain('data-mode="pixel"');
    expect(html).not.toContain('builder-detail-canvas');
    expect(html).not.toContain('/models/opengrimoire-agent/builder.glb');
    expect(html).not.toContain('/sprites/opengrimoire-agent-detail/');
    expect(html).not.toContain('folio-design-pill');
    expect(drawer(makeBot(), true)).toContain('data-static=""');
    expect(drawer(makeBot(), true)).toContain('data-frozen=""');
  });

  it('shows Wave 1 per-bot folio designs even outside the builder lane', () => {
    const warden = drawer(makeBot({ name: 'Warden', lane: 'security' }));
    expect(warden).toContain('data-testid="builder-folio-visual"');
    expect(warden).toContain('data-design="warden"');
    expect(warden).toContain('Character · Warden');
    expect(warden).toContain('data-mode="pixel"');
    expect(warden).not.toContain('/models/opengrimoire-agent/warden.glb');
    expect(warden).not.toContain('/sprites/opengrimoire-agent-detail/warden/');

    const homelab = drawer(makeBot({ name: 'Homelab Shrine', lane: 'ops' }));
    expect(homelab).toContain('Place · Homelab Shrine');
    expect(homelab).toContain('data-design="homelab"');
  });

  it('opens the builder folio in Pixel mode and leaves sigil or non-builder folios unchanged', () => {
    const builder = drawer(makeBot());
    expect(builder).toContain('aria-checked="true"');
    expect(builder).toContain('>Pixel<');
    expect(builder).toContain('--agent-sprite-width:128px');

    const scout = drawer(makeBot({ lane: 'scout', name: 'Demo Scout' }));
    expect(scout).not.toContain('builder-folio-visual');
    expect(scout).not.toContain('>Relit<');
    const scoutButtons = Array.from(scout.matchAll(/<button[^>]*>(.*?)<\/button>/g)).map((m) => m[1]);
    expect(scoutButtons).toEqual(['Close folio', 'Design']);
    expect(scout).toContain('data-testid="folio-design-customizer"');
    expect(scout).toContain('folio-design-toggle');
    expect(scout).not.toContain('folio-design-save');

    const sigil = drawer(makeBot({ sprite_ref: 'sigil:builder' }));
    expect(sigil).not.toContain('builder-folio-visual');

    const fallback = drawer({ ...makeBot(), sprite_fallback: true, sprite_ref: 'sigil:builder' });
    expect(fallback).not.toContain('builder-folio-visual');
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

describe('Bestiary triage and refresh polish', () => {
  const summary = {
    total: 9,
    active_now: 3,
    needs_andre: 2,
    blocked: 1,
    stale_or_offline: 2,
    contains_non_live: true,
  };

  type ButtonProps = { type?: string; onClick?: () => void; children?: ReactNode; 'aria-pressed'?: boolean };
  function buttons(node: ReactNode): ButtonProps[] {
    if (Array.isArray(node)) return node.flatMap((child) => buttons(child as ReactNode));
    if (!isValidElement<{ children?: ReactNode }>(node)) return [];
    const own = node.type === 'button' ? [node.props as ButtonProps] : [];
    return [...own, ...buttons(node.props.children)];
  }
  function text(node: ReactNode): string {
    if (Array.isArray(node)) return node.map((child) => text(child as ReactNode)).join('');
    if (isValidElement<{ children?: ReactNode }>(node)) return text(node.props.children);
    return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
  }

  it('turns each KPI click into a server filter and toggles it off', () => {
    let filters: BestiaryFilters = { ...EMPTY_FILTERS, lane: 'builder' };
    const expected = [
      ['Familiars', ''],
      ['Active now', 'active_now'],
      ['Needs operator', 'needs_operator'],
      ['Blocked', 'blocked'],
      ['Stale/Offline', 'stale_or_offline'],
    ];
    const click = (label: string) => {
      const tree = BestiaryKpis({
        summary,
        filters,
        onSelect: (triage) => {
          filters = selectTriage(filters, triage);
        },
      });
      const button = buttons(tree).find((b) => text(b.children).startsWith(label));
      expect(button).toBeDefined();
      expect(button?.type).toBe('button');
      button?.onClick?.();
    };
    for (const [label, triage] of expected.slice(1)) {
      click(label);
      expect(filters.triage).toBe(triage);
      expect(filters.lane).toBe('builder');
      expect(new URL(buildListUrl(filters), 'http://localhost').searchParams.get('triage')).toBe(triage);
      const tree = BestiaryKpis({ summary, filters, onSelect: noop });
      const pressed = buttons(tree).filter((b) => b['aria-pressed']);
      expect(pressed).toHaveLength(1);
      expect(text(pressed[0].children)).toContain(label);
      click(label);
      expect(filters.triage).toBe('');
    }
    click('Blocked');
    click('Familiars');
    expect(filters.triage).toBe('');

    const publicHtml = renderToStaticMarkup(
      createElement(BestiaryKpis, {
        summary,
        filters: { ...EMPTY_FILTERS, visibility: 'public' },
        onSelect: noop,
      }),
    );
    expect(publicHtml).not.toContain('Needs operator');
  });

  it('shows a clean loading state for a handoff to an unloaded folio', () => {
    const props = {
      bot: null,
      pendingId: 'demo-other-page',
      history: [],
      generatedAt: NOW.toISOString(),
      loading: true,
      error: null,
      reducedMotion: true,
      onClose: noop,
      onSelect: noop,
    };
    const html = renderToStaticMarkup(createElement(FolioDrawer, props));
    expect(html).toContain('Loading folio…');
    expect(html).toContain('demo-other-page');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('Close folio');
    expect(html).not.toMatch(/OFFLINE|Visibility:|public/i);
    expect(html).not.toContain('agent-sprite-root');

    const failed = renderToStaticMarkup(
      createElement(FolioDrawer, { ...props, loading: false, error: 'not_found', onRetry: noop }),
    );
    expect(failed).toContain('Folio unavailable');
    expect(failed).toContain('Retry');
    expect(failed).not.toContain('OFFLINE');
  });

  it('shows blockers and asks with their age and keeps internal text out of public cards', () => {
    const waiting = makeBot({}, {}, 180);
    const html = card(waiting);
    expect(html).toContain('Review sample');
    expect(html).toContain('Waiting 3h');
    expect(html).toContain('data-attention="operator"');
    expect(html.match(/STALE/g)).toHaveLength(1);
    expect(html).toContain('seen 3h ago');

    const blocked = makeBot({}, {
      state: 'blocked',
      blocker: 'Sample dependency unavailable',
      waiting_on_andre: { flag: false, ask: null },
    } as Partial<TeamStatusRecord>, 30);
    expect(card(blocked)).toContain('Sample dependency unavailable');
    expect(card(blocked)).toContain('Waiting 30m');
    expect(card(blocked)).toContain('data-attention="blocked"');

    const publicHtml = card(toPublicBot({ ...blocked, visibility: 'public' }));
    expect(publicHtml).not.toContain('Sample dependency unavailable');
    expect(card(toPublicBot(waiting))).not.toContain('Review sample');
  });

  it('marks individual non-live cards only when requested for a mixed list', () => {
    const html = renderToStaticMarkup(
      createElement(BestiaryCard, {
        bot: makeBot(),
        generatedAt: NOW.toISOString(),
        animate: false,
        showProvenance: true,
        onOpen: noop,
        onHover: noop,
        onFocusChange: noop,
      }),
    );
    expect(html).toContain('◇ SEED');
    expect(html).not.toContain('bestiary-card-banner');
  });

  it('formats winter and summer timestamps in Central Time', () => {
    expect(formatTime('2026-12-27T20:43:00Z')).toBe('Dec 27, 2026, 2:43 PM CT');
    expect(formatTime('2026-06-01T12:00:00Z')).toBe('Jun 1, 2026, 7:00 AM CT');
    expect(formatTime(null)).toBeNull();
    expect(formatTime('invalid')).toBeNull();
  });

  it('polls every 60 seconds only while visible and removes its timer and listener', () => {
    vi.useFakeTimers();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const win = {
      setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
      clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
    };
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', win);
    try {
      const poll = vi.fn();
      const stop = startVisiblePolling(poll);
      vi.advanceTimersByTime(59_999);
      expect(poll).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(poll).toHaveBeenCalledTimes(1);
      doc.visibilityState = 'hidden';
      vi.advanceTimersByTime(120_000);
      expect(poll).toHaveBeenCalledTimes(1);
      doc.visibilityState = 'visible';
      doc.dispatchEvent(new Event('visibilitychange'));
      expect(poll).toHaveBeenCalledTimes(2);
      stop();
      vi.advanceTimersByTime(120_000);
      doc.dispatchEvent(new Event('visibilitychange'));
      expect(poll).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
