# Server-only brain-map data

- `brain-map-graph.json`: committed default graph.
- `brain-map-graph.local.json`: optional personal or vault graph, ignored by Git. It takes precedence when present.

Both files are served only by the authenticated `GET /api/brain-map/graph`. Do not copy them into `public/`.

## Migrating an existing checkout

Git moves the committed default graph, but it does not move ignored local files or backups.
Before starting or building this version, move any existing
`public/brain-map-graph.local.json` and its backups into this directory, and remove any
leftover default graph or backup from `public/`. Update external generators (for example,
set `BRAIN_MAP_OUTPUT`) to write here. The Next.js development server and production build
refuse to start while graph JSON remains under `public/`.
