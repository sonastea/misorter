import { createContext, WorkerContext } from "@/backend/context";
import { Env, setBindings } from "@/utils/bindings";
import { appRouter } from "@router/_app";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";

export type { Env };

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: WorkerContext
  ): Promise<Response> {
    setBindings(env);

    return fetchRequestHandler({
      endpoint: "/trpc",
      req: request,
      router: appRouter,
      createContext: (opts) => createContext(opts, ctx),
    });
  },
};
