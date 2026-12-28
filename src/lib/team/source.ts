/**
 * Where a team status record came from. The server sets this from the route the record arrived
 * on, through the fixed map below. A request body can never choose it: a body that carries
 * `source` is rejected with `source_not_allowed`.
 *
 * Only the manual routes exist in schema_version 1 (`/api/team/v1/status` and, since piece 3,
 * `/api/team/v1/handoffs`). `routine` is reserved for a later routine
 * runner route (known gap), so dashboards can already tell the two apart.
 */
export const TEAM_STATUS_SOURCES = ['manual', 'routine'] as const;
export type TeamStatusSource = (typeof TEAM_STATUS_SOURCES)[number];

export const TEAM_WRITE_ROUTE_SOURCE = {
  '/api/team/v1/status': 'manual',
  '/api/team/v1/handoffs': 'manual',
} as const satisfies Record<string, TeamStatusSource>;

export type TeamWriteRoute = keyof typeof TEAM_WRITE_ROUTE_SOURCE;

export function sourceForWriteRoute(route: TeamWriteRoute): TeamStatusSource {
  return TEAM_WRITE_ROUTE_SOURCE[route];
}
