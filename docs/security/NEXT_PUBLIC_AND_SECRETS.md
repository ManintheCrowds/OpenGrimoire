# `NEXT_PUBLIC_*` variables and brain-map auth

## SQLite and admin session (server-only)

- **Database:** Alignment, survey, and moderation data use **`better-sqlite3`** on the server only (`OPENGRIMOIRE_DB_PATH`, default `data/opengrimoire.sqlite`). Clients never open the DB file.
- **Admin session:** **`OPENGRIMOIRE_SESSION_SECRET`** signs the `opengrimoire_session` cookie. **`OPENGRIMOIRE_ADMIN_PASSWORD`** / **`OPENGRIMOIRE_ADMIN_PASSWORD_HASH`** authenticate `/login`. Never prefix secrets with `NEXT_PUBLIC_`.

SQLite has no row-level security; **authorization is enforced in Route Handlers** (public alignment = optional header gate; admin = valid session cookie).

## Brain map graph (`/api/brain-map/graph`)

**`BRAIN_MAP_SECRET`** is required in every environment: with it unset the route answers **503** and serves nothing (fail closed). With it set, the route allows access if **either**:

1. **`x-brain-map-key`** matches `BRAIN_MAP_SECRET` (timing-safe compare), or  
2. The request carries a valid **OpenGrimoire operator session** cookie (`opengrimoire_session` after `POST /api/auth/login`), or
3. **`x-dashboard-read-key`** matches the optional **`OPENGRIMOIRE_DASHBOARD_READ_KEY`** on a **GET** (graph and `/meta` only).

Anything else gets **401**.

**Dashboard read key scope:** the read key is a least-privilege credential for a read-only dashboard. When a request carries `x-dashboard-read-key`, only that key is judged: a wrong value is 401 even with a valid session or `x-brain-map-key`. The middleware ([`src/middleware.ts`](../../src/middleware.ts)) answers **403** to the header on every other method and route (writes, alignment, admin, pages), and the request-bearing gates plus the operator-session helper refuse it again in the handler. It never counts as an operator session. Keep it in the box env or a vault; never in a URL, chat or PR. `/api/brain-map/meta` returns file names and counts, never absolute paths, with `Cache-Control: private, no-store`. The key is read from the header only, never from a URL or query string. The in-app brain map uses a same-origin `fetch` that carries the session cookie, so logged-in operators receive the graph without putting the server secret in the bundle.

**Static bypass:** Graph JSON is stored in `server-data/brain-map/`, outside the static root, and is served only by the authenticated `GET /api/brain-map/graph`. The generator refuses to write under `public/`, and Next.js refuses to start the development server or a production build if graph JSON remains there. As defense in depth, **direct** requests to `/brain-map-graph.json`, `/brain-map-graph.local.json`, renamed backups of those files (e.g. `.bak`, `.pre_e2e_backup`), **percent-encoded variants**, and the same basename behind extra path segments are **blocked** (404) by [`src/middleware.ts`](../../src/middleware.ts) after pathname normalize. The middleware matcher is a full catch-all, including `/_next` and `favicon.ico`. With `src/app`, middleware **must** live under `src/` — a root-level `middleware.ts` is ignored by Next.js. Do not leave vault-inclusive graph copies under `public/` with alternate extensions. See [`server-data/brain-map/README.md`](../../server-data/brain-map/README.md) for migration.

**CVE-2025-29927:** Next.js before 14.2.25 and before 15.2.3 treated a client `x-middleware-subrequest` header as an internal recursion marker and skipped middleware, which served those public files and skipped rate limits and production `/test*` gates. This repo pins `next` and `eslint-config-next` to **15.5.29**. That release removes the skip and carries the fix for **CVE-2026-94482** (GHSA-p3m5-59mp-jv5r, Server Actions DoS; first patched in 15.5.28), which has no 14.x fix. Admin route handlers and `GET /api/brain-map/graph` still authorize in the handler (`opengrimoire_session` / `BRAIN_MAP_SECRET`), so they do not depend on middleware. The static graph denylist, in-process rate limits, and production test-route 404 do. [`src/instrumentation.ts`](../../src/instrumentation.ts) strips `x-middleware-subrequest` from the Node HTTP request before Next reads it, including `next dev`, `next start`, and the standalone Docker server.

**GHSA-2464-fhr4-w9xw:** The image optimizer must stay off (`images.unoptimized: true` in `next.config.js`). With that flag, `/_next/image` is a 404 before the optimizer runs. Next 15 lists `sharp` as an optional dependency; this lockfile omits it. Do not add `sharp` or turn optimization on.

**Removed:** the UI no longer reads **`NEXT_PUBLIC_BRAIN_MAP_SECRET`**. Any `NEXT_PUBLIC_*` value is compiled into the client JavaScript bundle, so a key there is public. If you still have it set, unset it and rotate `BRAIN_MAP_SECRET`.

**Implications:**

- For public-internet deployments that must not expose graph JSON, set **`BRAIN_MAP_SECRET`** and rely on **operator session** (or server-side agents with the header).
- Additional hardening options: short-lived signed URLs, internal-only hosting, VPN.

Document the chosen posture in your deployment runbook.

## Debug flags

- **`NEXT_PUBLIC_DEBUG_VISUALIZATION`**: enables verbose visualization hook logging. **Do not set in production** when connected to real survey data.
