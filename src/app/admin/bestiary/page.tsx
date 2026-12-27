'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isOpenGrimoireAdminSessionUser } from '@/lib/opengrimoire-admin';
import { BestiaryCard, FolioDrawer, type BestiaryHistory } from '@/components/bestiary/BestiaryCards';
import {
  EMPTY_FILTERS,
  LANE_OPTIONS,
  STATUS_OPTIONS,
  buildDetailUrl,
  buildListUrl,
  isPublicBot,
  type BestiaryBot,
  type BestiaryFilters,
} from '@/components/bestiary/bestiaryLogic';
import '@/styles/grimoire-gold.css';

type ListData = {
  generated_at: string;
  summary: {
    total: number;
    active_now: number;
    needs_andre?: number;
    blocked: number;
    stale_or_offline: number;
    contains_non_live: boolean;
  };
  bots: BestiaryBot[];
  next_cursor: string | null;
};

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
  const [selected, setSelected] = useState<BestiaryBot | null>(null);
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

  useEffect(() => {
    if (auth !== 'operator') return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setData(null);
    (async () => {
      try {
        const res = await fetch(buildListUrl(filters, cursor), {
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
        if (!controller.signal.aborted) setData(body);
      } catch {
        if (!controller.signal.aborted) setError('request_failed');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [auth, filters, cursor, deny]);

  const selectedId = selected?.bot_id ?? null;
  const publicView = filters.visibility === 'public';

  useEffect(() => {
    if (auth !== 'operator' || selectedId === null) return;
    const controller = new AbortController();
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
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
          if (!controller.signal.aborted) setDetailError(message);
          return;
        }
        const body = (await res.json()) as DetailData;
        if (!controller.signal.aborted) setDetail(body);
      } catch {
        if (!controller.signal.aborted) setDetailError('request_failed');
      } finally {
        if (!controller.signal.aborted) setDetailLoading(false);
      }
    })();
    return () => controller.abort();
  }, [auth, selectedId, publicView, deny]);

  const closeDrawer = useCallback(() => {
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
      if (next.visibility === 'public') next.has_pending_approvals = '';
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

  const bots = data?.bots ?? [];
  const hasSeed = bots.some((bot) => bot.provenance === 'seed');
  const hasSynthetic = bots.some((bot) => bot.provenance === 'synthetic');
  const filtered = Object.keys(filters).some((key) => filters[key as keyof BestiaryFilters] !== '');
  const activeCard = hovered ?? focused;
  const folio = detail?.bot ?? selected;

  return (
    <section className="bestiary" data-theme="grimoire-gold" aria-labelledby="bestiary-title">
      <div className="bestiary-content" inert={selected !== null}>
        <header className="bestiary-header">
          <div>
            <h1 id="bestiary-title">The Bestiary</h1>
            <p className="bestiary-muted">Familiars of the grimoire, joined with their latest team status.</p>
          </div>
          <span className="bestiary-readonly">READ-ONLY</span>
        </header>

        {hasSeed || hasSynthetic ? (
          <div className="bestiary-banner" role="note" data-testid="bestiary-seed-banner">
            {hasSeed ? 'SEED DATA · NOT LIVE' : 'SYNTHETIC DATA · NOT LIVE'}
            {hasSeed && hasSynthetic ? ' · INCLUDES SYNTHETIC DATA' : ''}
          </div>
        ) : null}

        <div className="bestiary-summary" aria-live="polite">
          {data ? (
            <>
              <span>Familiars {data.summary.total}</span>
              <span>Active now {data.summary.active_now}</span>
              {data.summary.needs_andre !== undefined ? <span>Needs Andre {data.summary.needs_andre}</span> : null}
              <span>Blocked {data.summary.blocked}</span>
              <span>Stale/Offline {data.summary.stale_or_offline}</span>
              <span>{data.summary.contains_non_live ? (hasSeed ? '◇ SEED' : '▲ SYNTHETIC') : '● LIVE'}</span>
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

        {error ? (
          <p className="bestiary-error" role="alert">
            Could not load the Bestiary: {error}
          </p>
        ) : null}

        {data && bots.length === 0 ? (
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

        {bots.length > 0 && data ? (
          <ul className="bestiary-grid" aria-label="Familiars">
            {bots.map((bot) => (
              <li key={bot.bot_id}>
                <BestiaryCard
                  bot={bot}
                  generatedAt={data.generated_at}
                  animate={!reducedMotion && selected === null && activeCard === bot.bot_id}
                  onHover={setHovered}
                  onFocusChange={setFocused}
                  onOpen={(opened, trigger) => {
                    triggerRef.current = trigger;
                    setDetail(null);
                    setDetailError(null);
                    setDetailLoading(true);
                    setSelected(opened);
                  }}
                />
              </li>
            ))}
          </ul>
        ) : null}

        {data && (cursors.length > 1 || data.next_cursor) ? (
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
              disabled={!data.next_cursor}
              onClick={() => {
                const next = data.next_cursor;
                if (next) setCursors((previous) => [...previous, next]);
              }}
            >
              Next page
            </button>
          </nav>
        ) : null}
      </div>

      {selected && folio ? (
        <FolioDrawer
          bot={folio}
          history={detail && !isPublicBot(detail.bot) ? detail.history ?? [] : []}
          generatedAt={detail?.generated_at ?? data?.generated_at ?? ''}
          loading={detailLoading}
          error={detailError}
          reducedMotion={reducedMotion}
          onClose={closeDrawer}
          onSelect={(id) => {
            if (id === selected.bot_id) return;
            const known = bots.find((bot) => bot.bot_id === id);
            setDetail(null);
            setDetailError(null);
            setDetailLoading(true);
            setSelected(
              known ?? {
                schema_version: 1,
                projection: 'public',
                bot_id: id,
                name: id,
                lane: 'other',
                visibility: 'public',
                effective_status: 'offline',
                status_label: 'OFFLINE',
                freshness: 'offline',
                active_now: false,
                sprite_ref: 'sigil:fallback',
                sprite_fallback: true,
                sprite_state: 'standby',
                sprite_static: true,
                state_known: false,
                provenance: null,
              },
            );
          }}
        />
      ) : null}
    </section>
  );
}
