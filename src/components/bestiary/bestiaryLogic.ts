import type { BotEntry, PublicBotEntry } from '@/lib/bots/view';
import { isAgentSpriteState, type AgentSpriteState } from '@/components/agent-sprite/AgentSprite';

export type BestiaryBot = BotEntry | PublicBotEntry;

export const LANE_OPTIONS = [
  ['builder', 'Builder'],
  ['scout', 'Scout'],
  ['security', 'Security'],
  ['creative', 'Creative'],
  ['ops', 'Operations'],
  ['pm', 'Project management'],
  ['necromancer', 'Necromancer'],
  ['research', 'Research'],
  ['personal', 'Personal'],
  ['other', 'Other'],
] as const;

export const STATUS_OPTIONS = [
  ['active', 'Active'],
  ['idle', 'Idle'],
  ['blocked', 'Blocked'],
  ['sleeping', 'Sleeping'],
  ['stale', 'Stale'],
  ['offline', 'Offline'],
] as const;

export const LANE_SIGILS = ['builder', 'scout', 'security', 'creative', 'ops', 'research'] as const;
export type SigilId = (typeof LANE_SIGILS)[number] | 'fallback';

export function resolveSigil(value: unknown): SigilId {
  if (typeof value !== 'string') return 'fallback';
  const id = value.startsWith('sigil:') ? value.slice(6) : value;
  return (LANE_SIGILS as readonly string[]).includes(id) ? (id as SigilId) : 'fallback';
}

export function laneLabel(lane: string): string {
  const found = LANE_OPTIONS.find(([id]) => id === lane);
  return found ? found[1] : 'Other';
}

export function isPublicBot(bot: BestiaryBot): bot is PublicBotEntry {
  return 'projection' in bot && bot.projection === 'public';
}

const TEAM_STATES = ['working', 'waiting', 'blocked', 'idle'];

export function isUnknownState(bot: BestiaryBot): boolean {
  if (!isAgentSpriteState(bot.sprite_state)) return true;
  if (isPublicBot(bot)) return !bot.state_known;
  return typeof bot.team_state !== 'string' || !TEAM_STATES.includes(bot.team_state);
}

export function spritePresentation(bot: BestiaryBot): {
  kind: 'sprite' | 'sigil';
  state: AgentSpriteState;
  label: string;
  unknown: boolean;
  frozen: boolean;
  stageSigil: SigilId;
  laneSigil: SigilId;
} {
  const unknown = isUnknownState(bot);
  const state: AgentSpriteState = isAgentSpriteState(bot.sprite_state) ? bot.sprite_state : 'standby';
  const laneSigil = resolveSigil(bot.lane);
  const ref = bot.sprite_ref;
  const kind = ref === '/sprites/opengrimoire-agent/' && !bot.sprite_fallback ? 'sprite' : 'sigil';
  let stageSigil: SigilId = 'fallback';
  if (typeof ref === 'string' && ref.startsWith('sigil:')) {
    stageSigil = resolveSigil(ref.slice(6));
  }
  const frozen =
    unknown ||
    bot.sprite_static ||
    bot.effective_status === 'stale' ||
    bot.effective_status === 'offline' ||
    bot.freshness === 'stale' ||
    bot.freshness === 'offline';
  const labels: Record<AgentSpriteState, string> = {
    standby: 'Standby',
    invocation: 'Thinking',
    conduit: 'Working',
    threshold: 'Waiting',
    fracture: 'Blocked',
  };
  return { kind, state, label: unknown ? 'unknown' : labels[state], unknown, frozen, stageSigil, laneSigil };
}

export function statusPresentation(bot: BestiaryBot): { key: string; icon: string; text: string } {
  switch (bot.effective_status) {
    case 'active':
      return { key: 'active', icon: '●', text: 'ACTIVE' };
    case 'idle':
      return { key: 'idle', icon: '◆', text: bot.status_label === 'Waiting' ? 'WAITING' : 'IDLE' };
    case 'blocked':
      return { key: 'blocked', icon: '✕', text: 'BLOCKED' };
    case 'sleeping':
      return { key: 'sleeping', icon: '☾', text: 'SLEEPING' };
    case 'stale':
      return { key: 'stale', icon: '◇', text: 'STALE' };
    case 'offline':
      return { key: 'offline', icon: '✕', text: 'OFFLINE' };
    default:
      return { key: 'unknown', icon: '◇', text: 'unknown' };
  }
}

export function formatTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

export function freshnessText(bot: BestiaryBot, generatedAt: string): string {
  if (isPublicBot(bot)) {
    if (bot.freshness === 'stale') return 'STALE';
    if (bot.freshness === 'offline') return 'OFFLINE';
    return bot.freshness;
  }
  const received = bot.received_at ? Date.parse(bot.received_at) : NaN;
  const now = Date.parse(generatedAt);
  if (!Number.isFinite(received) || !Number.isFinite(now)) return 'OFFLINE · never seen';
  const minutes = Math.max(0, Math.floor((now - received) / 60_000));
  const ago =
    minutes < 1 ? 'seen just now'
    : minutes < 60 ? `seen ${minutes}m ago`
    : minutes < 1440 ? `seen ${Math.floor(minutes / 60)}h ago`
    : `seen ${Math.floor(minutes / 1440)}d ago`;
  if (bot.freshness === 'stale') return `STALE · ${ago}`;
  if (bot.freshness === 'offline') return `OFFLINE · ${ago}`;
  if (bot.freshness === 'aging') return `aging · ${ago}`;
  return ago;
}

/** Accept only links in the form constructed by the server. */
export function safePrUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const match = /^https:\/\/github\.com\/ManintheCrowds\/([A-Za-z0-9._-]+)\/pull\/[1-9][0-9]{0,6}$/.exec(url);
  if (!match || match[1] === '.' || match[1].includes('..')) return null;
  return url;
}

export function safeClarificationUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  return /^\/admin\/clarification-queue#[A-Za-z0-9-]+$/.test(url) ? url : null;
}

export type BestiaryFilters = {
  lane: string;
  status: string;
  has_pending_approvals: string;
  visibility: string;
};

export const EMPTY_FILTERS: BestiaryFilters = {
  lane: '',
  status: '',
  has_pending_approvals: '',
  visibility: '',
};

export const BESTIARY_PAGE_SIZE = 24;

export function buildListUrl(filters: BestiaryFilters, cursor: string | null = null): string {
  const params = new URLSearchParams();
  (Object.keys(EMPTY_FILTERS) as (keyof BestiaryFilters)[]).forEach((key) => {
    if (filters[key]) params.set(key, filters[key]);
  });
  params.set('limit', String(BESTIARY_PAGE_SIZE));
  if (cursor) params.set('cursor', cursor);
  return `/api/bots?${params.toString()}`;
}

export function buildDetailUrl(id: string, isPublic: boolean): string {
  return `/api/bots/${encodeURIComponent(id)}${isPublic ? '?visibility=public' : ''}`;
}

export function missingText(bot: BotEntry, field: string): string {
  const reason = bot.source_missing_fields?.[field] ?? bot.source_missing ?? 'not_reported';
  switch (reason) {
    case 'no_profile_record':
      return 'No profile recorded';
    case 'no_status_record':
      return 'No team status recorded';
    case 'stored_record_invalid':
      return 'Stored record invalid';
    default:
      return 'Not reported';
  }
}
