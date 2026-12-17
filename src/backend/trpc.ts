import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { Context } from "@/backend/context";
import { getVerifiedUser } from "@/backend/auth";
import { auditAdmin, type AdminChanges } from "@/backend/admin-audit";

// Wrangler inlines process.env.NODE_ENV at bundle time ("development" for
// `wrangler dev`, "production" for deploy/preview). tRPC's own default reads
// it at runtime, where it is unset on Workers, so it would leak stack traces.
const t = initTRPC.context<Context>().create({
  transformer: superjson,
  isDev: process.env.NODE_ENV !== "production",
});
const isAuthed = t.middleware(async ({ ctx, next, path, type }) => {
  const user = await getVerifiedUser(ctx);
  if (!user)
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Not authenticated" });
  // A batched request can contain multiple edits. Keep each diff local to
  // the procedure that committed it, never on the shared request.
  const changes: AdminChanges = {};
  const result = await next({ ctx: { user, changes } });
  auditAdmin(ctx, {
    actor: user.id,
    kind: type,
    action: path,
    outcome: result.ok ? "success" : result.error.code,
    changes,
  });
  return result;
});
export const { router, procedure: publicProcedure } = t;
export const protectedProcedure = t.procedure.use(isAuthed);
