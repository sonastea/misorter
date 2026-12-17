import { protectedProcedure, router } from "@/backend/trpc";
import { getDb } from "@/db/client";
import { activityLogs } from "@/db/schema";
import { desc } from "drizzle-orm";
import * as v from "valibot";

export const activityRouter = router({
  getRecent: protectedProcedure
    .input(
      v.object({
        limit: v.optional(
          v.pipe(v.number(), v.minValue(1), v.maxValue(100)),
          20
        ),
      })
    )
    .query(async ({ input }) => {
      const db = getDb();
      const logs = await db
        .select()
        .from(activityLogs)
        .orderBy(desc(activityLogs.createdAt))
        .limit(input.limit);

      return { logs };
    }),
});
