/** What rebuilt a refreshed KV entry: the cron, an admin, or a request miss. */
export const refreshSources = ["scheduled", "admin", "request"] as const;
export type RefreshSource = (typeof refreshSources)[number];
