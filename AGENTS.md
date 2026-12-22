# AGENTS Guide

## General Principles

### Type Safety and Error Handling

- Avoid using the `any` type.
- Use `TRPCError` for expected client-facing API failures, and reserve raw thrown errors for unexpected/internal faults.

### Runtime and Infrastructure

- Keep Cloudflare Workers runtime constraints in mind (the app is hosted on Workers): avoid long-lived request-bound I/O assumptions, and follow `src/db/client.ts` by using `getDb()` per request. Bindings (D1 `DB`, KV `CACHE`) are registered in `src/server/server.ts` and read through `getBinding()`.
- Initialize anything that needs a binding lazily (for example `getCache()`), since bindings are only available once the Worker has registered them. Check required env vars before first use. Resend is called over its REST API with `fetch`; the SDK was left out to keep the Worker small.
- For non-blocking side effects (cache updates, emails, analytics), prefer `ctx.waitUntil(...)` so mutations can return quickly; log and swallow background failures.
- For any mutation that changes or deletes cached entities, always invalidate/delete related cache keys (including not-found cleanup paths) to prevent stale data.

### API and Imports

- Validate tRPC inputs with `valibot` schemas and derive types from them where possible. Prefer hand-written schemas over `createInsertSchema` from `drizzle-orm/valibot`, which adds about 10 KiB to the Worker.
- Prefer `@/` path aliases for internal imports instead of long relative paths.

### CSS Consistency

- In `src/styles/globals.css`, keep dark-theme overrides and responsive `@media` rules near their related base styles, and avoid splitting them into distant duplicate sections when possible.
- Styles used only by a deferred feature live in that feature's stylesheet, imported by its entry component so they load with it: `src/styles/sort.css` (`Sort.tsx`: sorting, results, history, PNG export, Twitch poll), `src/styles/import.css` (`ListImportDialog.tsx`) and `src/styles/admin.css` (admin views). Rules shared with the editor, other dialogs or the homepage (for example `.transfer-*`, `.home-*`, `.listPager` and the `.sort-key` chip) stay in `globals.css`. The same locality rules apply in each file.

## Project Structure

- `src/client/`: frontend entrypoint and router bootstrap.
- `src/routes/`: TanStack Router file-based routes.
- `src/components/`: reusable UI components.
- `src/styles/globals.css`: global tokens, light/dark theme variables, and shared component classes; `sort.css`, `import.css` and `admin.css` hold feature-only styles.
- `src/backend/`: tRPC context and routers.
- `src/server/`: worker-side server handlers.
- `src/utils/`: shared utilities.
- `src/db/`: database schema and data helpers.

## Routing and Generated Files

- Add and update pages under `src/routes/`.
- Do not hand-edit generated route artifacts; treat `src/routeTree.gen.ts` as generated output.

## Styling and Theme Rules

- Follow the existing theme variables from `src/styles/globals.css`.
- Prefer existing color tokens (for example `--color-text-primary`, `--color-bg-secondary`, `--color-text-once`) over hard-coded colors.
- Build light/dark-compatible UI by using existing variables and adding dark overrides when necessary.
- Avoid inline styles for new route screens and components; add prefixed classes in `src/styles/globals.css`, or in the feature stylesheet when only that feature uses them.

## Component Rules

- Use `@headlessui/react` primitives for interactive UI (dialogs, tabs, popovers, buttons, fields/inputs).
- Keep behavior in TSX and visual styling in shared CSS classes aligned with existing naming conventions.

## Auth Route Expectations

- Admin sign-in is Cloudflare Access in front of `/admin`. Protected procedures use `protectedProcedure`, which verifies the Access token (`Cf-Access-Jwt-Assertion`) in `src/backend/auth.ts`; never trust a cookie or header without that verification.
- Admin pages call the API under `/admin/trpc` (behind Access); public pages use `/trpc`. Keep admin UI under `/admin`.
- When an admin page has no session, show `SignInRequired` (a full page load back through Access); never redirect or reload automatically.
- `ACCESS_DEV_EMAIL` (localhost-only sign-in for `bun dev`) belongs only in `env.dev` of `wrangler.jsonc`.

## Adding New Environment Variables

When adding new environment variables:

1. Add them to `.env.example` with a descriptive comment
2. Update `DEPLOYMENT.md`:
   - Backend-only vars: add to "Part 1: Deploy Backend" → "Step 2: Set Environment Variables"
   - Frontend vars: add to "Part 2: Deploy Frontend" → "Step 1: Configure Environment Variables"
   - Include both wrangler secret commands and Cloudflare Dashboard instructions
