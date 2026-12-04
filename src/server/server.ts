import { createContext, WorkerContext } from "@/backend/context";
import { HyperdriveBinding, setHyperdrive } from "@/db/client";
import { appRouter } from "@router/_app";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";

// Cloudflare bindings declared in wrangler.jsonc.
export interface Env {
  HYPERDRIVE?: HyperdriveBinding;
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: WorkerContext
  ): Promise<Response> {
    setHyperdrive(env.HYPERDRIVE);

    return fetchRequestHandler({
      endpoint: "/trpc",
      req: request,
      router: appRouter,
      createContext: (opts) => createContext(opts, ctx),
    });
  },
};
