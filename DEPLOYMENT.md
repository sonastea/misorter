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
(binding `CACHE`). Admin sign-in is Cloudflare Access (see below).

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
an hour). Every KV write of the pool, a list or the notice schedule is
re-checked against the D1 primary after the put and dropped if the data
changed meanwhile (a list deleted, a notice saved or removed), so a slow
write can't bring back a deleted list or an older notice. Other locations
can still serve a value they read in the last 60 seconds (KV's read cache).
The cron deploys with `wrangler deploy`; test it locally with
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

### Admin sign-in (Cloudflare Access)

The admin dashboard and its API (`/admin`, `/admin/trpc`) sit behind
Cloudflare Access (Zero Trust; free for up to 50 users). Access shows its own
login page; the Worker verifies the signed token Access attaches to each
request (`src/backend/auth.ts`). There is no `/login` form any more.

One-time setup:

1. **Zero Trust** → **Access controls** → **Applications** → **Add an
   application** → **Self-hosted**.
2. Add two public hostnames (one application, so one AUD tag):
   `misorter.com` with path `admin`, and `*.preview.misorter.com` with path
   `admin` (branch Previews).
3. Add an **Allow** policy that includes your email (login method: one-time
   PIN, or another identity provider). Pick a session duration.
4. Copy the application's **Audience (AUD) tag** (application → Additional
   settings) into `ACCESS_AUD` in both `vars` and `previews.vars` of
   `wrangler.jsonc`, and commit it. It is not a secret. `ACCESS_TEAM_DOMAIN`
   is `https://<team>.cloudflareaccess.com`.

Deploys are blocked while `ACCESS_AUD` is empty
(`scripts/check-access-config.ts`, first step of `bun run deploy:ci`).

Rollout order, so you can't lock yourself out: create the Access application
first (harmless with any code version), then deploy, sign in at
`https://misorter.com/admin/dashboard`, and only then remove old auth
settings. Sign out: `/cdn-cgi/access/logout`. Revoke sessions: Zero Trust →
**Access controls** → **Applications** (or users) → **Revoke**.

Local development: `bun dev` is not behind Access. `ACCESS_DEV_EMAIL` in
`env.dev` signs requests to localhost in as that address; it is ignored on any
other host and is rejected anywhere else in `wrangler.jsonc`. On localhost,
**Sign out** goes to the home page (Access's logout URL only exists in
production).

### Step 2: Set Environment Variables

#### Optional: featured refresh heartbeat

Create a paused **Push** monitor in Uptime Kuma with a 25,200-second
interval (seven hours) and zero retries. Store its HTTPS push URL as
`UPTIME_KUMA_CRON_URL` in **Workers & Pages → misorter → Settings →
Variables and Secrets → Add → Secret**, or paste it at the prompt:

```bash
wrangler secret put UPTIME_KUMA_CRON_URL --env=""
```

Keep the URL private and unset in previews and development. After deploying,
resume the monitor and verify a heartbeat after the next six-hour cron run.
Only successful scheduled refreshes send a push. Manual refreshes and
rate-limit cleanup are independent. A missing heartbeat may also mean the
push failed: check Workers Logs for `Uptime Kuma did not confirm`.

#### Optional: restrict admin emails

Cloudflare Access is always required in production. Leave `ADMIN_EMAILS`
unset or blank to accept every user verified by the admin Access application.
To restrict the dashboard and protected procedures further, enter a
comma-separated list of full addresses, such as `admin@example.com, ops@example.com`.
Matching ignores case and surrounding spaces. Include your own verified
address before saving. Localhost development sign-in is unchanged.

Use **Workers & Pages → misorter → Settings → Variables and Secrets → Add →
Secret** for production, or enter the list at the Wrangler prompt:

```bash
wrangler secret put ADMIN_EMAILS --env=""
wrangler preview base-config secret put ADMIN_EMAILS # optional, future previews
```

Production and previews are independent. To return to Access-only checks,
remove the secret in the dashboard or run `wrangler secret delete ADMIN_EMAILS --env=""`.

#### Optional: admin audit and operational failures to self-hosted SigNoz

The same `SIGNOZ_LOGS_ENDPOINT` sends selected failures directly to SigNoz.
No Cloudflare log export is needed. Failure records contain a fixed event
name in `body`, the operation and, when available, `cf.ray`. They omit
inputs, SQL, provider messages and stack traces. Successful public calls,
client errors and rate-limit responses do not generate operational events.

The three rules filter on `service.name = 'misorter'` and count matching
records in total every minute, with repeat notifications off and **Signoz
Telegram** as the channel:

| Rule | Log body | Threshold |
| --- | --- | --- |
| API errors | `api.error` or `api.storage_error` | ≥5 in 5 minutes |
| Storage failures | `storage.error` or `api.storage_error` | ≥5 in 10 minutes |
| Support email failed | `support.email_failed` | ≥1 in 10 minutes |

A D1 failure that surfaces as an API error can count toward both rules.
Storage alerts also cover background failures and KV fallbacks. A support
delivery alert means the submission was saved but email delivery could
not be confirmed. Check D1 before asking the user to resend. If export
itself fails, check Workers Logs for `Operational log export failed`.

On Prism, open **Coolify → Administrator → production → SigNoz service →
Environment Variables** and copy the token under the `# misorter` label in
`OTLP_PUBLIC_TOKENS`. This is an ingestion credential, not the SigNoz dashboard
API key. Set `SIGNOZ_LOGS_ENDPOINT`
in **Workers & Pages → misorter → Settings → Variables and Secrets → Add →
Secret**, or use Wrangler:

```bash
wrangler secret put SIGNOZ_LOGS_ENDPOINT --env=""
```

Paste a single JSON object at the prompt. Use a plain HTTPS URL without
credentials, query string or fragment. The Worker adds `Bearer ` to the token.

```json
{"url":"https://signoz-http.sonastea.com/v1/logs","token":"replace-with-collector-token"}
```

#### Direct admin notifications to Telegram

**Before pushing to `master`:** check both SigNoz admin rules below. Only
sessions and writes with `off` or `failed` delivery should trigger a
fallback. Keep `SIGNOZ_LOGS_ENDPOINT` for
audit history and fallback alerts. Telegram also works on its own.

**After Workers Builds deploys the commit:** if not already set, add the
single production secret `ADMIN_TELEGRAM` in **Workers & Pages → misorter →
Settings → Variables and Secrets → Add → Secret**, or run the following
command (it deploys the secret immediately):

```bash
bunx wrangler secret put ADMIN_TELEGRAM --env=""
```

At the prompt, paste a single JSON object with the bot and destination from
**Signoz Telegram**. Use numeric IDs and omit `messageThreadId` outside a topic.

```json
{"botToken":"123456:replace-with-bot-token","chatId":-1001234567890,"messageThreadId":7}
```

Keep both audit secrets unset in development and previews. Each newly observed
verified Access token and each authenticated mutation (including failures)
gets a separate direct Telegram send. Direct messages and SigNoz audit records
include the time, action, outcome, country and masked network (IPv4 /24 or
IPv6 /48). Only SigNoz records include the Access subject ID. Treat masked
networks and subject IDs as potentially identifying.
Successful notice changes include the previous and new text when present,
including scheduled notices. List deletions include the deleted labels.
Reads are audit-only. Successful `listing.featuredStatus` checks are skipped
because the dashboard polls every minute; errors are still logged.

**Verify:** open `/admin` with a fresh Cloudflare Access session. Expect a
direct Telegram session message. In SigNoz Logs, filter by
`service.name = 'misorter' AND body = 'admin.session observed success'` and
check for `admin.telegram = 'sent'`. After the five-minute alert window,
confirm there was no fallback for that session or alert for dashboard reads.
Expand a record for `client.geo.country.iso_code`,
`client.ip_masked`, `notice.action`, `notice.previous`, `notice.new`,
`listing.deleted_labels` and `admin.telegram`. Check Worker logs for
`Admin audit export failed`, `Admin Telegram delivery failed` or
`Admin Telegram delivery unknown`.

Route both SigNoz alerts to **Signoz Telegram** only, with resolved and repeat
messages off. Keep admin IDs and network details out of SigNoz fallback
notification labels and templates.

- New session: `service.name = 'misorter' AND admin.kind = 'session' AND admin.telegram IN ('off', 'failed')`.
  Group by `admin.telegram`. This marks first API use of a verified Access
  token. A hashed KV marker expires with the token. Concurrent
  requests can duplicate events and renewals can trigger another alert. For
  actual authentication attempts, use Cloudflare Access authentication logs.
- Admin write fallback: `service.name = 'misorter' AND admin.kind = 'mutation' AND admin.telegram IN ('off', 'failed')`.
  Group by `admin.action` and `admin.outcome`.

Use `count() > 0` at least once over 5 minutes, evaluated every 15 seconds.
Both rules exclude `sent` (Telegram accepted the message) and `unknown`
(timeout, network error or unreadable acknowledgement). An `unknown` send
is never retried or sent through the fallback. This avoids a duplicate but
can miss an alert if Telegram did not receive it. `failed` means the Worker
could not prepare the message or Telegram explicitly rejected it. A short
rate limit is retried once. `off` covers disabled direct sends. `audit_only`
marks reads (previously `grouped`).

#### Public OTLP ingestion on Prism

The SigNoz collector has a second receiver, `otlp/public` (port 4319), that
requires a bearer token. Traefik routes `https://signoz-http.sonastea.com`
`/v1/logs`, `/v1/traces` and `/v1/metrics` to it, with a rate limit per
`CF-Connecting-IP`. It accepts OTLP/HTTP JSON and Protobuf (gRPC is not
exposed), up to 8 MiB per request. NetBird clients keep using the
unauthenticated receivers on 4317/4318.

Tokens live in the SigNoz service's multi-line `OTLP_PUBLIC_TOKENS` variable:
one token per line, with lines starting with `#` as labels. Labels are never
accepted as tokens. Avoid quote characters in the value. To add, rotate or
revoke an app:

1. Generate a token (`openssl rand -hex 32`) and add a `# app-name` line plus
   the token to `OTLP_PUBLIC_TOKENS`.
2. Redeploy the SigNoz stack. Coolify recreates every container, so ingestion
   and the dashboard pause for a few minutes. ClickHouse data is kept.
3. Clients send `Authorization: Bearer <token>`. Standard SDKs can use
   `OTEL_EXPORTER_OTLP_ENDPOINT=https://signoz-http.sonastea.com` with
   `OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer%20<token>`.

Any valid token may report any `service.name`, so give tokens only to apps you
control. A leaked token can write telemetry but cannot read anything; remove
its line and redeploy to revoke it.

#### Required application secrets

The Worker requires these secrets at runtime:

- `RESEND_API_KEY` - Resend API key for email delivery
- `SUPPORT_FROM_EMAIL` - Email address to send support emails from
- `SUPPORT_TO_EMAIL` - Email address to receive support emails
- `TWITCH_CLIENT_ID` - Twitch OAuth client ID (same value as frontend `VITE_CLIENT_ID`)
- `TWITCH_CLIENT_SECRET` - Twitch OAuth client secret (server-only, never `VITE_`-prefixed)

Production and branch Previews keep **separate** secrets. Set each one for
both.

**Option A: Wrangler (prompts for each value)**

```bash
# Production
wrangler secret put TWITCH_CLIENT_ID
wrangler secret put TWITCH_CLIENT_SECRET
wrangler secret put RESEND_API_KEY
wrangler secret put SUPPORT_FROM_EMAIL
wrangler secret put SUPPORT_TO_EMAIL

# Previews Base: copied into every NEW branch Preview when it is created.
# Changing a Base secret later does not update existing Previews.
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
- `VITE_API_URL` - leave **unset or empty**. The app calls same-origin
  `/trpc` and `/admin/trpc`; setting this points the browser at another host,
  which bypasses Cloudflare Access and breaks admin sign-in.

**Local builds (`bun run deploy`, `bun run deploy:preview`)**: put them in
`.env` (see `.env.example`).

**Workers Builds (Git integration)**: Cloudflare Dashboard → **Workers &
Pages** → `misorter` → **Settings** → **Build** → **Variables and
secrets**, add `VITE_CLIENT_ID`.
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
- **Build watch paths** (Settings → Build → Build watch paths): include `*`;
  exclude files that never reach the Worker build, such as docs, `tests/*`,
  the Playwright and ESLint configs, `drizzle/*`, dev-only scripts and
  `.github/*` (CI workflow and Renovate config). A push that only touches
  excluded paths skips the build and deploy. Keep build inputs included:
  `package.json`, `bun.lock`, `bunfig.toml`, `wrangler.jsonc`, `migrations/`
  and `.node-version`, which Workers Builds reads to choose the build's
  Node.js version.

Workers Builds names each Preview after its branch and comments the URL on
GitHub pull requests.

### Automated migrations on deploy

A push to `master` runs, in order, stopping at the first failure:

1. `bun test`: unit tests, including `tests/api/migrations.test.ts`, which
   applies every migration in `migrations/` to a SQLite database with data
   and checks the results. A failing test stops the build before anything
   touches D1.
2. `bun run build`
3. `wrangler d1 migrations apply DB --remote --force`: applies pending
   migrations (a no-op when there are none). A failing migration stops the
   deploy, so the previous Worker version keeps serving. The build log
   timestamps this step, which is the restore point (see below).
4. `wrangler deploy`

Migrations run before the new code goes live, so write them to be
backward-compatible with the version still serving: add columns with
defaults or new tables first, and remove old ones in a later deploy.

**After a rollout: post-cutover check.** Until the new version has fully
taken over, the previous one keeps serving. A version that predates the
current delete can remove a list but leave its Item and Visit rows (after the
one-time cleanup migration has already run), and it doesn't drop the KV keys
only newer versions write (`list:v1:<label>`, `featured:v2:candidates`), so a
list it deletes can keep being served from KV until the entry expires. Once
the deploy has finished, check for both, read-only:

```bash
bun run db:post-cutover -- --remote          # production
bun run db:post-cutover -- --remote --env dev
bun run db:post-cutover                      # local state under .wrangler/
```

It reports orphaned rows and cached lists (both key formats) whose list no
longer exists. Add `--sweep` to remove them; that re-runs the cleanup
migration's statements, deletes those KV keys and drops the featured pool
(the next request re-ranks it). The sweep is idempotent, so run it again after
any rollout that overlapped list deletes. The remote check lists every KV key
and reads D1 once per 90 cached lists; it needs a Wrangler login with D1 and
KV access.

The build token needs D1 permissions (migrations) in addition to
Workers deploy. Pushes that only change `migrations/` trigger a build (it is
not in the build watch exclusions).

**Restoring after a bad migration:** in the build log, take the time of the
`migrations apply` line (just before the migration ran), then

```bash
wrangler d1 time-travel restore misorter --timestamp=<RFC3339 or Unix time>
```

Time Travel keeps 7 days on Workers Free and 30 days on Workers Paid. This
overwrites the database in place (in-flight queries are cancelled), and
prints a bookmark to undo the restore. Roll back the Worker version in the
dashboard (Workers & Pages → `misorter` → Deployments) if the code also needs
to go back.

## D1 backups and recovery

Use `bun install` and `bunx wrangler login` from the repository root.
The following commands export **production** `misorter` (schema and data)
to the private Standard R2 bucket `misorter-backups`. D1 briefly blocks
other queries during an export. KV is a cache and isn't backed up.
Rate-limit counter rows are left out because their keys hold client IPs; the
empty table is kept. Support messages and email addresses are included.

| Command                        | R2 prefix     | R2 retention | Local copy            |
| ------------------------------ | ------------- | ------------ | --------------------- |
| `bun run db:backup`            | `manual/`     | 365 days     | `~/Backups/misorter/` |
| `bun run db:backup migrations` | `migrations/` | 90 days      | `~/Backups/misorter/` |
| `bun run db:backup daily`      | `daily/`      | 90 days      | None                  |

Run `migrations` **before merging** a destructive change: Workers Builds
applies migrations automatically on deploy. The backup is a separate step.
Each run creates a UTC-timestamped `.sql.gz`, restores it into in-memory
SQLite, checks integrity and core tables, then downloads the R2 object and
compares every byte. Look for `Verified misorter-backups/...`. Failures exit
nonzero. Local copies contain private data and do not expire automatically.

**Scheduling:** nothing in this repository runs backups on a schedule.
`daily` is for a local scheduler, which needs this machine awake, the
checkout with its dependencies and a working Wrangler login. Check
**R2 → misorter-backups → Objects → daily/** for the latest verified run.

**Optional missed-backup alert:** create a **Push** monitor in Uptime Kuma
with a 100,800-second interval (28 hours) and zero retries. Set its HTTPS push
URL as `BACKUP_HEARTBEAT_URL` in your local `.env`. Only a verified `daily` run
calls it. If the call fails, the backup still succeeds and logs a warning.

### Restore drill

Download a trusted object from **R2 → misorter-backups → Objects** or use
Wrangler with the exact key printed at backup time. Test periodically and
after schema changes. These commands do not change production:

```bash
umask 077
key='daily/misorter-REPLACE-WITH-TIMESTAMP.sql.gz'
dir=$(mktemp -d)
bunx wrangler r2 object get "misorter-backups/$key" --remote --file "$dir/backup.sql.gz"
bun run db:backup verify "$dir/backup.sql.gz"
```

For a persistent test restore, use that fresh temporary directory as
isolated local D1 state. Stop on errors and remove the directory after use.

```bash
gzip -dc "$dir/backup.sql.gz" > "$dir/restore.sql"
bunx wrangler d1 execute misorter --local --persist-to "$dir/state" --file "$dir/restore.sql"
bunx wrangler d1 execute misorter --local --persist-to "$dir/state" --command "SELECT count(*) FROM Listing"
```

For an actual incident, prefer Time Travel above for a recent full rollback.
For older backups, import into a **new empty database**, check counts and
migrations, and recover only the needed rows or switch the binding after
validation. Refresh affected KV entries after recovery. R2 is in the same
Cloudflare account as D1; it doesn't protect against loss of the account.

### Bucket provisioning (already configured)

To recreate the setup in an empty account, keep public access disabled,
decline any Worker binding prompt and use these commands once:

```bash
bunx wrangler r2 bucket create misorter-backups --storage-class Standard
bunx wrangler r2 bucket lifecycle add misorter-backups expire-daily daily/ --expire-days 90
bunx wrangler r2 bucket lifecycle add misorter-backups expire-manual manual/ --expire-days 365
bunx wrangler r2 bucket lifecycle add misorter-backups expire-migrations migrations/ --expire-days 90
bunx wrangler r2 bucket lifecycle list misorter-backups
```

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

## Dependency Updates

[Renovate](https://docs.renovatebot.com/) (config in
`.github/renovate.json5`) opens dependency PRs on Monday mornings, and
`.github/workflows/ci.yml` runs lint, typecheck, unit tests, the Worker dry
run and the browser tests on every PR.

- **Minor and patch updates** arrive as one grouped PR and merge
  automatically once every check passes. A merge to `master` deploys to
  production, like any other push.
- **Majors** wait for approval on the Dependency Dashboard issue and are
  merged by hand.
- **drizzle** (`rc` line) gets its own PR, merged by hand.
- **Bun** is pinned by `packageManager` in `package.json`, which Workers
  Builds, CI (`setup-bun`) and Renovate all read. After a Bun update merges,
  match it locally with `bun upgrade` (or the installer with `bun-vX.Y.Z`).
- **Release age**: nothing published in the last 3 days is proposed
  (Renovate) or resolved (`minimumReleaseAge` in `bunfig.toml`, which also
  covers manual `bun add`/`bun update`). Security fixes skip Renovate's wait.

**Urgent patch** (a fix you need before it is 3 days old): update by hand,
overriding the release age for that one command, then open a PR as usual so
CI runs:

```bash
bun add wrangler@^4.173.1 --minimum-release-age=0
```

The override also covers the new version's own fresh dependencies. Until the
release is 3 days old, a plain `bun update` fails on its range floor; wait
it out. Turn on **Dependabot alerts** (Settings → Advanced Security; alerts
only, not Dependabot PRs) to get emailed when a dependency has a known
vulnerability.

**One-time setup**: install the
[Mend Renovate app](https://github.com/apps/renovate) on this repository
only. The config is already committed, so it skips the onboarding PR and
creates the Dependency Dashboard issue on its first run. Renovate merges
its own PRs after checking every status, so no branch ruleset is required.
If you later switch to GitHub auto-merge (`platformAutomerge: true`), add a
ruleset on `master` that requires the CI checks first, or GitHub may merge
PRs with failing tests.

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
