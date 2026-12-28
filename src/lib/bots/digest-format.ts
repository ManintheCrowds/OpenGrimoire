export type DigestWindow = 'since' | '8h' | '24h' | '7d';
export type DigestCategory = 'needs_operator' | 'issues' | 'progress' | 'changes';
export type DigestKind =
  | 'new_bot'
  | 'task_changed'
  | 'blocked'
  | 'needs_operator'
  | 'recovered'
  | 'completed'
  | 'status_changed'
  | 'failure'
  | 'health';

export type DigestItem = {
  id: string;
  bot_id: string;
  name: string;
  source: 'profile' | 'team_status';
  kind: DigestKind;
  category: DigestCategory;
  title: string;
  cause: string;
  recorded_at: string;
  recorded_at_ct: string;
  provenance: 'live' | 'synthetic' | 'seed' | null;
  /** Recorded before this interval and still unresolved. Not counted as a new change. */
  carried_over: boolean;
  /** True when a later record shows that this decision or issue is no longer active. */
  resolved: boolean;
};

export type Digest = {
  schema_version: 1;
  projection: 'operator' | 'public';
  generated_at: string;
  interval: {
    window: DigestWindow;
    since: string;
    until: string;
    timezone: 'America/Chicago';
    since_ct: string;
    until_ct: string;
    elapsed_ms: number;
    elapsed: string;
    retention_gap: boolean;
    since_clamped?: boolean;
    requested_since?: string;
  };
  recorded_changes: number;
  counts: Record<DigestCategory, number>;
  routine: {
    total: number;
    repeated_heartbeats: number;
    minor_updates: number;
  };
  items: DigestItem[];
  truncated: boolean;
  coverage: {
    has_records: boolean;
    truncated?: boolean;
    row_limit?: number;
    team_status_available: boolean;
    note: string;
  };
};

const chicago = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

export function formatDigestTime(value: string | number | Date): string {
  return chicago.format(new Date(value)) + ' CT';
}

export function formatElapsed(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return 'Less than a minute';
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  const parts: string[] = [];
  if (days) parts.push(days + (days === 1 ? ' day' : ' days'));
  if (hours) parts.push(hours + (hours === 1 ? ' hour' : ' hours'));
  if (rest && !days) parts.push(rest + (rest === 1 ? ' minute' : ' minutes'));
  return parts.join(' ');
}
