'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isOpenGrimoireAdminSessionUser } from '@/lib/opengrimoire-admin';
import {
  BestiaryCard,
  BestiaryKpis,
  FolioDrawer,
  type BestiaryHistory,
  type BestiarySummary,
} from '@/components/bestiary/BestiaryCards';
import { BestiaryDigest } from '@/components/bestiary/BestiaryDigest';
import { startVisiblePolling } from '@/components/bestiary/bestiaryPolling';
import {
  EMPTY_FILTERS,
  LANE_OPTIONS,
  STATUS_OPTIONS,
  buildDetailUrl,
  buildListUrl,
  formatTime,
  isPublicBot,
  selectTriage,
  type BestiaryBot,
  type BestiaryFilters,
} from '@/components/bestiary/bestiaryLogic';
import '@/styles/grimoire-gold.css';

type ListData = {
  generated_at: string;
  projection?: 'public';
  summary: BestiarySummary;
  kpi_summary?: BestiarySummary;
  provenance_counts?: { live: number; seed: number; synthetic: number };
  bots: BestiaryBot[];
  next_cursor: string | null;
};

type Selection = { id: string; bot: BestiaryBot | null };

type DetailData = {
  generated_at: string;
  bot: BestiaryBot;
  history?: BestiaryHistory[];
};

async function errorClass(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === 'string' && /^[a-z_]{1,40}$/.test(body.error)) return body.error;
  } catch {
    /* use the fixed fallback */
  }
  return `http_${response.status}`;
}

export default function AdminBestiaryPage() {
  const router = useRouter();
  const [auth, setAuth] = useState<'loading' | 'operator' | 'denied'>('loading');
  const [filters, setFilters] = useState<BestiaryFilters>(EMPTY_FILTERS);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [data, setData] = useState<ListData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [detailRetry, setDetailRetry] = useState(0);
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);
  const listBusy = useRef(false);
  const [detail, setDetail] = useState<DetailData | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [reducedMotion, setReducedMotion] = useState(true);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const deny = useCallback(() => {
    setAuth('denied');
    setData(null);
    setSelected(null);
    setDetail(null);
    router.replace('/login');
  }, [router]);

  useEffect(() => {
    let cancelled = false;
    const checkAuth = async () => {
      try {
        const res = await fetch('/api/auth/session', { credentials: 'include', cache: 'no-store' });
        if (!res.ok) {
          if (!cancelled) deny();
          return;
        }
        const session = (await res.json()) as { authenticated?: boolean; user?: { id: string } };
        if (cancelled) return;
        if (!session.authenticated || !isOpenGrimoireAdminSessionUser(session.user)) {
          deny();
          return;
        }
        setAuth('operator');
      } catch {
        if (!cancelled) deny();
      }
    };
    void checkAuth();
    return () => {
      cancelled = true;
    };
  }, [deny]);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      setReducedMotion(false);
      return;
    }
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  const cursor = cursors[cursors.length - 1] ?? null;
  const listUrl = buildListUrl(filters, cursor);
  const selectedId = selected?.id ?? null;
  const publicView = filters.visibility === 'public';

  useEffect(() => {
    if (auth !== 'operator') return;
    const controller = new AbortController();
    listBusy.current = true;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const res = await fetch(listUrl, {
          credentials: 'include',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (res.status === 401 || res.status === 403) {
          deny();
          return;
        }
        if (!res.ok) {
          const message = await errorClass(res);
          if (!controller.signal.aborted) setError(message);
          return;
        }
        const body = (await res.json()) as ListData;
        if (!controller.signal.aborted) {
          setData(body);
          setLoadedQuery(listUrl);
        }
      } catch {
        if (!controller.signal.aborted) setError('request_failed');
      } finally {
        if (!controller.signal.aborted) {
          listBusy.current = false;
          setLoading(false);
        }
      }
    })();
    return () => {
      controller.abort();
      listBusy.current = false;
    };
  }, [auth, listUrl, refresh, deny]);

  useEffect(() => {
    if (auth !== 'operator') return;
    return startVisiblePolling(() => {
      if (!listBusy.current) setRefresh((value) => value + 1);
    });
  }, [auth]);

  const detailKey = selectedId === null ? null : selectedId + ':' + (publicView ? 'public' : 'operator');
  const previousDetailKey = useRef<string | null>(null);

  useEffect(() => {
    if (auth !== 'operator' || selectedId === null) {
      previousDetailKey.current = null;
      return;
    }
    const controller = new AbortController();
    const background = previousDetailKey.current === detailKey;
    if (!background) {
      setDetail(null);
      setDetailError(null);
      setDetailLoading(true);
    }
    (async () => {
      try {
        const res = await fetch(buildDetailUrl(selectedId, publicView), {
          credentials: 'include',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (res.status === 401 || res.status === 403) {
          deny();
          return;
        }
        if (!res.ok) {
          const message = await errorClass(res);
          if (!controller.signal.aborted) {
            // A folio that is no longer available must not keep showing its previous contents.
            if (res.status === 404) setDetail(null);
            if (!background || res.status === 404) setDetailError(message);
            if (res.status === 404) setSelected((current) => (current ? { id: current.id, bot: null } : null));
          }
          return;
        }
        const body = (await res.json()) as DetailData;
        if (!controller.signal.aborted) {
          previousDetailKey.current = detailKey;
          setDetail(body);
          setDetailError(null);
        }
      } catch {
        if (!controller.signal.aborted && !background) setDetailError('request_failed');
      } finally {
        if (!controller.signal.aborted) setDetailLoading(false);
      }
    })();
    return () => controller.abort();
  }, [auth, selectedId, publicView, detailKey, refresh, detailRetry, deny]);

  const closeDrawer = useCallback(() => {
    previousDetailKey.current = null;
    setSelected(null);
    setDetail(null);
    setDetailError(null);
  }, []);

  const drawerOpen = selected !== null;
  const wasOpen = useRef(false);
  useEffect(() => {
    // Restore focus after the background content is no longer inert.
    if (wasOpen.current && !drawerOpen) {
      const trigger = triggerRef.current;
      if (trigger && trigger.isConnected) trigger.focus();
    }
    wasOpen.current = drawerOpen;
  }, [drawerOpen]);

  function changeFilter(key: keyof BestiaryFilters, value: string) {
    setFilters((previous) => {
      const next = { ...previous, [key]: value };
      if (next.visibility === 'public') {
        next.has_pending_approvals = '';
        if (next.triage === 'needs_operator') next.triage = '';
      }
      if (key === 'status') next.triage = '';
      return next;
    });
    setCursors([null]);
    setHovered(null);
    setFocused(null);
  }

  if (auth !== 'operator') {
    return (
      <section className="bestiary" data-theme="grimoire-gold">
        <p role="status">{auth === 'loading' ? 'Checking operator session…' : 'Operator session required.'}</p>
      </section>
    );
  }

  // Never retain operator-only data when the operator switches to the public projection.
  const visibleData = data && publicView && data.projection !== 'public' ? null : data;
  const bots = visibleData?.bots ?? [];
  const counts = visibleData?.provenance_counts;
  const hasSeed = counts ? counts.seed > 0 : bots.some((bot) => bot.provenance === 'seed');
  const hasSynthetic = counts ? counts.synthetic > 0 : bots.some((bot) => bot.provenance === 'synthetic');
  const hasLive = counts ? counts.live > 0 : bots.some((bot) => bot.provenance === 'live');
  const mixedProvenance = hasLive && (hasSeed || hasSynthetic);
  const filtered = Object.keys(filters).some((key) => Boolean(filters[key as keyof BestiaryFilters]));
  const activeCard = hovered ?? focused;
  const currentDetail =
    detail &&
    selected &&
    detail.bot.bot_id === selected.id &&
    (!publicView || isPublicBot(detail.bot))
      ? detail
      : null;
  const selectedBot = selected?.bot && (!publicView || isPublicBot(selected.bot)) ? selected.bot : null;
  const folio = currentDetail?.bot ?? selectedBot;
  const showingPrevious = visibleData !== null && loadedQuery !== listUrl;
  const kpiSummary = visibleData ? visibleData.kpi_summary ?? visibleData.summary : null;

  function reload() {
    setRefresh((value) => value + 1);
  }

  return (
    <section className="bestiary" data-theme="grimoire-gold" aria-labelledby="bestiary-title">
      <div className="bestiary-content" inert={selected !== null}>
        <header className="bestiary-header">
          <div>
            <h1 id="bestiary-title">The Bestiary</h1>
            <p className="bestiary-muted">Familiars of the grimoire, joined with their latest team status.</p>
          </div>
          <div className="bestiary-refresh">
            <span className="bestiary-muted bestiary-updated" data-testid="bestiary-last-updated">
              {visibleData ? (
                <>
                  Last updated <time dateTime={visibleData.generated_at}>{formatTime(visibleData.generated_at)}</time>
                </>
              ) : (
                'Not updated yet'
              )}
            </span>
            <button type="button" className="bestiary-button" onClick={reload} disabled={loading}>
              Refresh
            </button>
            <span className="bestiary-readonly">READ-ONLY</span>
          </div>
        </header>

        {hasSeed || hasSynthetic ? (
          <div className="bestiary-banner" role="note" data-testid="bestiary-seed-banner">
            {hasSeed ? 'SEED DATA · NOT LIVE' : 'SYNTHETIC DATA · NOT LIVE'}
            {hasSeed && hasSynthetic ? ' · INCLUDES SYNTHETIC DATA' : ''}
            {mixedProvenance ? ' · MIXED WITH LIVE DATA' : ''}
          </div>
        ) : null}

        <BestiaryDigest visibility={filters.visibility} refresh={refresh} onDenied={deny} />

        <div className="bestiary-summary">
          {visibleData && kpiSummary ? (
            <>
              <BestiaryKpis
                summary={kpiSummary}
                filters={filters}
                onSelect={(triage) => {
                  setFilters((previous) => selectTriage(previous, triage));
                  setCursors([null]);
                  setHovered(null);
                  setFocused(null);
                }}
              />
              <span>
                {visibleData.summary.contains_non_live ? (hasSeed ? '◇ SEED' : '▲ SYNTHETIC') : '● LIVE'}
              </span>
            </>
          ) : (
            <span>{loading ? 'Loading familiars…' : 'Bestiary'}</span>
          )}
        </div>

        <div className="bestiary-filters" role="group" aria-label="Filter familiars">
          <label>
            Lane
            <select value={filters.lane} onChange={(e) => changeFilter('lane', e.target.value)}>
              <option value="">All lanes</option>
              {LANE_OPTIONS.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Status
            <select value={filters.status} onChange={(e) => changeFilter('status', e.target.value)}>
              <option value="">All statuses</option>
              {STATUS_OPTIONS.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Pending approvals
            <select
              value={filters.has_pending_approvals}
              disabled={publicView}
              aria-describedby={publicView ? 'bestiary-public-note' : undefined}
              onChange={(e) => changeFilter('has_pending_approvals', e.target.value)}
            >
              <option value="">Any</option>
              <option value="true">Has pending approvals</option>
              <option value="false">No pending approvals</option>
            </select>
          </label>
          <label>
            Visibility
            <select value={filters.visibility} onChange={(e) => changeFilter('visibility', e.target.value)}>
              <option value="">All visibility</option>
              <option value="private">Private</option>
              <option value="public">Public projection</option>
            </select>
          </label>
          <button
            type="button"
            className="bestiary-button"
            disabled={!filtered}
            onClick={() => {
              setFilters(EMPTY_FILTERS);
              setCursors([null]);
            }}
          >
            Clear filters
          </button>
        </div>
        {publicView ? (
          <p id="bestiary-public-note" className="bestiary-muted bestiary-note">
            Showing the public projection. Internal details and approval filters are unavailable in this view.
          </p>
        ) : null}

        <div id="bestiary-results" aria-busy={loading}>
          <p className="bestiary-fetch-status bestiary-muted" role="status">
            {loading && visibleData ? 'Updating familiars…' : ''}
          </p>
          {error ? (
            <div className="bestiary-error" role="alert">
              <span>
                Could not load the Bestiary: {error}
                {visibleData ? '. Showing the last loaded results.' : ''}
              </span>
              <button type="button" className="bestiary-button" onClick={reload} disabled={loading}>
                Retry
              </button>
            </div>
          ) : null}

          {visibleData && bots.length === 0 ? (
            <div className="bestiary-empty">
              {filtered ? (
                <p>No familiars match these filters.</p>
              ) : (
                <p>
                  No familiars recorded yet. Profiles arrive through <code>POST /api/bots/heartbeat</code>.
                </p>
              )}
            </div>
          ) : null}

          {bots.length > 0 && visibleData ? (
            <ul className="bestiary-grid" aria-label="Familiars" data-updating={showingPrevious ? '' : undefined}>
              {bots.map((bot) => (
                <li key={bot.bot_id}>
                  <BestiaryCard
                    bot={bot}
                    generatedAt={visibleData.generated_at}
                    showProvenance={mixedProvenance}
                    animate={!reducedMotion && selected === null && activeCard === bot.bot_id}
                    onHover={setHovered}
                    onFocusChange={setFocused}
                    onOpen={(opened, trigger) => {
                      triggerRef.current = trigger;
                      previousDetailKey.current = null;
                      setDetail(null);
                      setDetailError(null);
                      setDetailLoading(true);
                      setSelected({ id: opened.bot_id, bot: opened });
                    }}
                  />
                </li>
              ))}
            </ul>
          ) : null}

          {error || cursors.length > 1 || visibleData?.next_cursor ? (
            <nav className="bestiary-pagination" aria-label="Bestiary pages">
              <button
                type="button"
                className="bestiary-button"
                disabled={cursors.length <= 1}
                onClick={() => setCursors((previous) => previous.slice(0, -1))}
              >
                Previous page
              </button>
              <span className="bestiary-mono">Page {cursors.length}</span>
              <button
                type="button"
                className="bestiary-button"
                disabled={!visibleData?.next_cursor || showingPrevious || loading}
                onClick={() => {
                  const next = visibleData?.next_cursor;
                  if (next) setCursors((previous) => [...previous, next]);
                }}
              >
                Next page
              </button>
            </nav>
          ) : null}
        </div>
      </div>

      {selected ? (
        <FolioDrawer
          bot={folio}
          pendingId={selected.id}
          history={currentDetail && !isPublicBot(currentDetail.bot) ? currentDetail.history ?? [] : []}
          generatedAt={currentDetail?.generated_at ?? visibleData?.generated_at ?? ''}
          loading={detailLoading}
          error={detailError}
          reducedMotion={reducedMotion}
          onClose={closeDrawer}
          onRetry={() => {
            previousDetailKey.current = null;
            setDetailRetry((value) => value + 1);
          }}
          onSelect={(id) => {
            if (id === selected.id) return;
            const known = bots.find((bot) => bot.bot_id === id);
            previousDetailKey.current = null;
            setDetail(null);
            setDetailError(null);
            setDetailLoading(true);
            setSelected({ id, bot: known ?? null });
          }}
          canWriteDesign={!publicView}
          onDesignSaved={() => {
            previousDetailKey.current = null;
            setDetailRetry((value) => value + 1);
            setRefresh((value) => value + 1);
          }}
        />
      ) : null}
    </section>
  );
}
