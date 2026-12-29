# FFL refresh — free scheduled data loop (Netlify, no GitHub Actions)

`functions/ffl-refresh.mjs` runs every 5 min on Netlify's free tier
(scheduled functions work on all plans, 30s limit, manual "Run now" button)
and replaces the data half of the old Actions workflow for $0/month:

1. Fingerprints MongoDB (latest `_id` of players, playermatchstats, goals,
   eloplayers, competitions, profilerolepoints, betballslips, tierlists +
   matches scores/states digest). Cheap: ~10 small queries, ~2-4s.
2. If betball fixtures changed → rebuilds `data/betball.json` and writes it
   to the KV namespace (runtime source for `/betball` once the site reads
   from the reader Worker — phase 2).
3. If core data changed (debounced: min 1h between builds, max 8/day) →
   calls the Pages Deploy Hook so the site rebuilds fully fresh
   (`export-all` + all generators run in the Pages build via `build:pages`).

Heavy jobs (match details, ideal7, boards, export-all) stay in the Pages
build on purpose: a cron function must finish in 30s and stay cheap.

## Setup (browser only, no CLI, ~20 min)

### 1. Netlify site (free, no card needed)
1. Sign up at netlify.com → **Add new site → Import an existing project** →
   GitHub → `JSyenda/ffl-cron`.
2. Build settings: command `echo ok`, publish directory `site`,
   functions directory `functions` (all prefilled from `netlify.toml` —
   just verify). This repo contains no framework code, so Netlify deploys
   it as-is with zero plugins.
3. Deploy. Open **Functions** → `ffl-refresh` shows a **Scheduled** badge
   with the next run time.

### 2. KV namespace + API token (Cloudflare dashboard, no card needed)
1. **Workers & Pages** → **KV** → Create namespace `ffl-data`.
2. **Manage Account → API Tokens** → Create token from the
   **Workers KV Storage Read+Write** template (or a custom token with
   `Workers KV Storage: Read` + `Write` on this namespace). Copy the token.
3. In the same token screen note your **Account ID**.

### 3. Reader Worker (Cloudflare dashboard, no card needed)
1. **Workers & Pages** → Create → Worker → Deploy, then **Edit code**.
2. Delete the template, paste the full contents of `reader-worker.js`,
   **Save & Deploy**.
3. **Settings → Bindings → KV Namespace**: add binding, variable name
   `BETBALL_KV`, namespace `ffl-data`.
4. Note the worker's URL, e.g. `https://ffl-betball.<account>.workers.dev`.
   The JSON will live at `<that-url>/data/betball.json`.

### 4. Env vars (Netlify site → Settings → Environment variables)
- `MONGODB_URI` — same value as the GitHub secret.
- `CF_ACCOUNT_ID`, `CF_API_TOKEN`, `KV_NAMESPACE_ID`
  (namespace ID from the KV page URL).
- `DEPLOY_HOOK_URL` — Pages project → Settings → Builds → Deploy Hook
  (create one for `main`). Optional until Pages↔GitHub is connected; without
  it the function logs "hook disabled" and still refreshes betball→KV.
- Optional: `HOOK_MIN_INTERVAL_MS` (default `3600000`),
  `HOOK_MAX_PER_DAY` (default `8`).

### 5. Verify (no CLI)
Functions → `ffl-refresh` → **Run now** → check **Logs**, then read
`<reader-worker-url>/data/betball.json` in a browser: it must show the
fixtures JSON. The next scheduled ticks only rewrite it when data changed.

## Daily traffic report in Discord (`ffl-stats`)

`functions/ffl-stats.mjs` is a second Netlify scheduled function (daily at
08:00 UTC = 09:00 Spain in winter) that reads **Cloudflare Web Analytics**
for `futsalfusionleague.pages.dev` and posts a summary embed to a Discord
channel: visits and pageviews for yesterday (vs the day before), top pages,
countries and referrers.

It also shows the **server-side page view counter** from the site
(`/api/stats/daily`, D1 database `ffl-pageviews` with binding `PAGEVIEWS`,
written by `ffl-full/functions/_middleware.ts` on every HTML request). That
counter runs on the server, so it includes visitors whose adblocker blocks
the Web Analytics beacon. The embed is written in plain language and shows:
total page views (server counter, includes everyone), page views without an
adblocker (what Cloudflare sees), and the estimated adblock difference
(`servidor − Web Analytics`), plus top pages, countries and referrers. It
reads both yesterday and the day before from the counter so the comparison
is consistent. The endpoint is protected with the `GW_SECRET` already shared
by both projects; optional `STATS_SECRET` overrides it and `STATS_URL`
overrides the endpoint.

Prerequisite: Web Analytics enabled on the Pages project
`futsalfusionleague` (Workers & Pages → project → Metrics → Enable under
Web Analytics). Cloudflare injects the beacon on the **next deployment** of
the site; until then there is no data and the message says so.

### Setup
1. Discord: open the target channel → **Edit Channel → Integrations →
   Webhooks → New Webhook** (or Server Settings → Integrations → Webhooks),
   name it (e.g. `FFL Stats`), **Copy Webhook URL**. Treat the URL as a
   secret (anyone with it can post in that channel).
2. Netlify (site `ffl-cron`) → **Site configuration → Environment variables**:
   - `DISCORD_STATS_WEBHOOK` — the Discord webhook URL (required).
   - `CF_ANALYTICS_TOKEN` — Cloudflare API token with
     **Account → Account Analytics → Read** (create a new token, or add that
     permission to the existing one). If omitted, the function falls back to
     `CF_API_TOKEN` (the KV token may not have analytics permission).
   - `CF_ACCOUNT_ID` (already set) and optionally `CF_WA_SITE_TAG`
     (defaults to the `futsalfusionleague.pages.dev` Web Analytics tag).
3. Deploy `ffl-cron` (push to `main` or trigger a deploy) so the new
   function and env vars are loaded.
4. Verify: Netlify → **Functions → `ffl-stats` → Run now** → check **Logs**
   and the Discord channel. The next runs happen daily at 08:00 UTC.

## Offline tests (no credentials)

```bash
npm install   # once, for the offline tests
node tests/test-refresh.mjs
node tests/test-stats.mjs
```

- `test-refresh.mjs`: 29 checks — fixtures build (mixed ObjectId/numeric
  ids), deterministic output, idempotent skip, change detection, hook
  gating/debounce/daily cap, tierlists fallback name, timeout guard.
- `test-stats.mjs`: 56 checks — UTC dates, GraphQL query building and input
  validation, response parsing, simplified Discord embed formatting (total /
  without adblock / with adblock, countries, referrers), `runStats` with a
  fake fetch (four calls: Cloudflare GraphQL, counter for yesterday, counter
  for the day before, Discord webhook; auth, fallbacks, webhook validation,
  error handling).

## Notes
- Atlas needs NO changes (no Data API — it was sunset by MongoDB in 2025;
  the driver connects from Netlify exactly like it did from Actions, so the
  existing `0.0.0.0/0` network rule already covers it).
- Every push to `main` redeploys this Netlify placeholder too (seconds,
  harmless).
