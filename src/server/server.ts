import { createContext, WorkerContext } from "@/backend/context";
import { Env, setBindings } from "@/utils/bindings";
import { refreshEdgeCaches } from "@/server/refresh";
import { appRouter } from "@router/_app";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import type { ScheduledController } from "@cloudflare/workers-types/index.ts";

export type { Env };

/**
 * The same tRPC router is served at both paths. Cloudflare Access protects
 * `/admin` (including `/admin/trpc`), and admin pages call the API there, so
 * their requests carry the Access token. `/trpc` is public. Admin procedures
 * verify the token themselves, so they fail on `/trpc` (no token).
 */
const API_ENDPOINTS = ["/admin/trpc", "/trpc"] as const;

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: WorkerContext
  ): Promise<Response> {
    // Static assets and SPA navigations are served before the Worker runs, so
    // anything else that reaches it outside the API is a missing asset (for
    // example a chunk from an older deploy). A plain 404 lets the client's
    // chunk retry logic fail fast instead of parsing a tRPC error.
    const { pathname } = new URL(request.url);
    const endpoint = API_ENDPOINTS.find(
      (path) => pathname === path || pathname.startsWith(`${path}/`)
    );
    if (!endpoint) {
      return new Response("Not Found", { status: 404 });
    }

    setBindings(env);

    const started = performance.now();
    const response = await fetchRequestHandler({
      endpoint,
      req: request,
      router: appRouter,
      createContext: (opts) => createContext(opts, ctx),
    });
    // Requests that checked a session already carry `auth`; add the total so
    // the rest (database, serialization) is total minus auth. Public
    // responses stay unchanged.
    if (response.headers.has("Server-Timing")) {
      response.headers.append(
        "Server-Timing",
        `total;dur=${(performance.now() - started).toFixed(1)}`
      );
    }
    return response;
  },

  // Cron Trigger (wrangler.jsonc `triggers`): keeps homepage data in KV.
  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: WorkerContext
  ): Promise<void> {
    setBindings(env);
    ctx.waitUntil(refreshEdgeCaches(controller.scheduledTime));
  },
};
