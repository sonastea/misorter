import type { WorkerContext } from "@/backend/context";
import type { DbClient } from "@/db/client";
import { activityLogs } from "@/db/schema";

/** A failed audit write must not fail an already completed mutation. */
export function logActivity(
  ctx: WorkerContext,
  db: DbClient,
  entry: typeof activityLogs.$inferInsert
) {
  ctx.waitUntil(
    db
      .insert(activityLogs)
      .values(entry)
      .catch((error) => console.error(`Failed to log ${entry.action}:`, error))
  );
}
