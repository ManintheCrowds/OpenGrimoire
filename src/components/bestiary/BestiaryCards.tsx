'use client';

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { BotDesignSpec } from '@/lib/bots/design-schema';
import type { BotEntry } from '@/lib/bots/view';
import { BestiaryLaneBadge, BestiarySprite, LaneSigil } from './BestiarySprite';
import { BuilderFolioVisual } from './BuilderFolioVisual';
import { type BuilderDetailMode } from './builderDetail';
import {
  botDesignSpec,
  folioDesignLabel,
  folioDesignLabelFromSpec,
  isFolioDetailBotEntry,
  resolveFolioDetail,
} from './folioDetailRegistry';
import { FolioDesignCustomizer } from './FolioDesignCustomizer';
import { BestiaryReplay } from './BestiaryReplay';
import {
  attentionDetails,
  cardFreshnessText,
  formatTime,
  type BestiaryFilters,
  type BestiaryTriage,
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

function NeedsOperator() {
  return (
    <span className="bestiary-needs">
      <span aria-hidden="true">▲</span> NEEDS OPERATOR
    </span>
  );
}

export function BestiaryCard({
  bot,
  generatedAt,
  animate,
  showProvenance = false,
  onOpen,
  onHover,
  onFocusChange,
}: {
  bot: BestiaryBot;
  generatedAt: string;
  animate: boolean;
  showProvenance?: boolean;
  onOpen: (bot: BestiaryBot, trigger: HTMLButtonElement) => void;
  onHover: (id: string | null) => void;
  onFocusChange: (id: string | null) => void;
}) {
  const full = isPublicBot(bot) ? null : bot;
  const pending = full?.pending_approvals?.length ?? 0;
  const attention = attentionDetails(bot, generatedAt);
  const freshness = cardFreshnessText(bot, generatedAt);
  const provenance =
    showProvenance && (bot.provenance === 'seed' || bot.provenance === 'synthetic')
      ? bot.provenance === 'seed' ? '◇ SEED' : '▲ SYNTHETIC'
      : null;
  const work =
    full?.current_work && !attention?.messages.some((m) => m.toLowerCase() === full.current_work?.trim().toLowerCase())
      ? full.current_work
      : null;
  return (
    <button
      type="button"
      className="bestiary-card"
      data-testid={'bestiary-card-' + bot.bot_id}
      data-attention={attention?.kind}
      aria-haspopup="dialog"
      onClick={(event) => onOpen(bot, event.currentTarget)}
      onMouseEnter={() => onHover(bot.bot_id)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onFocusChange(bot.bot_id)}
      onBlur={() => onFocusChange(null)}
    >
      <BestiaryLaneBadge bot={bot} />
      {provenance ? (
        <span className="bestiary-provenance-chip" title="Not live data">
          {provenance}
          <span className="bestiary-sr"> · not live</span>
        </span>
      ) : null}
      <span className="bestiary-freshness bestiary-card-freshness" data-freshness={bot.freshness}>
        {freshness}
      </span>
      <span className="bestiary-card-main">
        <BestiarySprite bot={bot} size={64} animate={animate} />
        <span className="bestiary-card-info">
          <span className="bestiary-card-name">{bot.name}</span>
          <span className="bestiary-lane">{laneLabel(bot.lane)}</span>
          <span className="bestiary-badges">
            <StatusPill bot={bot} />
          </span>
        </span>
      </span>
      {attention ? (
        <span className="bestiary-attention">
          {attention.messages.map((message, index) => (
            <span className="bestiary-attention-text" key={index}>
              {message}
            </span>
          ))}
          <span className="bestiary-attention-age">{attention.age}</span>
        </span>
      ) : null}
      {work ? <span className="bestiary-work">{work}</span> : null}
      {full && (full.needs_andre || pending > 0) ? (
        <span className="bestiary-badges">
          {full.needs_andre ? <NeedsOperator /> : null}
          {pending > 0 ? <span className="bestiary-pending">⚑ {pending} pending</span> : null}
        </span>
      ) : null}
    </button>
  );
}

export type BestiarySummary = {
  total: number;
  active_now: number;
  needs_andre?: number;
  blocked: number;
  stale_or_offline: number;
  contains_non_live: boolean;
};

export function BestiaryKpis({
  summary,
  filters,
  onSelect,
}: {
  summary: BestiarySummary;
  filters: BestiaryFilters;
  onSelect: (triage: BestiaryTriage) => void;
}) {
  const items: { key: BestiaryTriage; label: string; count: number }[] = [
    { key: '', label: 'Familiars', count: summary.total },
    { key: 'active_now', label: 'Active now', count: summary.active_now },
  ];
  if (summary.needs_andre !== undefined && filters.visibility !== 'public') {
    items.push({ key: 'needs_operator', label: 'Needs operator', count: summary.needs_andre });
  }
  items.push(
    { key: 'blocked', label: 'Blocked', count: summary.blocked },
    { key: 'stale_or_offline', label: 'Stale/Offline', count: summary.stale_or_offline },
  );
  return (
    <div className="bestiary-kpis" role="group" aria-label="Filter by summary">
      {items.map((item) => {
        const active = (filters.triage ?? '') === item.key && !(item.key === '' && filters.status);
        return (
          <button
            key={item.label}
            type="button"
            className="bestiary-kpi"
            aria-pressed={active}
            aria-controls="bestiary-results"
            onClick={() => onSelect(item.key)}
          >
            <span>{item.label}</span> <span className="bestiary-kpi-count">{item.count}</span>
          </button>
        );
      })}
    </div>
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
            {bot.blocker || bot.team_state === 'blocked' || bot.team_state === null ? (
              <>
                <dt>Blocker</dt>
                <dd>
                  {bot.blocker ??
                    (bot.team_state !== null && !bot.source_missing_fields?.blocker ? 'None' : missingText(bot, 'blocker'))}
                </dd>
              </>
            ) : null}
            <dt>Waiting on operator</dt>
            <dd>
              {bot.waiting_on_andre
                ? bot.waiting_on_andre.flag
                  ? bot.waiting_on_andre.ask ?? 'Yes'
                  : 'No'
                : missingText(bot, 'waiting_on_andre')}
            </dd>
            <dt>Status received</dt>
            <dd>{bot.team_received_at ? <Time value={bot.team_received_at} /> : missingText(bot, 'team_received_at')}</dd>
            {bot.current_work && bot.task && bot.current_work.trim().toLowerCase() === bot.task.trim().toLowerCase() ? null : (
              <>
                <dt>Current work</dt>
                <dd>{bot.current_work ?? missingText(bot, 'current_work')}</dd>
              </>
            )}
          </dl>
        </div>
      </section>

      <section className="bestiary-section bestiary-advisory">
        <h3>Pending approvals</h3>
        <p className="bestiary-muted bestiary-mono">ADVISORY · Operator decides</p>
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
                    : `Status · ${item.state ?? 'unknown'}${item.needs_andre ? ' · NEEDS OPERATOR' : ''}`}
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
        <BestiaryReplay key={bot.bot_id} botId={bot.bot_id} />
      </section>

      <p className="bestiary-muted bestiary-mono">Profile reported by shared key.</p>
    </>
  );
}

export function FolioDrawer({
  bot,
  pendingId,
  history,
  generatedAt,
  loading,
  error,
  reducedMotion,
  onClose,
  onSelect,
  onRetry,
  canWriteDesign = false,
  onDesignSaved,
}: {
  bot: BestiaryBot | null;
  pendingId?: string;
  history: BestiaryHistory[];
  generatedAt: string;
  loading: boolean;
  error: string | null;
  reducedMotion: boolean;
  onClose: () => void;
  onSelect: (id: string) => void;
  onRetry?: () => void;
  canWriteDesign?: boolean;
  onDesignSaved?: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [visualMode, setVisualMode] = useState<BuilderDetailMode>('pixel');
  const [previewSpec, setPreviewSpec] = useState<BotDesignSpec | null>(null);
  const resolvedSpec = bot ? previewSpec ?? botDesignSpec(bot) : null;
  const viewBot = bot && previewSpec && !isPublicBot(bot) ? { ...bot, design_spec: previewSpec } : bot;
  const folioDetail = viewBot ? resolveFolioDetail(viewBot) : null;
  const builderDetail = Boolean(folioDetail);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    setVisualMode('pixel');
    setPreviewSpec(null);
  }, [bot?.bot_id]);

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
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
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
          <span className="bestiary-mono bestiary-muted">{canWriteDesign ? 'FOLIO' : 'FOLIO · READ-ONLY'}</span>
          <button ref={closeRef} type="button" className="bestiary-button" onClick={onClose}>
            Close folio
          </button>
        </div>
        {bot ? (
          <>
            <ProvenanceBanner bot={bot} />
            <div className="bestiary-folio-header">
              <BestiarySprite
                bot={bot}
                size={128}
                animate={!reducedMotion && !(builderDetail && visualMode !== 'pixel')}
              />
              <div className="bestiary-folio-title">
                <h2 id="bestiary-folio-title">{bot.name}</h2>
                <p className="bestiary-lane">
                  <LaneSigil sigil={resolveSigil(bot.lane)} size={20} />
                  <span>{laneLabel(bot.lane)}</span>
                </p>
                <p className="bestiary-mono bestiary-muted">{bot.bot_id}</p>
                {folioDetail && isFolioDetailBotEntry(folioDetail) ? (
                  <>
                    <p
                      className="bestiary-design-pill"
                      data-testid="folio-design-pill"
                      style={{ '--folio-accent': resolvedSpec?.palette.accent ?? folioDetail.accentHex } as CSSProperties}
                    >
                      {resolvedSpec ? folioDesignLabelFromSpec(resolvedSpec, folioDetail) : folioDesignLabel(folioDetail)}
                    </p>
                    <p className="bestiary-muted bestiary-design-bio">
                      {resolvedSpec?.lore?.visualNote ?? folioDetail.subtitle}
                    </p>
                  </>
                ) : null}
                <div className="bestiary-badges bestiary-folio-badges">
                  <StatusPill bot={bot} />
                  {!isPublicBot(bot) && bot.needs_andre ? <NeedsOperator /> : null}
                </div>
                <p className="bestiary-muted bestiary-folio-meta">
                  <span>Visibility: {bot.visibility}</span>
                  {cardFreshnessText(bot, generatedAt) ? (
                    <span className="bestiary-freshness" data-freshness={bot.freshness}>
                      {cardFreshnessText(bot, generatedAt)}
                    </span>
                  ) : null}
                </p>
              </div>
              <BestiaryLaneBadge bot={bot} size={128} />
            </div>
            {folioDetail ? (
              <BuilderFolioVisual
                bot={bot}
                detail={folioDetail}
                reducedMotion={reducedMotion}
                mode={visualMode}
                onModeChange={setVisualMode}
                designSpec={resolvedSpec}
              />
            ) : null}
            {resolvedSpec && !isPublicBot(bot) ? (
              <FolioDesignCustomizer
                botId={bot.bot_id}
                spec={resolvedSpec}
                canWrite={canWriteDesign}
                onPreview={setPreviewSpec}
                onSaved={() => {
                  setPreviewSpec(null);
                  onDesignSaved?.();
                }}
              />
            ) : null}
          </>
        ) : (
          <div className="bestiary-folio-placeholder" aria-busy={loading}>
            <h2 id="bestiary-folio-title">{error ? 'Folio unavailable' : 'Loading folio…'}</h2>
            {pendingId ? <p className="bestiary-mono bestiary-muted">{pendingId}</p> : null}
          </div>
        )}
        <div aria-live="polite">
          {loading && bot ? <p className="bestiary-muted">Loading folio…</p> : null}
          {loading && !bot ? (
            <p className="bestiary-muted" role="status">
              Fetching the linked familiar…
            </p>
          ) : null}
          {error ? (
            <div className="bestiary-error" role="alert">
              <span>Could not load folio: {error}</span>
              {onRetry ? (
                <button type="button" className="bestiary-button" onClick={onRetry}>
                  Retry
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        {!bot ? null : isPublicBot(bot) ? (
          <section className="bestiary-section">
            <p className="bestiary-muted">
              Public projection. Team status details, approvals, and other internal profile fields are hidden.
            </p>
            <BestiaryReplay key={bot.bot_id} botId={bot.bot_id} isPublic />
          </section>
        ) : loading || error ? null : (
          <FullDetails bot={bot} history={history} onSelect={onSelect} />
        )}
      </div>
    </div>
  );
}
