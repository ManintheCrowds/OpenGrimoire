# OpenGrimoire — Local-first context graph and Sync Session platform

OpenGrimoire is a local-first context graph and alignment workspace for human-to-agent collaboration. Its core workflow, Sync Session, is a structured virtual one-on-one that aligns intent, context, and constraints before execution. **Sync Session** submissions use `POST /api/survey` (survey rows in SQLite); **Alignment Context** is a separate surface—alignment items persisted and served via `/api/alignment-context` and the alignment CLI, not the form submit path.

[![CI](https://github.com/ManintheCrowds/OpenGrimoire/actions/workflows/ci.yml/badge.svg)](https://github.com/ManintheCrowds/OpenGrimoire/actions/workflows/ci.yml)

**Product:** OpenGrimoire. **Package name:** `open-grimoire`. **GitHub:** [`ManintheCrowds/OpenGrimoire`](https://github.com/ManintheCrowds/OpenGrimoire). **Local clone folder:** use **`OpenGrimoire`** (recommended).

## Problem → Solution → Impact

- **Problem:** Operator context (handoffs, decisions, daily notes) is scattered across markdown files; agents lack a navigable graph and a structured alignment surface before execution.
- **Solution:** Static/brain-map JSON graph viewer, Sync Session intake, alignment-context API, and integration docs for harness + MCP hosts.
- **Impact:** Inspectable local-first workspace—no hosted DB required for the graph file path; SQLite for survey/alignment on the dev server.

## Tech stack

Next.js (App Router), TypeScript, SQLite, D3/Three.js visualizations, Vitest, Playwright.

## Key Concepts

| Concept | Description |
|---------|-------------|
| **Context graph** | Co-access visualization across handoffs, daily notes, and decision-log derived paths |
| **Brain-map** | D3/Three.js visualization of operator context; nodes from `.cursor/state` markdown |
| **Handoff-derived nodes** | Graph nodes extracted from handoff files and daily notes via `build_brain_map.py` |
| **Static JSON contract** | Graph data as JSON file (`brain-map-graph.json`); no database required |
| **Sync Session (UX)** | User-facing alignment workflow for human-to-agent one-on-ones |
| **Alignment Context (system)** | Alignment items via `/api/alignment-context` (distinct from survey submit; see agent docs) |

## Context graph (SQLite / static JSON — no hosted DB required)

- **Viewer:** `/context-atlas` (alias of the same UI as `/brain-map`). **Operator GUI map (actions + OpenHarness data path):** [docs/GUI_ACTION_MAP_BRAIN_MAP.md](docs/GUI_ACTION_MAP_BRAIN_MAP.md).
- **Data:** `GET /api/brain-map/graph` reads **`public/brain-map-graph.local.json` when that file exists** (personal / vault merges; gitignored), otherwise `public/brain-map-graph.json`.
- **Regenerate** (canonical script — **MiscRepos**, sibling of this repo under your GitHub folder):

  ```bash
  cd ../MiscRepos
  python .cursor/scripts/build_brain_map.py
  ```

  **Which `build_brain_map.py`?** Use **[MiscRepos `.cursor/scripts/build_brain_map.py`](../MiscRepos/.cursor/scripts/build_brain_map.py)** for OpenGrimoire work: multi-root `CURSOR_STATE_DIRS`, vault roots, SCP screening, default output to `OpenGrimoire/public/brain-map-graph.local.json`. **[OpenHarness `scripts/build_brain_map.py`](../OpenHarness/scripts/build_brain_map.py)** is a smaller, portable copy for harness-only trees without those extras.

  Optional env: `CURSOR_STATE_DIR` (one root), **`CURSOR_STATE_DIRS`** (merge several; use `;` on Windows or `,` between paths), **`CURSOR_STATE_DIR_LABELS`** (prefixes for `sessions` in JSON), **`BRAIN_MAP_VAULT_ROOTS`** / **`BRAIN_MAP_VAULT_LABELS`** (Obsidian/Foam vault roots; when vault roots are set and `BRAIN_MAP_OUTPUT` is unset, default output is `OpenGrimoire/public/brain-map-graph.local.json`), `BRAIN_MAP_OUTPUT`. CLI: repeated `--state-dir` / `--label`, **`--vault-root`** / **`--vault-label`** (see script `--help`). Example env for **OpenHarness + other state trees**: [`../MiscRepos/.cursor/brain-map.env.example`](../MiscRepos/.cursor/brain-map.env.example) (set vars then run the same `python` command from `MiscRepos`).

- **Auth:** set `BRAIN_MAP_SECRET` on the server (from the environment or your vault; never commit it). **Required in every environment:** when it is unset, `/api/brain-map/*` returns 503 and serves nothing. Agents send it in the `x-brain-map-key` header (never in the URL); the in-app map signs in with the operator session cookie, so no key reaches the browser bundle. `NEXT_PUBLIC_BRAIN_MAP_SECRET` is no longer read. See [docs/security/NEXT_PUBLIC_AND_SECRETS.md](docs/security/NEXT_PUBLIC_AND_SECRETS.md).

Full JSON contract: [docs/BRAIN_MAP_SCHEMA.md](docs/BRAIN_MAP_SCHEMA.md). **Tools, APIs, and how this relates to OpenHarness:** [docs/OPENGRIMOIRE_SYSTEMS_INVENTORY.md](docs/OPENGRIMOIRE_SYSTEMS_INVENTORY.md).

### Wiki mirror (LLM-Wiki → `public/wiki`, read-only `/wiki`)

OpenGrimoire can show a **one-way copy** of your vault’s `LLM-Wiki/` tree under `public/wiki`. This is **not** authoring — keep writing in Obsidian.

**Single sync command** (PowerShell, from sibling **MiscRepos** — adjust paths):

```powershell
$env:OBSIDIAN_VAULT_ROOT = "D:/path/to/ObsidianVault"
$env:OPENGRIMOIRE_WIKI_SYNC_OUT = "D:/path/to/OpenGrimoire/public/wiki"
Set-Location D:/path/to/MiscRepos
.\local-proto\scripts\Run-LlmWikiScheduledPipeline.ps1 -SyncOpenGrimoireWiki -SkipStagingImport -SkipLint
```

Then open **`http://localhost:3001/wiki`**. Full notes: [docs/WIKI_MIRROR.md](docs/WIKI_MIRROR.md).

### Local-first notes

The graph path is **static JSON + optional secret**—you can run the viewer without configuring a database for the graph file. Survey and alignment data use **local SQLite** on the server. For broader local-first patterns (sync, ownership, AI safety), see [Open Local First](https://openlocalfirst.org/) and optionally the sibling `local-first` workspace (`README.md`, `RESOURCES.md`, `AI_SECURITY.md`).

### Future ingest hooks

- **Watch:** debounced watcher on state markdown → rerun `build_brain_map.py`.
- **SQLite:** optional merge/index step that still writes the same JSON shape for the UI.

## Routes (App Router)

| Path | Purpose |
|------|---------|
| `/` | Home |
| `/context-atlas`, `/brain-map` | Context graph (same UI) |
| `/wiki` | **Read-only** LLM Wiki mirror from `public/wiki` (vault `LLM-Wiki/` stays SSOT; see [docs/WIKI_MIRROR.md](docs/WIKI_MIRROR.md)) |
| `/operator-intake`, `/survey` | Sync Session form (`/survey` is legacy alias of the same UI) |
| `/visualization` | D3 demos |
| `/login`, `/admin/*` | Operator password + session cookie (see `.env.example`: `OPENGRIMOIRE_SESSION_SECRET`, `OPENGRIMOIRE_ADMIN_PASSWORD` or hash) |

## Features (accurate)

- D3 / Three.js visualizations (Sankey, chord, constellation, etc.).
- Context graph from handoff/daily/decision-log derived paths.
- Sync Session form posting to `POST /api/survey` (SQLite on the server).
- Admin / theme controls after operator login.

### Agents and APIs

- **Start here:** [docs/AGENT_INTEGRATION.md](docs/AGENT_INTEGRATION.md) — **Quick reference** table at the top, then base URL, headers, survey read rules in production, CLI.
- **Unified tool manifest (HTTP + MCP):** [docs/AGENT_TOOL_MANIFEST.md](docs/AGENT_TOOL_MANIFEST.md) · **Action tiers + curl:** [docs/agent/HARNESS_ACTION_TIERS.md](docs/agent/HARNESS_ACTION_TIERS.md).
- **Normative HTTP contract:** [docs/ARCHITECTURE_REST_CONTRACT.md](docs/ARCHITECTURE_REST_CONTRACT.md) (strict public REST for domain entities; entity × HTTP × auth matrix).
- **How to integrate:** [docs/agent/INTEGRATION_PATHS.md](docs/agent/INTEGRATION_PATHS.md), [docs/agent/ALIGNMENT_CONTEXT_API.md](docs/agent/ALIGNMENT_CONTEXT_API.md).
- **Alignment CLI:** `node scripts/alignment-context-cli.mjs` — set `OPENGRIMOIRE_BASE_URL` (local dev: `http://localhost:3001`), `ALIGNMENT_CONTEXT_API_SECRET` (required: the server answers 503 on these routes until it is set, and the CLI sends it as `x-alignment-context-key`).
- **Agent-native audit (gap report):** [docs/AGENT_NATIVE_AUDIT_OPENGRIMOIRE.md](docs/AGENT_NATIVE_AUDIT_OPENGRIMOIRE.md).
- **Cross-cutting go-live (OA-FR-X):** [docs/plans/OA_FR_X_CROSS_CUTTING_GO_LIVE.md](docs/plans/OA_FR_X_CROSS_CUTTING_GO_LIVE.md) — Docker vs dev ports, env matrix, `npm run verify`, parity table.
- **OpenGrimoire MVP (scope + audit + pack):** [docs/scope_opengrimoire_mvp_agent_native.md](docs/scope_opengrimoire_mvp_agent_native.md), [docs/audit/agent_native_opengrimoire_2026-03-24.md](docs/audit/agent_native_opengrimoire_2026-03-24.md), [docs/audit/OPENGRIMOIRE_MVP_EXECUTIVE_PACK_2026-03-24.md](docs/audit/OPENGRIMOIRE_MVP_EXECUTIVE_PACK_2026-03-24.md).
- **Operator GUI runbook:** [docs/OPERATOR_GUI_RUNBOOK.md](docs/OPERATOR_GUI_RUNBOOK.md) · **Monitoring split:** [docs/MONITORING_OPENGRIMOIRE.md](docs/MONITORING_OPENGRIMOIRE.md).
- **Contributing (API changes):** [CONTRIBUTING.md](CONTRIBUTING.md). **Changelog / releases:** [CHANGELOG.md](CHANGELOG.md), [GitHub Releases](https://github.com/ManintheCrowds/OpenGrimoire/releases). **Naming & URLs:** [docs/engineering/OPENGRIMOIRE_NAMING_AND_URLS.md](docs/engineering/OPENGRIMOIRE_NAMING_AND_URLS.md).

## Quick start

**Prerequisites:** Node.js 22.23.4 (see `.nvmrc`). `package.json` `engines` also accepts Node.js 24.22.1+ and 26.12.1+ on those major lines. npm.

```bash
cd OpenGrimoire   # e.g. Documents/GitHub/OpenGrimoire (sibling of MiscRepos, OpenHarness)
npm install
cp .env.example .env.local   # set OPENGRIMOIRE_SESSION_SECRET and OPENGRIMOIRE_ADMIN_PASSWORD (or hash) for `/login` and `/admin`. Also set `ALIGNMENT_CONTEXT_API_SECRET` and `BRAIN_MAP_SECRET`: the alignment and brain-map APIs answer 503 until they are set (see docs/AGENT_INTEGRATION.md).
npm run dev
```

**Windows (PowerShell):** Use `;` not `&&` to chain commands, e.g. `Set-Location OpenGrimoire; npm run dev`.

### One-path smoke (local demo)

Follow this once after `npm run dev` so you have a **single runnable story** for newcomers (human-interactable MVP):

1. **Open the app:** [http://localhost:3001](http://localhost:3001) (dev server uses port **3001** per `package.json`).
2. **Sync Session (primary UX):** Go to **`/operator-intake`** (canonical) or **`/survey`** (legacy alias; same UI). Submit the form — responses persist via **`POST /api/survey`** into the local SQLite DB (`OPENGRIMOIRE_DB_PATH`, default under `data/` when configured).
3. **Context graph:** Open **`/context-atlas`** or **`/brain-map`** (same viewer). The graph is served from **`GET /api/brain-map/graph`** using `public/brain-map-graph.local.json` if present, else `public/brain-map-graph.json`. To populate a richer graph from handoff/state markdown, run **`build_brain_map.py`** from sibling **MiscRepos** (see **Context graph** above).
4. **Where to see operator data:** Sign in at **`/login`** (requires `.env.local` admin password + session secret), then use **`/admin/*`** for moderation and operator tools. Survey visualization and gated reads are documented in [docs/AGENT_INTEGRATION.md](docs/AGENT_INTEGRATION.md).
5. **Alignment Context (system, separate from the Sync Session form):** Alignment items use **`/api/alignment-context`** and the alignment CLI — not the survey submit path. See [docs/agent/ALIGNMENT_CONTEXT_API.md](docs/agent/ALIGNMENT_CONTEXT_API.md).

**Community copy (Discord / announcements):** Canonical taglines and a paste-ready post live in [docs/community/OPENGRIMOIRE_COMMUNITY_POST_2026-04-01.md](docs/community/OPENGRIMOIRE_COMMUNITY_POST_2026-04-01.md).

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Development server (port 3001) |
| `npm run clean` | Remove `.next` and `node_modules/.cache` (fixes chunk errors) |
| `npm run dev:clean` | Clean then start dev server |
| `npm run build` | Production build |
| `npm run lint` | ESLint |
| `npm run type-check` | `tsc --noEmit` |
| `npm run test` | Vitest unit tests (`src/**/*.test.ts`) |
| `npm run verify` | **Merge gate:** `lint` + `type-check` + `test` + `verify:capabilities` + `verify:openapi` + `verify:route-index` |
| `npm run verify:e2e` | `verify` then Playwright (`test:e2e`; dev server started by Playwright config when needed) |
| `npm run test:e2e` | Playwright (full `e2e/` suite) |
| `npm run test:e2e:smoke` | Playwright smoke only: `e2e/smoke.spec.ts` (`/` + `/context-atlas`). Uses `PLAYWRIGHT_BASE_URL` when set; defaults to `http://localhost:3001` (see `playwright.config.ts`). |
| `npm run test:maestro` | Maestro mobile smoke (optional; requires [Maestro](https://maestro.mobile.dev/) CLI) |

**CI:** Run **`npm run verify`** (and optionally **`npm run verify:e2e`**) locally or in your own pipeline; an in-repo `.github/workflows/` tree may or may not be present depending on checkout—see [docs/plans/OA_FR_X_CROSS_CUTTING_GO_LIVE.md](docs/plans/OA_FR_X_CROSS_CUTTING_GO_LIVE.md) §4 and [docs/engineering/DEPLOY_AND_VERIFY.md](docs/engineering/DEPLOY_AND_VERIFY.md).

**Tagged releases:** See [RELEASING.md](RELEASING.md) (`verify`, E2E, optional Maestro).

## Roadmap

See [ROADMAP.md](ROADMAP.md).

## License

MIT — see [LICENSE](LICENSE). Portfolio-derived sample; anonymized from earlier client work. Not a medical product.
