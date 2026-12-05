import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { Context } from "@/backend/context";
import { getVerifiedUser } from "@/backend/auth";

// Wrangler inlines process.env.NODE_ENV at bundle time ("development" for
// `wrangler dev`, "production" for deploy/preview). tRPC's own default reads
// it at runtime, where it is unset on Workers, so it would leak stack traces.
const t = initTRPC.context<Context>().create({
  transformer: superjson,
  isDev: process.env.NODE_ENV !== "production",
});
const isAuthed = t.middleware(async ({ ctx, next }) => {
  const user = await getVerifiedUser(ctx);
  if (!user)
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Not authenticated" });
  return next({ ctx: { user } });
});
export const { router, procedure: publicProcedure } = t;
export const protectedProcedure = t.procedure.use(isAuthed);
