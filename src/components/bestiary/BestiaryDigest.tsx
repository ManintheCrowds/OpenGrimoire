'use client';

import { useEffect, useRef, useState } from 'react';
import {
  formatDigestTime,
  type Digest,
  type DigestCategory,
  type DigestItem,
} from '@/lib/bots/digest-format';
import { readBestiaryVisit, writeBestiaryVisit } from './bestiaryVisit';

type Selection = 'since' | '8h' | '24h' | '7d';

const OPTIONS: [Selection, string][] = [
  ['since', 'Since last visit'],
  ['8h', '8 hours'],
  ['24h', '1 day'],
  ['7d', '1 week'],
];

const GROUPS: [DigestCategory, string][] = [
  ['needs_operator', 'Needs Operator'],
  ['issues', 'Failures, blockers, and policy issues'],
  ['progress', 'Completed work and recoveries'],
  ['changes', 'Other recorded changes'],
];

const PREVIEW = 3;

type Visit = { start: string | null };

export function BestiaryDigest({
  visibility,
  refresh,
  onDenied,
}: {
  visibility: string;
  refresh: number;
  onDenied: () => void;
}) {
  const [selection, setSelection] = useState<Selection>('since');
  const [visit, setVisit] = useState<Visit | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [persistent, setPersistent] = useState(true);
  const [marked, setMarked] = useState(false);
  const [loaded, setLoaded] = useState<{ key: string; digest: Digest } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [expanded, setExpanded] = useState<Partial<Record<DigestCategory, boolean>>>({});
  const [open, setOpen] = useState(true);
  const initialized = useRef(false);
  const previousKey = useRef<string | null>(null);

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    const previous = readBestiaryVisit();
    setVisit({ start: previous });
    setSaved(previous);
  }, []);

  const projection = visibility === 'public' ? 'public' : 'private';
  const filter = visibility === 'public' || visibility === 'private' ? visibility : '';
  const key = visit ? [selection, selection === 'since' ? visit.start ?? 'first' : '', filter].join('|') : '';

  useEffect(() => {
    if (!visit) return;
    const controller = new AbortController();
    const background = previousKey.current === key;
    if (!background) {
      setLoaded(null);
      setError(null);
    }
    setLoading(true);

    const params = new URLSearchParams();
    if (selection === 'since' && visit.start) params.set('since', visit.start);
    else params.set('window', selection === 'since' ? '24h' : selection);
    if (filter) params.set('visibility', filter);

    async function load() {
      try {
        let response = await fetch('/api/bots/digest?' + params.toString(), {
          credentials: 'include',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        // A saved cursor ahead of the server clock is unusable; fall back to one day.
        if (response.status === 400 && selection === 'since' && visit?.start) {
          const body = (await response.clone().json().catch(() => null)) as { error?: string } | null;
          if (controller.signal.aborted) return;
          if (body?.error === 'invalid_timestamp') {
            setVisit({ start: null });
            setSaved(null);
            return;
          }
        }

        if (response.status === 401 || response.status === 403) {
          setLoaded(null);
          onDenied();
          return;
        }
        if (!response.ok) throw new Error('request_failed');
        const digest = (await response.json()) as Digest;
        if (controller.signal.aborted) return;
        if (
          digest.schema_version !== 1 ||
          !Array.isArray(digest.items) ||
          !digest.interval ||
          !digest.counts ||
          !digest.routine ||
          digest.projection !== (projection === 'public' ? 'public' : 'operator')
        ) {
          throw new Error('invalid_response');
        }

        previousKey.current = key;
        setLoaded({ key, digest });
        setError(null);

        // Establish a starting point for the next visit without changing this view.
        if (!visit?.start) {
          const stored = readBestiaryVisit();
          if (!stored || Date.parse(stored) > Date.parse(digest.generated_at)) {
            const ok = writeBestiaryVisit(digest.generated_at);
            setPersistent(ok);
            setSaved(digest.generated_at);
          }
        }
      } catch {
        if (!controller.signal.aborted) {
          setLoaded(null);
          previousKey.current = null;
          setError('Could not load the digest. Try again.');
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void load();
    return () => controller.abort();
  }, [visit, selection, filter, projection, key, refresh, retry, onDenied]);

  // Never render a response belonging to another interval or visibility projection.
  const digest = loaded && loaded.key === key ? loaded.digest : null;

  function markChecked() {
    if (!digest) return;
    const ok = writeBestiaryVisit(digest.generated_at);
    setPersistent(ok);
    setSaved(digest.generated_at);
    setMarked(true);
  }

  function renderItem(item: DigestItem) {
    return (
      <li key={item.id} className={'bestiary-digest-item bestiary-digest-' + item.category}>
        <div className="bestiary-digest-item-heading">
          <strong>{item.name}</strong>
          <span>{item.resolved ? 'Earlier: ' + item.title : item.title}</span>
        </div>
        <p>{item.cause}</p>
        <p className="bestiary-digest-meta bestiary-muted">
          <time dateTime={item.recorded_at}>{item.recorded_at_ct}</time>
          <span>{item.source === 'profile' ? 'Bot profile' : 'Team status'}</span>
          {item.provenance && item.provenance !== 'live' ? (
            <span>{item.provenance === 'seed' ? 'Seed data' : 'Synthetic data'}</span>
          ) : null}
          {item.carried_over ? <span>Still open from before this interval</span> : null}
          {item.resolved ? <span>No longer active or superseded</span> : null}
        </p>
      </li>
    );
  }

  return (
    <section className="bestiary-digest" aria-labelledby="bestiary-digest-title" data-testid="bestiary-digest">
      <div className="bestiary-digest-header">
        <div>
          <h2 id="bestiary-digest-title">Since you last checked</h2>
          <p className="bestiary-muted">
            {projection === 'public'
              ? 'Public changes across public familiars.'
              : filter === 'private'
                ? 'Recorded changes across private familiars.'
                : 'Recorded changes across all familiars.'}{' '}
            Other roster filters do not apply here.
          </p>
        </div>
        <button
          type="button"
          className="bestiary-button"
          aria-expanded={open}
          aria-controls="bestiary-digest-body"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? 'Hide digest' : 'Show digest'}
        </button>
      </div>

      <div id="bestiary-digest-body" hidden={!open} aria-busy={loading}>
        <div className="bestiary-digest-controls">
          <div className="bestiary-digest-intervals" role="group" aria-label="Digest interval">
            {OPTIONS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                className="bestiary-button"
                aria-pressed={selection === value}
                onClick={() => {
                  setSelection(value);
                  setExpanded({});
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <button type="button" className="bestiary-button" onClick={markChecked} disabled={!digest}>
            Mark checked now
          </button>
        </div>

        <div className="bestiary-digest-cursor bestiary-muted">
          <p role="status">
            {marked && saved
              ? 'Marked checked at ' + formatDigestTime(saved) + '. Your next visit starts there; this view stays as it is.'
              : visit && !visit.start
                ? 'First visit in this browser. Showing the last day.'
                : saved
                  ? 'Next visit starts from ' + formatDigestTime(saved) + '.'
                  : ''}
          </p>
          {!persistent ? (
            <p>Browser storage is unavailable. The visit cursor is kept only while this page remains open.</p>
          ) : null}
        </div>

        {loading && !digest ? <p role="status">Loading digest…</p> : null}
        {error ? (
          <div className="bestiary-error bestiary-digest-error" role="alert">
            <span>{error}</span>
            <button type="button" className="bestiary-button" onClick={() => setRetry((value) => value + 1)}>
              Retry digest
            </button>
          </div>
        ) : null}

        {digest ? (
          <>
            <dl className="bestiary-digest-clocks">
              <div>
                <dt>Elapsed human time</dt>
                <dd>
                  <strong>{digest.interval.elapsed}</strong>
                  <span>
                    <time dateTime={digest.interval.since}>{digest.interval.since_ct}</time>
                    {' → '}
                    <time dateTime={digest.interval.until}>{digest.interval.until_ct}</time>
                  </span>
                </dd>
              </div>
              <div>
                <dt>Recorded changes</dt>
                <dd>
                  <strong data-testid="bestiary-digest-count">
                    {digest.recorded_changes} recorded {digest.recorded_changes === 1 ? 'change' : 'changes'}
                  </strong>
                  <span>In the same interval</span>
                </dd>
              </div>
            </dl>

            {digest.interval.retention_gap ? (
              <p className="bestiary-digest-warning">
                This interval starts before the 90-day profile retention window. Older profile records are no longer available.
              </p>
            ) : null}

            {digest.items.length === 0 ? (
              <p className="bestiary-digest-empty">
                {digest.coverage.has_records
                  ? 'No recorded changes or open issues in this interval.'
                  : 'No records available for this digest yet.'}
              </p>
            ) : (
              <div className="bestiary-digest-groups">
                {GROUPS.map(([category, label]) => {
                  const items = digest.items.filter((item) => item.category === category);
                  if (items.length === 0) return null;
                  const all = expanded[category] === true;
                  const visible = all ? items : items.slice(0, PREVIEW);
                  return (
                    <section key={category} className="bestiary-digest-group" aria-labelledby={'bestiary-digest-' + category}>
                      <h3 id={'bestiary-digest-' + category}>
                        {label} <span className="bestiary-digest-group-count">({digest.counts[category]})</span>
                      </h3>
                      <ul>{visible.map(renderItem)}</ul>
                      {items.length > PREVIEW ? (
                        <button
                          type="button"
                          className="bestiary-button bestiary-button-small"
                          aria-expanded={all}
                          onClick={() => setExpanded((previous) => ({ ...previous, [category]: !all }))}
                        >
                          {all ? 'Show fewer' : 'Show ' + (items.length - PREVIEW) + ' more'}
                          <span className="bestiary-digest-sr"> in {label}</span>
                        </button>
                      ) : null}
                    </section>
                  );
                })}
              </div>
            )}

            {digest.truncated ? (
              <p className="bestiary-digest-warning">
                Showing the highest-priority {digest.items.length} entries. Choose a shorter interval to see fewer changes.
              </p>
            ) : null}

            <div className="bestiary-digest-routine bestiary-muted">
              <p data-testid="bestiary-digest-routine">
                Routine activity: {digest.routine.total}{' '}
                ({digest.routine.repeated_heartbeats} repeated{' '}
                {digest.routine.repeated_heartbeats === 1 ? 'heartbeat' : 'heartbeats'},{' '}
                {digest.routine.minor_updates} minor {digest.routine.minor_updates === 1 ? 'update' : 'updates'}).
              </p>
              <p>{digest.coverage.note}</p>
              {!digest.coverage.team_status_available ? <p>No team status records are available for this view.</p> : null}
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}
