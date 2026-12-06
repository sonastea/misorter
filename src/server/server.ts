import { createContext, WorkerContext } from "@/backend/context";
import { Env, setBindings } from "@/utils/bindings";
import { refreshEdgeCaches } from "@/server/refresh";
import { appRouter } from "@router/_app";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import type { ScheduledController } from "@cloudflare/workers-types/index.ts";

export type { Env };

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: WorkerContext
  ): Promise<Response> {
    // Static assets and SPA navigations are served before the Worker runs, so
    // anything else that reaches it outside /trpc is a missing asset (for
    // example a chunk from an older deploy). A plain 404 lets the client's
    // chunk retry logic fail fast instead of parsing a tRPC error.
    const { pathname } = new URL(request.url);
    if (pathname !== "/trpc" && !pathname.startsWith("/trpc/")) {
      return new Response("Not Found", { status: 404 });
    }

    setBindings(env);

    return fetchRequestHandler({
      endpoint: "/trpc",
      req: request,
      router: appRouter,
      createContext: (opts) => createContext(opts, ctx),
    });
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
