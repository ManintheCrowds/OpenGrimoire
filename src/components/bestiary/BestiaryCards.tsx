'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import type { BotEntry } from '@/lib/bots/view';
import { BestiarySprite, LaneSigil } from './BestiarySprite';
import {
  formatTime,
  freshnessText,
  isPublicBot,
  laneLabel,
  missingText,
  resolveSigil,
  safeClarificationUrl,
  safePrUrl,
  statusPresentation,
  type BestiaryBot,
} from './bestiaryLogic';

export type BestiaryHistory =
  | {
      type: 'profile';
      seq: number;
      received_at: string;
      lane: string | null;
      visibility: string;
      provenance: string | null;
      source_missing: string | null;
    }
  | {
      type: 'status';
      seq: number;
      received_at: string;
      state: string | null;
      needs_andre: boolean;
    };

export function ProvenanceBanner({ bot }: { bot: BestiaryBot }) {
  if (bot.provenance === 'seed') return <span className="bestiary-card-banner">SEED · NOT LIVE</span>;
  if (bot.provenance === 'synthetic') return <span className="bestiary-card-banner">SYNTHETIC · NOT LIVE</span>;
  return null;
}

function StatusPill({ bot }: { bot: BestiaryBot }) {
  const s = statusPresentation(bot);
  return (
    <span className="bestiary-pill" data-status={s.key}>
      <span aria-hidden="true">{s.icon}</span> {s.text}
    </span>
  );
}

function NeedsAndre() {
  return (
    <span className="bestiary-needs">
      <span aria-hidden="true">▲</span> Needs Andre
    </span>
  );
}

export function BestiaryCard({
  bot,
  generatedAt,
  animate,
  onOpen,
  onHover,
  onFocusChange,
}: {
  bot: BestiaryBot;
  generatedAt: string;
  animate: boolean;
  onOpen: (bot: BestiaryBot, trigger: HTMLButtonElement) => void;
  onHover: (id: string | null) => void;
  onFocusChange: (id: string | null) => void;
}) {
  const full = isPublicBot(bot) ? null : bot;
  const pending = full?.pending_approvals?.length ?? 0;
  return (
    <button
      type="button"
      className="bestiary-card"
      data-testid={`bestiary-card-${bot.bot_id}`}
      aria-haspopup="dialog"
      onClick={(event) => onOpen(bot, event.currentTarget)}
      onMouseEnter={() => onHover(bot.bot_id)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onFocusChange(bot.bot_id)}
      onBlur={() => onFocusChange(null)}
    >
      <ProvenanceBanner bot={bot} />
      <span className="bestiary-card-main">
        <BestiarySprite bot={bot} size={64} animate={animate} />
        <span className="bestiary-card-info">
          <span className="bestiary-card-name">{bot.name}</span>
          <span className="bestiary-lane">
            <LaneSigil sigil={resolveSigil(bot.lane)} size={18} />
            <span>{laneLabel(bot.lane)}</span>
          </span>
          <span className="bestiary-badges">
            <StatusPill bot={bot} />
            <span className="bestiary-freshness" data-freshness={bot.freshness}>
              {freshnessText(bot, generatedAt)}
            </span>
          </span>
        </span>
      </span>
      {full?.current_work ? <span className="bestiary-work">{full.current_work}</span> : null}
      {full && (full.needs_andre || pending > 0) ? (
        <span className="bestiary-badges">
          {full.needs_andre ? <NeedsAndre /> : null}
          {pending > 0 ? <span className="bestiary-pending">⚑ {pending} pending</span> : null}
        </span>
      ) : null}
    </button>
  );
}

function PrLink({ url, children }: { url: unknown; children: ReactNode }) {
  const safe = safePrUrl(url);
  if (!safe) return <span>{children}</span>;
  return (
    <a href={safe} target="_blank" rel="noopener noreferrer">
      {children}
      <span className="bestiary-sr"> (opens in a new tab)</span>
    </a>
  );
}

function Target({
  target,
}: {
  target:
    | { type: 'github_pr'; repo: string; number: number; url?: string }
    | { type: 'clarification'; id: string; url?: string }
    | { type: 'none' };
}) {
  if (target.type === 'github_pr') {
    return (
      <PrLink url={target.url}>
        {target.repo} #{target.number}
      </PrLink>
    );
  }
  if (target.type === 'clarification') {
    const safe = safeClarificationUrl(target.url);
    return safe ? <a href={safe}>Open clarification</a> : <span>Clarification</span>;
  }
  return null;
}

function Empty({ children = 'None reported' }: { children?: ReactNode }) {
  return <p className="bestiary-muted">{children}</p>;
}

function Time({ value }: { value: string | null | undefined }) {
  const text = formatTime(value);
  if (!text || !value) return <span>Not reported</span>;
  return <time dateTime={value}>{text}</time>;
}

function FullDetails({
  bot,
  history,
  onSelect,
}: {
  bot: BotEntry;
  history: BestiaryHistory[];
  onSelect: (id: string) => void;
}) {
  const synthetic = bot.provenance === 'synthetic';
  return (
    <>
      <section className="bestiary-section">
        <h3>Latest team status</h3>
        <div className={synthetic ? 'bestiary-untrusted' : undefined}>
          {synthetic ? (
            <p className="bestiary-untrusted-label" role="note">
              UNTRUSTED · reported by bot
            </p>
          ) : null}
          <dl className="bestiary-dl">
            <dt>Team state</dt>
            <dd>{bot.team_state ?? missingText(bot, 'team_state')}</dd>
            <dt>Task</dt>
            <dd>{bot.task ?? missingText(bot, 'task')}</dd>
            <dt>Blocker</dt>
            <dd>
              {bot.blocker ??
                (bot.team_state !== null && !bot.source_missing_fields?.blocker ? 'None' : missingText(bot, 'blocker'))}
            </dd>
            <dt>Waiting on Andre</dt>
            <dd>
              {bot.waiting_on_andre
                ? bot.waiting_on_andre.flag
                  ? bot.waiting_on_andre.ask ?? 'Yes'
                  : 'No'
                : missingText(bot, 'waiting_on_andre')}
            </dd>
            <dt>Status received</dt>
            <dd>{bot.team_received_at ? <Time value={bot.team_received_at} /> : missingText(bot, 'team_received_at')}</dd>
            <dt>Current work</dt>
            <dd>{bot.current_work ?? missingText(bot, 'current_work')}</dd>
          </dl>
        </div>
      </section>

      <section className="bestiary-section bestiary-advisory">
        <h3>Pending approvals</h3>
        <p className="bestiary-muted bestiary-mono">ADVISORY · Andre decides</p>
        {bot.pending_approvals && bot.pending_approvals.length > 0 ? (
          <ul className="bestiary-list">
            {bot.pending_approvals.map((approval) => (
              <li key={approval.id}>
                <span className="bestiary-item-title">{approval.summary}</span>
                <span className="bestiary-meta">
                  {approval.kind.replace(/_/g, ' ')} · <Time value={approval.created_at} />
                </span>
                <Target target={approval.target} />
              </li>
            ))}
          </ul>
        ) : (
          <Empty>{bot.pending_approvals === null ? missingText(bot, 'pending_approvals') : 'No pending approvals'}</Empty>
        )}
      </section>

      <section className="bestiary-section">
        <h3>Open pull requests</h3>
        {bot.open_prs && bot.open_prs.length > 0 ? (
          <ul className="bestiary-list">
            {bot.open_prs.map((pr, index) => (
              <li key={`${pr.repo}-${pr.number}-${index}`}>
                <PrLink url={pr.url}>
                  {pr.repo} #{pr.number}
                </PrLink>
                <span className="bestiary-meta">
                  {pr.draft ? 'Draft · ' : ''}CI: {pr.ci_state}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>{bot.open_prs === null ? missingText(bot, 'open_prs') : 'No open pull requests'}</Empty>
        )}
      </section>

      <section className="bestiary-section">
        <h3>Routines and skills</h3>
        <dl className="bestiary-dl">
          <dt>Active routines</dt>
          <dd>{bot.active_routines_count ?? missingText(bot, 'active_routines_count')}</dd>
          <dt>Skills</dt>
          <dd>
            {bot.skills && bot.skills.length > 0 ? (
              <span className="bestiary-badges">
                {bot.skills.map((skill, index) => (
                  <span className="bestiary-chip" key={`${skill}-${index}`}>
                    {skill}
                  </span>
                ))}
              </span>
            ) : bot.skills === null ? (
              missingText(bot, 'skills')
            ) : (
              'None'
            )}
          </dd>
          {bot.usage_hint ? (
            <>
              <dt>Usage</dt>
              <dd>
                {[
                  bot.usage_hint.tier ? `${bot.usage_hint.tier} tier` : null,
                  bot.usage_hint.runs_24h !== undefined ? `${bot.usage_hint.runs_24h} runs in 24h` : null,
                ]
                  .filter(Boolean)
                  .join(' · ') || 'Not reported'}
              </dd>
            </>
          ) : null}
        </dl>
      </section>

      <section className="bestiary-section">
        <h3>Recent trophies</h3>
        {bot.recent_trophies && bot.recent_trophies.length > 0 ? (
          <ul className="bestiary-list">
            {bot.recent_trophies.map((trophy, index) => (
              <li key={index}>
                <span className="bestiary-item-title">{trophy.label}</span>
                <span className="bestiary-meta">
                  <Time value={trophy.completed_at} />
                </span>
                <Target target={trophy.ref} />
              </li>
            ))}
          </ul>
        ) : (
          <Empty>{bot.recent_trophies === null ? missingText(bot, 'recent_trophies') : 'No trophies'}</Empty>
        )}
      </section>

      <section className="bestiary-section">
        <h3>Handoff targets</h3>
        <p className="bestiary-muted">Declared, not observed.</p>
        {bot.handoff_targets && bot.handoff_targets.length > 0 ? (
          <span className="bestiary-badges">
            {bot.handoff_targets.map((target, index) => (
              <button type="button" className="bestiary-button bestiary-button-small" key={`${target}-${index}`} onClick={() => onSelect(target)}>
                {target}
              </button>
            ))}
          </span>
        ) : (
          <Empty>{bot.handoff_targets === null ? missingText(bot, 'handoff_targets') : 'None'}</Empty>
        )}
      </section>

      <section className="bestiary-section">
        <h3>History</h3>
        {history.length > 0 ? (
          <ol className="bestiary-list bestiary-history">
            {history.map((item, index) => (
              <li key={`${item.type}-${item.seq}-${index}`}>
                <span>
                  {item.type === 'profile'
                    ? `Profile · ${item.lane ? laneLabel(item.lane) : 'invalid record'}`
                    : `Status · ${item.state ?? 'unknown'}${item.needs_andre ? ' · Needs Andre' : ''}`}
                </span>
                <span className="bestiary-meta">
                  <Time value={item.received_at} />
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <Empty>No history</Empty>
        )}
      </section>

      <p className="bestiary-muted bestiary-mono">Profile reported by shared key.</p>
    </>
  );
}

export function FolioDrawer({
  bot,
  history,
  generatedAt,
  loading,
  error,
  reducedMotion,
  onClose,
  onSelect,
}: {
  bot: BestiaryBot;
  history: BestiaryHistory[];
  generatedAt: string;
  loading: boolean;
  error: string | null;
  reducedMotion: boolean;
  onClose: () => void;
  onSelect: (id: string) => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.getClientRects().length > 0);
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialogRef.current.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialogRef.current.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="bestiary-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="bestiary-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bestiary-folio-title"
        data-testid="bestiary-drawer"
      >
        <div className="bestiary-drawer-top">
          <span className="bestiary-mono bestiary-muted">FOLIO · READ-ONLY</span>
          <button ref={closeRef} type="button" className="bestiary-button" onClick={onClose}>
            Close folio
          </button>
        </div>
        <ProvenanceBanner bot={bot} />
        <div className="bestiary-folio-header">
          <BestiarySprite bot={bot} size={128} animate={!reducedMotion} />
          <div className="bestiary-folio-title">
            <h2 id="bestiary-folio-title">{bot.name}</h2>
            <p className="bestiary-lane">
              <LaneSigil sigil={resolveSigil(bot.lane)} size={20} />
              <span>{laneLabel(bot.lane)}</span>
            </p>
            <p className="bestiary-mono bestiary-muted">{bot.bot_id}</p>
            <div className="bestiary-badges">
              <StatusPill bot={bot} />
              <span className="bestiary-freshness" data-freshness={bot.freshness}>
                {freshnessText(bot, generatedAt)}
              </span>
              {!isPublicBot(bot) && bot.needs_andre ? <NeedsAndre /> : null}
            </div>
            <p className="bestiary-muted">Visibility: {bot.visibility}</p>
          </div>
        </div>
        <div aria-live="polite">
          {loading ? <p className="bestiary-muted">Loading folio…</p> : null}
          {error ? (
            <p className="bestiary-error" role="alert">
              Could not load folio: {error}
            </p>
          ) : null}
        </div>
        {isPublicBot(bot) ? (
          <p className="bestiary-muted bestiary-section">
            Public projection. Team status details, approvals, and other internal profile fields are hidden.
          </p>
        ) : loading || error ? null : (
          <FullDetails bot={bot} history={history} onSelect={onSelect} />
        )}
      </div>
    </div>
  );
}
