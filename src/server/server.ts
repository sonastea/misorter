import { createContext, WorkerContext } from "@/backend/context";
import { reportFailure } from "@/backend/signoz";
import { Env, setBindings } from "@/utils/bindings";
import { MAX_BATCH_SIZE } from "@/utils/trpc-limits";
import { refreshEdgeCaches } from "@/server/refresh";
import { appRouter } from "@router/_app";
import { TRPCError } from "@trpc/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import { pruneRateLimits } from "@/utils/rate-limit";
import type { ScheduledController } from "@cloudflare/workers-types/index.ts";

export type { Env };

/**
 * The same tRPC router is served at both paths. Cloudflare Access protects
 * `/admin` (including `/admin/trpc`), and admin pages call the API there, so
 * their requests carry the Access token. `/trpc` is public. Admin procedures
 * verify the token themselves, so they fail on `/trpc` (no token).
 */
const API_ENDPOINTS = ["/admin/trpc", "/trpc"] as const;

// Leave room for the 1 MiB draft plus tRPC framing and accompanying calls.
// Bound what tRPC buffers for parsing, even without Content-Length.
const MAX_BODY_BYTES = 2 * 1024 * 1024;
function limitBody(request: Request) {
  if (request.method !== "POST" || !request.body) return request;
  let bytes = 0;
  const body = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > MAX_BODY_BYTES) {
          throw new TRPCError({ code: "PAYLOAD_TOO_LARGE" });
        }
        controller.enqueue(chunk);
      },
    })
  );
  return new Request(request, { body });
}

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

    const headers = new Headers({ "X-Content-Type-Options": "nosniff" });
    if (endpoint === "/admin/trpc") headers.set("Cache-Control", "no-store");
    // No form uploads: even mutations without inputs must use JSON.
    // Older browsers may send Origin without Fetch Metadata.
    if (request.method === "POST") {
      const site = request.headers.get("sec-fetch-site");
      const origin = request.headers.get("origin");
      const media = request.headers
        .get("content-type")
        ?.split(";", 1)[0]
        .trim()
        .toLowerCase();
      const foreign =
        site !== null
          ? site !== "same-origin"
          : origin !== null && origin !== new URL(request.url).origin;
      if (media !== "application/json" || foreign)
        return new Response("Forbidden", { status: 403, headers });
    }
    setBindings(env);

    const started = performance.now();
    const response = await fetchRequestHandler({
      endpoint,
      req: limitBody(request),
      maxBatchSize: MAX_BATCH_SIZE,
      router: appRouter,
      createContext: (opts) => createContext(opts, ctx),
      onError({ error, path, type }) {
        const status = getHTTPStatusCodeFromError(error);
        if (status < 500 && status !== 429) return;
        // Database errors can contain bound values. Never log messages or inputs.
        const event = {
          event: "trpc.error",
          path,
          type,
          status,
          code: error.code,
          cause: error.cause?.name,
          cfRay: request.headers.get("cf-ray"),
        };
        if (status === 429) console.warn(event);
        else {
          console.error(event);
          // D1 errors may be wrapped by Drizzle. Count the same record in
          // both rules without sending the query or its bound parameters.
          const nested =
            error.cause && "cause" in error.cause
              ? error.cause.cause
              : undefined;
          const storage = [error.cause, nested].some(
            (cause) =>
              cause instanceof Error &&
              (cause.name === "DrizzleQueryError" ||
                cause.message.startsWith("D1_"))
          );
          const operation =
            path &&
            Object.prototype.hasOwnProperty.call(
              appRouter._def.procedures,
              path
            )
              ? path
              : "unknown";
          ctx.waitUntil(
            reportFailure(
              storage ? "api.storage_error" : "api.error",
              operation,
              request
            )
          );
        }
      },
    });
    headers.forEach((value, key) => response.headers.set(key, value));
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
    ctx.waitUntil(
      pruneRateLimits(controller.scheduledTime).catch(async (error) => {
        await reportFailure("storage.error", "rateLimit.prune");
        throw error;
      })
    );
  },
};
