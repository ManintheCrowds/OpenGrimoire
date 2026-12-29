# OpenGrimoire

**Local-first context graph and human-agent alignment workspace.** Explore operator context in an interactive D3/Three.js graph (`/context-atlas`) and align intent, constraints, and handoffs through structured Sync Sessions—backed by static JSON and local SQLite with no hosted database required.

[![CI](https://github.com/ManintheCrowds/OpenGrimoire/actions/workflows/ci.yml/badge.svg)](https://github.com/ManintheCrowds/OpenGrimoire/actions/workflows/ci.yml)

![OpenGrimoire — Local-first context graph and Sync Session workspace](docs/assets/opengrimoire-opengraph-1280x640.png)

## Problem → Solution → Impact

- **Problem:** Operator context (handoffs, decisions, daily notes) is scattered across markdown files, leaving AI agents without a navigable graph or a structured alignment surface before execution.
- **Solution:** A Next.js (App Router) + TypeScript workspace pairing a static-JSON D3/Three.js context graph viewer, a Sync Session intake UI, and secret-gated REST + CLI alignment endpoints.
- **Impact:** Inspectable, local-first human-agent alignment—no hosted database required for the graph path, local SQLite for survey and alignment state, and full Vitest + Playwright verification.

## Architecture

![OpenGrimoire two-plane architecture: Next.js App Router, REST API routes, local SQLite, and static brain-map JSON](docs/assets/opengrimoire-two-plane-architecture.svg)

![OpenGrimoire /context-atlas interactive graph showcase (synthetic demo data)](docs/assets/opengrimoire-context-atlas-showcase.png)

**Tech stack:** Next.js (App Router), TypeScript, SQLite, D3 / Three.js, Vitest, Playwright.

## Quick Start

**Prerequisites:** Node.js 22.24.0 (see `.nvmrc`; `package.json` `engines` also accepts Node.js 24.24.0+ and 26.15.1+) and `npm`.

```bash
git clone https://github.com/ManintheCrowds/OpenGrimoire.git
cd OpenGrimoire
npm install
cp .env.example .env.local
npm run dev
```

In `.env.local`, set `OPENGRIMOIRE_SESSION_SECRET` and `OPENGRIMOIRE_ADMIN_PASSWORD` (or hash) for `/login` and `/admin/*`, plus `ALIGNMENT_CONTEXT_API_SECRET` and `BRAIN_MAP_SECRET` (those APIs return `503` until set; see [docs/AGENT_INTEGRATION.md](docs/AGENT_INTEGRATION.md)). On Windows PowerShell, chain commands with `;` instead of `&&`.

### Local Demo Walkthrough

1. **Open the app:** `http://localhost:3001` (dev server port `3001` per `package.json`).
2. **Sync Session:** Visit `/operator-intake` (or legacy alias `/survey`) and submit a form—rows persist via `POST /api/survey` into local SQLite (`OPENGRIMOIRE_DB_PATH`).
3. **Context Graph:** Visit `/context-atlas` (or `/brain-map`) to explore the D3/Three.js graph served from `GET /api/brain-map/graph` (`server-data/brain-map/brain-map-graph.local.json` if present, otherwise `server-data/brain-map/brain-map-graph.json`).
4. **Operator Admin:** Sign in at `/login` and open `/admin/*` for moderation and operator controls.
5. **Alignment Context API:** Separate from Sync Session submissions; agents read and write alignment items via `/api/alignment-context` and `node scripts/alignment-context-cli.mjs`.

## Key Concepts

| Concept | Description |
|---------|-------------|
| **Context graph** | Co-access visualization across handoffs, daily notes, and decision-log derived paths |
| **Brain-map** | D3/Three.js visualization of operator context; nodes generated from state markdown |
| **Static JSON contract** | Graph data as a plain JSON file (`brain-map-graph.json`); no database required |
| **Sync Session (UX)** | Structured human-to-agent alignment form (`POST /api/survey`, SQLite) |
| **Alignment Context (system)** | Programmatic alignment items via `/api/alignment-context` and the alignment CLI |

## Routes (App Router)

| Path | Purpose |
|------|---------|
| `/` | Home |
| `/context-atlas`, `/brain-map` | Interactive D3/Three.js context graph (same UI) |
| `/operator-intake`, `/survey` | Sync Session intake form (`/survey` is legacy alias) |
| `/wiki` | Read-only mirror from `public/wiki` (see [docs/WIKI_MIRROR.md](docs/WIKI_MIRROR.md)) |
| `/visualization` | D3 visualization demos (Sankey, chord, constellation) |
| `/login`, `/admin/*` | Operator login (session cookie) and admin controls |

## Agents & APIs

- **Start here:** [docs/AGENT_INTEGRATION.md](docs/AGENT_INTEGRATION.md) — Quick reference table, base URL, auth headers, survey read rules, CLI
- **Unified tool manifest (HTTP + MCP):** [docs/AGENT_TOOL_MANIFEST.md](docs/AGENT_TOOL_MANIFEST.md) · **Action tiers + curl:** [docs/agent/HARNESS_ACTION_TIERS.md](docs/agent/HARNESS_ACTION_TIERS.md)
- **Normative HTTP contract:** [docs/ARCHITECTURE_REST_CONTRACT.md](docs/ARCHITECTURE_REST_CONTRACT.md)
- **Integration & alignment:** [docs/agent/INTEGRATION_PATHS.md](docs/agent/INTEGRATION_PATHS.md) · [docs/agent/ALIGNMENT_CONTEXT_API.md](docs/agent/ALIGNMENT_CONTEXT_API.md)
- **Alignment CLI:** `node scripts/alignment-context-cli.mjs` (set `OPENGRIMOIRE_BASE_URL` and `ALIGNMENT_CONTEXT_API_SECRET`, sent as `x-alignment-context-key`)
- **Operator runbooks:** [docs/OPERATOR_GUI_RUNBOOK.md](docs/OPERATOR_GUI_RUNBOOK.md) · [docs/GUI_ACTION_MAP_BRAIN_MAP.md](docs/GUI_ACTION_MAP_BRAIN_MAP.md) · [docs/MONITORING_OPENGRIMOIRE.md](docs/MONITORING_OPENGRIMOIRE.md)
- **Contributing & releases:** [CONTRIBUTING.md](CONTRIBUTING.md) · [CHANGELOG.md](CHANGELOG.md) · [GitHub Releases](https://github.com/ManintheCrowds/OpenGrimoire/releases)

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Development server (port 3001) |
| `npm run clean` | Remove `.next` and `node_modules/.cache` |
| `npm run dev:clean` | Clean then start dev server |
| `npm run build` | Production build |
| `npm run lint` | ESLint |
| `npm run type-check` | `tsc --noEmit` |
| `npm run test` | Vitest unit tests (`src/**/*.test.ts`) |
| `npm run verify` | **Merge gate:** `lint` + `type-check` + `test` + `verify:capabilities` + `verify:openapi` + `verify:route-index` |
| `npm run verify:e2e` | `verify` then Playwright (`test:e2e`) |
| `npm run test:e2e` | Full Playwright `e2e/` suite |
| `npm run test:e2e:smoke` | Playwright smoke (`/` + `/context-atlas`, defaults to `http://localhost:3001`) |
| `npm run test:maestro` | Optional Maestro mobile smoke (requires [Maestro](https://maestro.mobile.dev/) CLI) |

<details>
<summary><strong>Context Graph Generation, Auth &amp; Optional Vault / Wiki Mirror Setup</strong></summary>

### Generating `brain-map-graph.json`

- **In-tree generator:** `npm run graph:build` runs `scripts/build-brain-map.mjs` (Node.js standard library only). With no `--source`, it rebuilds the committed sample graph from `docs/sample-brain-map/` into `server-data/brain-map/brain-map-graph.json`. Pass `--source <dir>` (repeatable) to scan another markdown tree; the default output then becomes gitignored `server-data/brain-map/brain-map-graph.local.json`. Optional flags: `--out`, `--label`, `--generated`, `--sample`.
- **Harness / vault generator (optional):** [OpenHarness `scripts/build_brain_map.py`](https://github.com/ManintheCrowds/OpenHarness/blob/main/scripts/build_brain_map.py) builds the graph JSON from harness state markdown. Multi-root and vault-merging setups can also pass `CURSOR_STATE_DIR`, `CURSOR_STATE_DIRS`, `CURSOR_STATE_DIR_LABELS`, `BRAIN_MAP_VAULT_ROOTS`, `BRAIN_MAP_VAULT_LABELS`, and `BRAIN_MAP_OUTPUT` (or CLI flags `--state-dir`, `--label`, `--vault-root`, `--vault-label`) when using an extended local workspace script.
- **Data resolution:** `GET /api/brain-map/graph` reads `server-data/brain-map/brain-map-graph.local.json` when present (gitignored for personal/vault merges), otherwise `server-data/brain-map/brain-map-graph.json`.
- **Migration:** Existing checkouts must move ignored local graphs and backups out of `public/`. Set `BRAIN_MAP_OUTPUT=server-data/brain-map/brain-map-graph.local.json` for external generators. See [server-data/brain-map/README.md](server-data/brain-map/README.md).
- **Auth:** Set `BRAIN_MAP_SECRET` on the server (never commit it). When unset, `/api/brain-map/*` returns `503`. Agents send `x-brain-map-key` in the request header (never in the URL); the in-app map uses the operator session cookie, so no key reaches the browser bundle. `NEXT_PUBLIC_BRAIN_MAP_SECRET` is no longer read. See [docs/security/NEXT_PUBLIC_AND_SECRETS.md](docs/security/NEXT_PUBLIC_AND_SECRETS.md).
- **Schema & inventory:** [docs/BRAIN_MAP_SCHEMA.md](docs/BRAIN_MAP_SCHEMA.md) · [docs/OPENGRIMOIRE_SYSTEMS_INVENTORY.md](docs/OPENGRIMOIRE_SYSTEMS_INVENTORY.md).

### Optional Read-Only Wiki Mirror (`/wiki`)

OpenGrimoire can serve a one-way, read-only mirror of an external markdown vault's `LLM-Wiki/` tree under `public/wiki` (authoring stays in Obsidian or your editor). Configure `OBSIDIAN_VAULT_ROOT` and `OPENGRIMOIRE_WIKI_SYNC_OUT` in your local sync script, then open `http://localhost:3001/wiki`. Full setup: [docs/WIKI_MIRROR.md](docs/WIKI_MIRROR.md).

### Local-First Notes &amp; Future Ingest Hooks

- Graph reads use static JSON + optional server secret; survey and alignment state use local SQLite. See [Open Local First](https://openlocalfirst.org/).
- Planned ingest hooks: debounced file watcher to rebuild `brain-map-graph.json`, and optional SQLite index merge emitting the same JSON contract.
- Additional project docs: [docs/AGENT_NATIVE_AUDIT_OPENGRIMOIRE.md](docs/AGENT_NATIVE_AUDIT_OPENGRIMOIRE.md), [docs/plans/OA_FR_X_CROSS_CUTTING_GO_LIVE.md](docs/plans/OA_FR_X_CROSS_CUTTING_GO_LIVE.md), [docs/engineering/DEPLOY_AND_VERIFY.md](docs/engineering/DEPLOY_AND_VERIFY.md), [RELEASING.md](RELEASING.md), [docs/engineering/OPENGRIMOIRE_NAMING_AND_URLS.md](docs/engineering/OPENGRIMOIRE_NAMING_AND_URLS.md).

</details>

## Roadmap

See [ROADMAP.md](ROADMAP.md).

## License

MIT — see [LICENSE](LICENSE). Portfolio-derived sample; anonymized from earlier client work. Not a medical product.
