'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { formatDigestTime } from '@/lib/bots/digest-format';
import type { Replay, ReplayItem } from '@/lib/bots/replay-format';

const WINDOWS = [
  ['24h', '1 day'],
  ['7d', '1 week'],
  ['30d', '30 days'],
  ['90d', '90 days'],
  ['180d', '180 days'],
  ['365d', '365 days'],
] as const;

const SOURCE_LABELS: Record<ReplayItem['source_type'], string> = {
  bot_profile: 'Bot profile',
  team_status: 'Team status',
  human_decision: 'Human decision',
  autoresearch: 'Autoresearch',
};

export function BestiaryReplay({
  botId,
  isPublic = false,
  visibility,
}: {
  botId?: string;
  isPublic?: boolean;
  visibility?: string;
}) {
  const uid = useId();
  const [windowValue, setWindowValue] = useState<string>('7d');
  const [scope, setScope] = useState<'bot' | 'workspace'>(botId ? 'bot' : 'workspace');
  const [retry, setRetry] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; data: Replay } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [index, setIndex] = useState(0);

  const publicView = isPublic || visibility === 'public';
  const params = new URLSearchParams({ window: windowValue });
  if (publicView) params.set('visibility', 'public');
  else if (visibility === 'private') params.set('visibility', 'private');
  const endpoint = botId && scope === 'bot'
    ? '/api/bots/' + encodeURIComponent(botId) + '/replay'
    : '/api/bots/replay';
  const url = endpoint + '?' + params.toString();
  const key = url + ':' + retry;

  useEffect(() => {
    const controller = new AbortController();
    setLoaded(null);
    setFailure(null);
    async function load() {
      try {
        const response = await fetch(url, {
          method: 'GET',
          credentials: 'include',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(
            response.status === 401 || response.status === 403
              ? 'Replay is unavailable because access was denied.'
              : 'Could not load the replay.',
          );
        }
        const data = (await response.json()) as Replay;
        if (
          data.schema_version !== 1 ||
          data.read_only !== true ||
          !Array.isArray(data.items) ||
          !data.retention ||
          !Array.isArray(data.retention.gaps) ||
          data.projection !== (publicView ? 'public' : 'operator')
        ) {
          throw new Error('Could not load the replay.');
        }
        if (controller.signal.aborted) return;
        setIndex(Math.max(0, data.items.length - 1));
        setLoaded({ key, data });
      } catch (error) {
        if (controller.signal.aborted) return;
        setFailure({
          key,
          message: error instanceof Error && error.message.startsWith('Replay is unavailable')
            ? error.message
            : 'Could not load the replay.',
        });
      }
    }
    void load();
    return () => controller.abort();
  }, [url, key, publicView]);

  const data = loaded?.key === key ? loaded.data : null;
  const error = failure?.key === key ? failure.message : null;
  const items = useMemo(() => data?.items ?? [], [data]);
  const selectedIndex = Math.min(index, Math.max(0, items.length - 1));
  const selected = items[selectedIndex] as ReplayItem | undefined;

  const snapshot = useMemo(() => {
    if (!selected) return null;
    let profile: ReplayItem | null = null;
    let team: ReplayItem | null = null;
    let human: ReplayItem | null = null;
    for (let i = 0; i <= selectedIndex; i++) {
      const item = items[i];
      if (item.bot_id === selected.bot_id) {
        if (item.source_type === 'bot_profile') profile = item;
        if (item.source_type === 'team_status') team = item;
      }
      if (item.actor_kind === 'human') human = item;
    }
    return { profile, team, human };
  }, [items, selected, selectedIndex]);

  function move(next: number) {
    if (!items.length) return;
    setIndex(Math.max(0, Math.min(items.length - 1, next)));
  }

  const cutoff = data ? Date.parse(data.retention.bot_profile_cutoff) : 0;
  const crossesRetention = Boolean(
    data && data.retention.requested_beyond_retention && Date.parse(data.interval.until) >= cutoff,
  );
  const firstAfterCutoff = items.findIndex((item) => Date.parse(item.server_time) >= cutoff);

  return (
    <section className="bestiary-replay" aria-labelledby={uid + '-title'} data-testid="bestiary-replay">
      <div className="bestiary-replay-header">
        <h3 id={uid + '-title'}>Temporal replay</h3>
        <span className="bestiary-replay-readonly">READ-ONLY REPLAY</span>
      </div>
      <p className="bestiary-muted">
        Browse recorded changes. Replay never re-executes actions. All times are America/Chicago (CT).
      </p>

      <div className="bestiary-replay-options">
        <label htmlFor={uid + '-window'}>Replay interval</label>
        <select
          id={uid + '-window'}
          value={windowValue}
          onChange={(event) => setWindowValue(event.target.value)}
        >
          {WINDOWS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        {botId ? (
          <>
            <label htmlFor={uid + '-scope'}>Replay scope</label>
            <select
              id={uid + '-scope'}
              value={scope}
              onChange={(event) => setScope(event.target.value === 'workspace' ? 'workspace' : 'bot')}
            >
              <option value="bot">This familiar</option>
              <option value="workspace">All familiars and workspace</option>
            </select>
          </>
        ) : null}
      </div>

      {!data && !error ? <p role="status" className="bestiary-muted">Loading replay…</p> : null}
      {error ? (
        <div className="bestiary-replay-gap" role="alert">
          <p>{error}</p>
          <button type="button" className="bestiary-button" onClick={() => setRetry((v) => v + 1)}>
            Retry replay
          </button>
        </div>
      ) : null}

      {data ? (
        <>
          <div className="bestiary-replay-gap" data-testid="bestiary-replay-retention">
            <strong>
              {data.retention.gap ? 'Retention gap · 90-day profile history' : 'Profile retention · 90 days'}
            </strong>
            <p>
              Bot profile records expire after 90 days. Team status has no expiration.
              {' '}Current profile retention boundary:{' '}
              <time dateTime={data.retention.bot_profile_cutoff}>
                {formatDigestTime(data.retention.bot_profile_cutoff)}
              </time>.
            </p>
            {data.retention.gaps.map((gap) => (
              <p key={gap.reason}>
                <span className="bestiary-replay-gap-time">
                  {formatDigestTime(gap.start)} – {formatDigestTime(gap.end)}:
                </span>{' '}
                {gap.message}
              </p>
            ))}
          </div>

          {data.projection === 'public' ? (
            <p className="bestiary-muted">Public projection. Human decisions and internal details are hidden.</p>
          ) : null}
          {data.truncated ? (
            <p className="bestiary-replay-gap" role="status">
              This replay is truncated to a bounded set of records. Choose a shorter interval to see more detail.
            </p>
          ) : null}

          {items.length === 0 ? (
            <p className="bestiary-muted" role="status">No recorded events in this replay interval.</p>
          ) : (
            <>
              <div className="bestiary-replay-legend">
                <span className="bestiary-replay-human-label">◆ Human decision anchor ({data.counts.human})</span>
                <span>● Agent event ({data.counts.agent})</span>
              </div>

              <div className="bestiary-replay-scrubber">
                <label htmlFor={uid + '-range'}>
                  Timeline position: event {selectedIndex + 1} of {items.length}
                </label>
                <input
                  id={uid + '-range'}
                  type="range"
                  min={0}
                  max={items.length - 1}
                  step={1}
                  value={selectedIndex}
                  disabled={items.length === 1}
                  aria-valuetext={selected
                    ? 'Event ' + (selectedIndex + 1) + ' of ' + items.length + ': ' + selected.summary + ', ' + formatDigestTime(selected.server_time)
                    : undefined}
                  onChange={(event) => move(Number(event.target.value))}
                />
                <div className="bestiary-replay-steps">
                  <button
                    type="button"
                    className="bestiary-button"
                    aria-disabled={selectedIndex === 0}
                    onClick={() => move(selectedIndex - 1)}
                  >
                    Previous event
                  </button>
                  <button
                    type="button"
                    className="bestiary-button"
                    aria-disabled={selectedIndex === items.length - 1}
                    onClick={() => move(selectedIndex + 1)}
                  >
                    Next event
                  </button>
                </div>
              </div>

              {selected && snapshot ? (
                <article
                  className={'bestiary-replay-inspector ' + (selected.actor_kind === 'human' ? 'bestiary-replay-human' : 'bestiary-replay-agent')}
                  aria-labelledby={uid + '-selected'}
                  data-testid="bestiary-replay-inspector"
                >
                  <div aria-live="polite" aria-atomic="true">
                    <p className="bestiary-replay-kind">
                      {selected.actor_kind === 'human' ? '◆ Human decision anchor' : '● Agent event'}
                    </p>
                    <h4 id={uid + '-selected'}>{selected.summary}</h4>
                    <p>{selected.name}</p>
                    {selected.cause ? <p className="bestiary-replay-cause">{selected.cause}</p> : null}
                    {selected.transition ? (
                      <p>Transition: {selected.transition.from ?? 'not recorded'} → {selected.transition.to ?? 'unknown'}</p>
                    ) : null}
                  </div>

                  <h5>Provenance</h5>
                  <dl className="bestiary-replay-dl">
                    <dt>Source type</dt><dd><code>{selected.source_type}</code></dd>
                    <dt>Source record</dt><dd><code>{selected.source_record_id}</code></dd>
                    <dt>Server time</dt>
                    <dd><time dateTime={selected.server_time}>{formatDigestTime(selected.server_time)}</time></dd>
                    <dt>Provenance</dt><dd>{selected.provenance}</dd>
                  </dl>

                  <h5>Recorded state at this point</h5>
                  <dl className="bestiary-replay-dl">
                    <dt>Team state</dt><dd>{snapshot.team?.snapshot.state ?? 'Not recorded in this replay'}</dd>
                    <dt>Task</dt>
                    <dd>
                      {data.projection === 'public'
                        ? 'Hidden in public projection'
                        : (latestTask(snapshot.profile, snapshot.team) ?? 'Not recorded in this replay')}
                    </dd>
                    <dt>Lane</dt><dd>{snapshot.profile?.snapshot.lane ?? 'Not recorded in this replay'}</dd>
                    <dt>Latest human anchor</dt>
                    <dd>
                      {snapshot.human
                        ? snapshot.human.summary + ' · ' + formatDigestTime(snapshot.human.server_time)
                        : 'None earlier in this replay'}
                    </dd>
                  </dl>
                </article>
              ) : null}

              <h4 className="bestiary-replay-list-title">Timeline events</h4>
              <ol className="bestiary-replay-list" aria-label="Replay timeline events">
                {items.map((item, i) => (
                  <li key={item.id}>
                    {crossesRetention && i === firstAfterCutoff ? (
                      <p className="bestiary-replay-boundary">
                        90-day profile retention boundary · {formatDigestTime(data.retention.bot_profile_cutoff)}
                      </p>
                    ) : null}
                    <button
                      type="button"
                      className={'bestiary-replay-marker ' + (item.actor_kind === 'human' ? 'bestiary-replay-human' : 'bestiary-replay-agent')}
                      aria-current={i === selectedIndex ? 'step' : undefined}
                      onClick={() => move(i)}
                    >
                      <span className="bestiary-replay-kind">
                        {item.actor_kind === 'human' ? '◆ Human decision anchor' : '● ' + SOURCE_LABELS[item.source_type]}
                      </span>
                      <span className="bestiary-replay-marker-summary">{item.summary}</span>
                      <span className="bestiary-replay-marker-time">
                        {scope === 'workspace' ? item.name + ' · ' : ''}
                        <time dateTime={item.server_time}>{formatDigestTime(item.server_time)}</time>
                      </span>
                    </button>
                  </li>
                ))}
                {crossesRetention && firstAfterCutoff === -1 ? (
                  <li>
                    <p className="bestiary-replay-boundary">
                      90-day profile retention boundary · {formatDigestTime(data.retention.bot_profile_cutoff)}
                    </p>
                  </li>
                ) : null}
              </ol>
            </>
          )}
        </>
      ) : null}
    </section>
  );
}

function latestTask(profile: ReplayItem | null, team: ReplayItem | null): string | null {
  if (profile && team) {
    const latest = Date.parse(profile.server_time) > Date.parse(team.server_time) ? profile : team;
    return latest.snapshot.task ?? (latest === profile ? team.snapshot.task : profile.snapshot.task);
  }
  return profile?.snapshot.task ?? team?.snapshot.task ?? null;
}
