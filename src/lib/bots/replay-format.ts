export type ReplayWindow = '24h' | '7d' | '30d' | '90d' | '180d' | '365d' | 'since';
export type ReplaySource = 'bot_profile' | 'team_status' | 'human_decision' | 'autoresearch';

export type ReplayItem = {
  id: string;
  bot_id: string | null;
  name: string;
  source_type: ReplaySource;
  source_record_id: string;
  server_time: string;
  server_time_ct: string;
  actor_kind: 'human' | 'agent';
  provenance: string;
  /** Seeded profiles are reported as synthetic. */
  provenance_mode: 'live' | 'synthetic';
  /** Reserved for linking related events in later sightings and lineage views. */
  related_event_ids?: string[];
  summary: string;
  cause: string | null;
  transition: { from: string | null; to: string | null } | null;
  snapshot: {
    state: string | null;
    task: string | null;
    lane: string | null;
    visibility: string | null;
  };
};

export type ReplayGap = {
  start: string;
  end: string;
  reason: 'profile_retention' | 'earlier_records_absent' | 'query_limit';
  message: string;
};

export type Replay = {
  schema_version: 1;
  read_only: true;
  projection: 'operator' | 'public';
  bot_id: string | null;
  generated_at: string;
  interval: {
    window: ReplayWindow;
    requested_since: string;
    since: string;
    until: string;
    since_clamped: boolean;
    timezone: 'America/Chicago';
  };
  items: ReplayItem[];
  counts: { total: number; human: number; agent: number };
  truncated: boolean;
  limits: { items: number; rows_per_source: number };
  retention: {
    bot_profile_retention_days: 90;
    bot_profile_cutoff: string;
    team_status_ttl_days: null;
    max_query_days: number;
    gap: boolean;
    requested_beyond_retention: boolean;
    earlier_records_absent: boolean;
    earliest_profile_at: string | null;
    gaps: ReplayGap[];
    note: string;
  };
  sources: {
    source: string;
    status: 'available' | 'unavailable' | 'excluded';
    truncated: boolean;
  }[];
  note: string;
};

const UNSAFE_REPLAY_TEXT = /[\u0000-\u0008\u000B-\u001F\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/** Remove directional overrides and ASCII controls while preserving newlines and tabs. */
export function sanitizeReplayText(value: string): string {
  return value.replace(UNSAFE_REPLAY_TEXT, '');
}
