import { publicProcedure, router } from "@/backend/trpc";
import { DbClient, getReadDb } from "@/db/client";
import { noticeTypes, notices } from "@/db/schema";
import { getCache } from "@/utils/cache";
import { desc, gte, isNull, or } from "drizzle-orm";
import * as v from "valibot";

type Notice = typeof notices.$inferSelect;

/**
 * Every notice that has not yet expired, newest first. Cached as a whole so
 * the homepage never waits on D1 for it, and filtered per request so start
 * (`isActive`) and `expiresAt` times still apply to the second.
 */
export const NOTICE_SCHEDULE_KEY = "notice:schedule";
const NOTICE_SCHEDULE_TTL = 5 * 60; // seconds
const NOTICE_SCHEDULE_LIMIT = 100;

const isoDate = v.pipe(v.string(), v.isoTimestamp(), v.toDate());
const CachedScheduleSchema = v.array(
  v.object({
    id: v.number(),
    message: v.string(),
    type: v.picklist(noticeTypes),
    isActive: v.nullable(isoDate),
    expiresAt: v.nullable(isoDate),
    createdAt: isoDate,
    updatedAt: isoDate,
  })
);

export const queryNoticeSchedule = (
  db: DbClient,
  now = new Date()
): Promise<Notice[]> =>
  db
    .select()
    .from(notices)
    .where(or(isNull(notices.expiresAt), gte(notices.expiresAt, now)))
    .orderBy(desc(notices.createdAt))
    .limit(NOTICE_SCHEDULE_LIMIT);

/** Same rule the original query applied in SQL, newest active first. */
const pickActive = (schedule: Notice[], now: Date): Notice | null =>
  schedule.find(
    (notice) =>
      (notice.isActive == null || notice.isActive <= now) &&
      (notice.expiresAt == null || notice.expiresAt >= now)
  ) ?? null;

export const noticeRouter = router({
  getActive: publicProcedure.query(async ({ ctx }) => {
    const now = new Date();
    const cache = getCache();

    const cached = await cache.get(NOTICE_SCHEDULE_KEY).catch((e) => {
      console.error("Cache get error on notice schedule:", e);
      return null;
    });
    const parsed =
      cached == null ? null : v.safeParse(CachedScheduleSchema, cached);
    if (parsed?.success) return pickActive(parsed.output, now);

    const schedule = await queryNoticeSchedule(getReadDb(), now);
    ctx.waitUntil(
      cache
        .set(NOTICE_SCHEDULE_KEY, schedule, NOTICE_SCHEDULE_TTL)
        .catch((e) => {
          console.error("Cache set error on notice schedule:", e);
        })
    );
    return pickActive(schedule, now);
  }),
});
