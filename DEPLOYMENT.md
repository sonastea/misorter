# Cloudflare Deployment Guide

This guide explains how to deploy the misorter app to Cloudflare.

## Overview

The whole app is **one** Cloudflare Worker, `misorter`:

- **Frontend**: the Vite build in `dist/`, served as Worker static assets
- **Backend**: the tRPC API under `/trpc`, handled by `src/server/server.ts`

```
                 misorter.com/*  (zone route)
                 <branch>.preview.misorter.com  (branch Previews)
                          │
                          ▼
┌───────────────────────────────────────────────┐
│ Worker: misorter                              │
│                                               │
│  /assets/*, /images/*, ...  → static assets   │
│  browser navigations        → index.html      │
│  /trpc/*                    → tRPC (D1 + KV)  │
└───────────────────────────────────────────────┘
```

Because the frontend and API share one hostname, auth cookies and `/trpc`
calls are same-origin; no CORS setup is needed.

`www.misorter.com` never reaches the Worker: a zone Redirect Rule
(**Rules → Redirect Rules**, "Redirect www.misorter.com to misorter.com")
301s it to `https://misorter.com` with the same path. It runs before Worker
routes and does not depend on Pages. The `www` DNS record must stay proxied
(orange cloud) for the rule to apply.

Routing (see `assets` in `wrangler.jsonc`):

- Requests that match a file in `dist/` are served without running the Worker
  script (free, not billed as Worker requests).
- Browser navigations to client-side routes (`/list/abc`, `/admin/...`) get
  `index.html` without running the Worker script.
- Anything else (tRPC fetches, missing chunks) runs the Worker. Non-`/trpc`
  paths return a plain `404`.

---

## Prerequisites

1. Install dependencies (`bun install`); use the project's Wrangler through
   `bun run` / `bunx wrangler`.
2. Log in to Cloudflare: `bunx wrangler login`
3. Create the D1 database and the KV cache namespace (see Part 1, Step 1)

---

## Part 1: Deploy Backend (Worker)

### Step 1: Configure Wrangler

**D1 database and KV cache**

Lists, visits, notices, support submissions, activity logs and rate-limit
counters live in Cloudflare D1 (binding `DB`). Cached lists live in Workers KV
(binding `CACHE`). Supabase is still used for auth only.

```bash
# Production: copy the printed ids into wrangler.jsonc
# (d1_databases[0].database_id and kv_namespaces[0].id)
wrangler d1 create misorter
wrangler kv namespace create misorter-cache

# Create the tables
bun run db:migrate:remote
```

Bindings are not inherited by Previews or environments, so the `previews`
block and `env.dev` repeat their own ids.

Dashboard alternative: **Storage & Databases → D1 → Create** and
**Storage & Databases → KV → Create namespace**, then copy the ids into
`wrangler.jsonc`.

Local development (`bun dev` → Vite on :3000 proxying `/trpc` to
`wrangler dev --env dev` on :8787) uses the never-deployed `dev` environment,
whose D1 (`misorter-dev`) and KV (`misorter-cache-dev`) bindings are remote
(`"remote": true`), so local dev talks to real Cloudflare resources that are
separate from production. Run `bun run db:migrate:dev` to apply migrations to
it. To simulate them under `.wrangler/` instead, remove `"remote": true` and
run `wrangler d1 migrations apply DB --local --env dev`.

Schema changes: edit `src/db/schema.ts`, run `bun run db:generate` (writes
`drizzle/` and the Wrangler copy in `migrations/`), then apply with the
`db:migrate:*` scripts.

`Listing.itemCount` and `Listing.visitCount` are stored counters for the
admin dashboard, kept current by `listing.create` and each visit. If rows are
ever changed outside the app (for example manual SQL), recompute them:

```bash
wrangler d1 execute DB --remote --command "UPDATE Listing SET itemCount = (SELECT count(*) FROM Item WHERE Item.listingLabel = Listing.label), visitCount = (SELECT count(*) FROM Visit WHERE Visit.listingLabel = Listing.label)"
```

KV starts empty and fills itself on reads. A Cron Trigger (`triggers` in
`wrangler.jsonc`, every 6 hours) re-ranks the featured-list pool into KV
(`src/server/refresh.ts`), so homepage requests normally skip D1. Notices need
no cron: the admin form writes them to KV on every change, and a request
refills the cache on a miss (edits made directly in the database show within
24 hours). The cron deploys with `wrangler deploy`; test it locally with
`wrangler dev --test-scheduled` and
`curl "localhost:8787/__scheduled?cron=0+*/6+*+*+*"`.

**Recommended: D1 read replication.** Public reads (`listing.get`, featured
list items, notices on a cache miss) go through the D1 Sessions API
(`getReadDb()` in `src/db/client.ts`), so with replication enabled they are
served by the nearest replica instead of the single primary region. Without
it they read the primary, as before. Enable it with:

```bash
curl -X PUT "https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/d1/database/<DATABASE_ID>" \
  -H "Authorization: Bearer <API_TOKEN with D1 Edit>" \
  -H "Content-Type: application/json" \
  -d '{"read_replication": {"mode": "auto"}}'
```

Dashboard alternative: **Storage & Databases → D1 → misorter → Settings →
Read replication → Enable**.

**Optional: `bun run db:studio`** needs `CLOUDFLARE_ACCOUNT_ID`,
`CLOUDFLARE_DATABASE_ID` and `CLOUDFLARE_D1_TOKEN` (API token with D1 Edit) in
your local `.env`. These are local-only; do not upload them as Worker secrets.

### Step 2: Set Environment Variables

The Worker requires these secrets at runtime:

- `RESEND_API_KEY` - Resend API key for email delivery
- `SUPPORT_FROM_EMAIL` - Email address to send support emails from
- `SUPPORT_TO_EMAIL` - Email address to receive support emails
- `VITE_SUPABASE_URL` - Supabase project URL
- `VITE_SUPABASE_KEY` - Supabase anon/public key
- `TWITCH_CLIENT_ID` - Twitch OAuth client ID (same value as frontend `VITE_CLIENT_ID`)
- `TWITCH_CLIENT_SECRET` - Twitch OAuth client secret (server-only, never `VITE_`-prefixed)

Production and branch Previews keep **separate** secrets. Set each one for
both.

**Option A: Wrangler (prompts for each value)**

```bash
# Production
wrangler secret put VITE_SUPABASE_URL
wrangler secret put VITE_SUPABASE_KEY
wrangler secret put TWITCH_CLIENT_ID
wrangler secret put TWITCH_CLIENT_SECRET
wrangler secret put RESEND_API_KEY
wrangler secret put SUPPORT_FROM_EMAIL
wrangler secret put SUPPORT_TO_EMAIL

# Previews Base: copied into every NEW branch Preview when it is created.
# Changing a Base secret later does not update existing Previews.
wrangler preview base-config secret put VITE_SUPABASE_URL
wrangler preview base-config secret put VITE_SUPABASE_KEY
wrangler preview base-config secret put TWITCH_CLIENT_ID
wrangler preview base-config secret put TWITCH_CLIENT_SECRET
wrangler preview base-config secret put RESEND_API_KEY
wrangler preview base-config secret put SUPPORT_FROM_EMAIL
wrangler preview base-config secret put SUPPORT_TO_EMAIL

# One existing Preview only (defaults to the current git branch)
wrangler preview secret put SECRET_NAME --name <preview>
```

**Option B: From .env file (one-liners)**

```bash
source .env && echo "$VITE_SUPABASE_URL" | wrangler secret put VITE_SUPABASE_URL
source .env && echo "$VITE_SUPABASE_KEY" | wrangler secret put VITE_SUPABASE_KEY
source .env && echo "$TWITCH_CLIENT_ID" | wrangler secret put TWITCH_CLIENT_ID
source .env && echo "$TWITCH_CLIENT_SECRET" | wrangler secret put TWITCH_CLIENT_SECRET
source .env && echo "$RESEND_API_KEY" | wrangler secret put RESEND_API_KEY
source .env && echo "$SUPPORT_FROM_EMAIL" | wrangler secret put SUPPORT_FROM_EMAIL
source .env && echo "$SUPPORT_TO_EMAIL" | wrangler secret put SUPPORT_TO_EMAIL
# Repeat with `wrangler preview base-config secret put` for Previews.
```

**Option C: Cloudflare Dashboard**

**Workers & Pages** → `misorter` → **Settings** → **Variables and
Secrets** for production. Preview secrets are managed on the same Worker's
Previews settings.

Note that `wrangler secret put` / `delete` deploys a new production version
immediately.

```bash
wrangler secret list          # view production secrets
wrangler secret delete NAME   # delete a production secret
```

---

## Part 2: Deploy Frontend (static assets)

The frontend ships inside the same Worker; there is no separate frontend
deployment.

### Step 1: Configure Environment Variables

`VITE_*` variables are inlined by Vite at **build** time, so they must be
present wherever `bun run build` runs:

- `VITE_CLIENT_ID` - Twitch OAuth client ID (public; the secret stays server-side)
- `VITE_SUPABASE_URL` - Supabase project URL
- `VITE_SUPABASE_KEY` - Supabase anon/public key
- `VITE_API_URL` - leave **unset or empty**. The app calls same-origin
  `/trpc`; setting this points the browser at another host and breaks
  cookie auth.

**Local builds (`bun run deploy`, `bun run deploy:preview`)**: put them in
`.env` (see `.env.example`).

**Workers Builds (Git integration)**: Cloudflare Dashboard → **Workers &
Pages** → `misorter` → **Settings** → **Build** → **Variables and
secrets**, add `VITE_CLIENT_ID`, `VITE_SUPABASE_URL` and `VITE_SUPABASE_KEY`.
These are build variables, separate from the runtime secrets in Part 1.

### Step 2: Build and Deploy

```bash
# Production: build dist/ and deploy the Worker (frontend + API)
bun run deploy

# Branch Preview: build dist/ and create/update the Preview for the current
# git branch at https://<branch>.preview.misorter.com
bun run deploy:preview

# Dry run (build + bundle, no upload)
bun run build:worker
```

**Workers Builds settings** (if the repo is connected):

- **Build command**: `bun run build:ci` (unit tests, then the Vite build)
- **Deploy command**: `bun run deploy:ci`
- **Preview command**: `npx wrangler preview`
- **Preview Builds**: enabled for non-production branches

Workers Builds names each Preview after its branch and comments the URL on
GitHub pull requests.

### Automated migrations on deploy

A push to `master` runs, in order, stopping at the first failure:

1. `bun test`: unit tests, including `tests/api/migrations.test.ts`, which
   applies every migration in `migrations/` to a SQLite database with data
   and checks the results. A failing test stops the build before anything
   touches D1.
2. `bun run build`
3. `wrangler d1 time-travel info DB`: prints the current Time Travel
   bookmark into the build log. That is the restore point from just before
   the migration.
4. `wrangler d1 migrations apply DB --remote --force`: applies pending
   migrations (a no-op when there are none). A failing migration stops the
   deploy, so the previous Worker version keeps serving.
5. `wrangler deploy`

Migrations run before the new code goes live, so write them to be
backward-compatible with the version still serving: add columns with
defaults or new tables first, and remove old ones in a later deploy.

The build token needs D1 permissions (time travel, migrations) in addition to
Workers deploy. Pushes that only change `migrations/` trigger a build (it is
not in the build watch exclusions).

**Restoring after a bad migration:** copy the bookmark from the build log,
then

```bash
wrangler d1 time-travel restore misorter --bookmark=<bookmark from the log>
```

This overwrites the database in place (in-flight queries are cancelled), and
prints a bookmark to undo the restore. Roll back the Worker version in the
dashboard (Workers & Pages → `misorter` → Deployments) if the code also needs
to go back.

---

## Branch Previews

Each branch gets its own Preview of `misorter` (frontend and API on the
same host) at `https://<branch>.preview.misorter.com`. Several Previews can
run at once (for example, one per agent branch).

- **Data**: the `previews` block on `master` (the Previews Base) binds the
  **production** D1 database and KV cache, for UI experiments against real
  data. A branch with backend or schema changes should instead point its own
  `previews` block at `misorter-dev` / `misorter-cache-dev` (the ids under
  `env.dev`), run `bun run db:migrate:dev` first, and **revert that block
  before merging** so `master` keeps the production Base.
- **Domain**: `preview.misorter.com` is a Worker custom domain with
  `previews_enabled: true, enabled: false`; Cloudflare issues a wildcard
  record and certificate for `*.preview.misorter.com`. The bare
  `preview.misorter.com` does not serve production traffic.
- **Visibility**: Previews are public. `public/_headers` adds
  `X-Robots-Tag: noindex` to assets on `*.preview.misorter.com`. Put
  Cloudflare Access in front of `*.preview.misorter.com` if they need to be
  private.
- **Twitch polls**: Twitch only accepts exact, registered redirect URIs, and
  the app uses the current origin. Twitch sign-in on a Preview works only if
  that Preview's hostname is registered in the Twitch developer console.
- **Cron Triggers and queue consumers** do not run on Previews.

```bash
bunx wrangler preview --name <name>   # Preview with an explicit name
bunx wrangler preview delete --name <name>
```

---

## Monitoring & Logs

```bash
wrangler tail
```

Or in the Cloudflare Dashboard → **Workers & Pages** → `misorter` → **Logs**.

---

## Troubleshooting

### Frontend can't reach the API

1. Make sure `VITE_API_URL` was empty at build time (requests should go to
   `/trpc` on the same host).
2. Check Worker logs: `wrangler tail`

### Old tabs fail to load a chunk after a deploy

Each Worker version serves only its own assets, so a tab opened before a
deploy can request a chunk the new version no longer has. That request gets a
plain `404` from the Worker. The deferred feature loaders
(`src/utils/feature-loaders.ts`) retry the entry URL; other failures need a
page refresh.

### Worker errors

1. Check secrets are set: `wrangler secret list` (production) and the
   Previews secrets for branch Previews
2. View logs: `wrangler tail`
3. Test locally: `bun dev`

### Database connection issues

- Ensure the `DB` binding in `wrangler.jsonc` has the right `database_id` for
  production, the `previews` block, or `env.dev`
- Confirm migrations are applied: `wrangler d1 migrations list DB --remote`

---

## Cost

- Static asset requests (JS, CSS, images, `index.html` for navigations) are
  free and unlimited, and do not count as Worker requests.
- `/trpc` requests are billed as Worker requests (free tier: 100,000/day;
  Workers Paid: $5/month base).

---

## Need Help?

- [Workers static assets](https://developers.cloudflare.com/workers/static-assets/)
- [Workers Previews](https://developers.cloudflare.com/workers/previews/)
- [tRPC Fetch Adapter](https://trpc.io/docs/server/adapters/fetch)
