// Dependency-free notice constants shared by the DB schema, the notice
// router, and the admin form, so the dashboard doesn't bundle Drizzle.
export const noticeTypes = ["info", "warning", "error", "success"] as const;
export type NoticeType = (typeof noticeTypes)[number];

/** Enforced by the notice router; the admin form mirrors it. */
export const NOTICE_MESSAGE_MAX = 500;
