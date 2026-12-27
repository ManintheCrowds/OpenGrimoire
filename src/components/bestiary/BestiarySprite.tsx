'use client';

import type { ReactNode } from 'react';
import { AgentSprite } from '@/components/agent-sprite/AgentSprite';
import { spritePresentation, type BestiaryBot, type SigilId } from './bestiaryLogic';

/** Local geometric lane sigils. Six lane marks plus a generic fallback. */
const SIGIL_SHAPES: Record<SigilId, ReactNode> = {
  builder: (
    <>
      <path d="M12 3 21 8v8l-9 5-9-5V8Z" />
      <path d="M3 8l9 5 9-5M12 13v8" />
    </>
  ),
  scout: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m15.5 8.5-2 5-5 2 2-5Z" />
    </>
  ),
  security: (
    <>
      <path d="M12 3 20 6v6c0 4.5-3.4 7.6-8 9-4.6-1.4-8-4.5-8-9V6Z" />
      <path d="M12 7v10M8 11h8" />
    </>
  ),
  creative: (
    <>
      <path d="M12 2.5 14.6 9.4 21.5 12l-6.9 2.6L12 21.5l-2.6-6.9L2.5 12l6.9-2.6Z" />
      <circle cx="12" cy="12" r="1.5" />
    </>
  ),
  ops: (
    <>
      <circle cx="12" cy="12" r="6" />
      <circle cx="12" cy="12" r="2" />
      <path d="M12 2v4M12 18v4M2 12h4M18 12h4M5 5l2.8 2.8M16.2 16.2 19 19M19 5l-2.8 2.8M7.8 16.2 5 19" />
    </>
  ),
  research: (
    <>
      <path d="M12 3 22 20H2Z" />
      <circle cx="12" cy="14" r="3.5" />
    </>
  ),
  fallback: (
    <>
      <circle cx="12" cy="12" r="9" strokeDasharray="3 3" />
      <path d="m12 8 4 4-4 4-4-4Z" />
    </>
  ),
};

export function LaneSigil({ sigil, size = 20 }: { sigil: SigilId; size?: number }) {
  const resolved: SigilId = Object.prototype.hasOwnProperty.call(SIGIL_SHAPES, sigil) ? sigil : 'fallback';
  return (
    <svg
      className="bestiary-sigil"
      data-sigil={resolved}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {SIGIL_SHAPES[resolved]}
    </svg>
  );
}

export function BestiaryLaneBadge({ bot, size = 64 }: { bot: BestiaryBot; size?: 64 | 128 }) {
  return (
    <span className="bestiary-stage-lane">
      <LaneSigil sigil={spritePresentation(bot).laneSigil} size={size === 128 ? 28 : 20} />
    </span>
  );
}

export function BestiarySprite({
  bot,
  size,
  animate,
}: {
  bot: BestiaryBot;
  size: 64 | 128;
  animate: boolean;
}) {
  const view = spritePresentation(bot);
  const frozen = !animate || view.frozen;
  return (
    <span
      className="bestiary-visual"
      data-size={size}
      data-faded={bot.effective_status === 'stale' || bot.effective_status === 'offline' ? '' : undefined}
    >
      <span
        className="bestiary-stage"
        data-aura={view.unknown ? 'unknown' : view.state}
        {...(frozen ? { 'data-static': '' } : {})}
      >
        {view.kind === 'sprite' ? (
          <AgentSprite state={view.state} size={size} static={frozen} label={view.unknown ? 'unknown' : null} className="bestiary-agent" />
        ) : (
          <span className="bestiary-stage-sigil" role="img" aria-label={view.unknown ? 'unknown' : `${view.stageSigil} sigil`}>
            <LaneSigil sigil={view.stageSigil} size={size === 128 ? 88 : 44} />
          </span>
        )}
      </span>
      {view.unknown && view.kind === 'sigil' ? <span className="bestiary-unknown">unknown</span> : null}
    </span>
  );
}
