import { sqliteTable, integer, text, index } from "drizzle-orm/sqlite-core";
import { defineRelations, sql } from "drizzle-orm";

export const noticeTypes = ["info", "warning", "error", "success"] as const;
export type NoticeType = (typeof noticeTypes)[number];

export const supportSubmissionTypes = ["help", "feedback"] as const;
export type SupportSubmissionType = (typeof supportSubmissionTypes)[number];

export const activityLogActions = [
  "listing_delete",
  "listing_delete_many",
  "listing_create",
  "listing_update",
  "notice_update",
  "notice_delete",
] as const;
export type ActivityLogAction = (typeof activityLogActions)[number];

// SQLite has no native timestamp type. Dates are stored as Unix epoch
// milliseconds so they keep the precision Postgres `timestamp` had, and the
// default is computed by the database so inserts don't spend a bound
// parameter on it (D1 allows at most 100 per statement).
const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });
const now = sql`(cast(unixepoch('subsec') * 1000 as integer))`;

export const listings = sqliteTable(
  "Listing",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    label: text("label", { length: 16 }).unique().notNull(),
    title: text("title", { length: 255 }).default("misorter").notNull(),
    createdAt: timestamp("createdAt").default(now).notNull(),
    updatedAt: timestamp("updatedAt").default(now).notNull(),
    /**
     * Denormalized counts for the admin dashboard, so its filters and totals
     * don't probe Item and Visit per list. Maintained inside writes that
     * already happen: `listing.create` sets itemCount (items are only ever
     * inserted with their list), and each visit's `updatedAt` UPDATE also
     * bumps visitCount. Repair query: see DEPLOYMENT.md.
     */
    itemCount: integer("itemCount").default(0).notNull(),
    visitCount: integer("visitCount").default(0).notNull(),
  },
  (table) => [
    // Serves the Empty filter (page and count) without reading other lists.
    index("Listing_empty_idx")
      .on(table.id)
      .where(sql`${table.itemCount} = 0`),
  ]
);

export const items = sqliteTable(
  "Item",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    value: text("value").notNull(),
    createdAt: timestamp("createdAt").default(now).notNull(),
    listingLabel: text("listingLabel", { length: 255 }).notNull(),
  },
  (table) => [index("Item_listingLabel_idx").on(table.listingLabel)]
);

export const visits = sqliteTable(
  "Visit",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    createdAt: timestamp("createdAt").default(now).notNull(),
    listingLabel: text("listingLabel", { length: 255 }).notNull(),
    source: text("source", { length: 255 }),
  },
  (table) => [
    index("Visit_listingLabel_idx").on(table.listingLabel),
    index("Visit_createdAt_listingLabel_idx").on(
      table.createdAt,
      table.listingLabel
    ),
  ]
);

export const notices = sqliteTable("Notice", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  message: text("message").notNull(),
  type: text("type", { enum: noticeTypes }).default("info").notNull(),
  isActive: timestamp("isActive"),
  expiresAt: timestamp("expiresAt"),
  createdAt: timestamp("createdAt").default(now).notNull(),
  updatedAt: timestamp("updatedAt").default(now).notNull(),
});

export const supportSubmissions = sqliteTable("SupportSubmission", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  type: text("type", { enum: supportSubmissionTypes }).notNull(),
  topic: text("topic", { length: 255 }).notNull(),
  message: text("message").notNull(),
  email: text("email", { length: 255 }),
  createdAt: timestamp("createdAt").default(now).notNull(),
});

export const activityLogs = sqliteTable(
  "ActivityLog",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    action: text("action", { enum: activityLogActions }).notNull(),
    targetLabel: text("targetLabel", { length: 16 }),
    targetCount: integer("targetCount").default(1).notNull(),
    details: text("details"),
    createdAt: timestamp("createdAt").default(now).notNull(),
  },
  (table) => [index("ActivityLog_createdAt_idx").on(table.createdAt)]
);

/**
 * Fixed-window rate limit counters (replaces @upstash/ratelimit). D1 has a
 * single primary, so the upsert that bumps a counter is atomic, unlike
 * Workers KV, whose writes are eventually consistent.
 */
export const rateLimits = sqliteTable("RateLimit", {
  key: text("key").primaryKey(),
  windowStart: integer("windowStart").notNull(),
  count: integer("count").notNull(),
});

export const relations = defineRelations(
  { listings, items, visits, notices, supportSubmissions, activityLogs },
  (r) => ({
    listings: {
      items: r.many.items({
        from: r.listings.label,
        to: r.items.listingLabel,
      }),
      visits: r.many.visits({
        from: r.listings.label,
        to: r.visits.listingLabel,
      }),
    },
    items: {
      listing: r.one.listings({
        from: r.items.listingLabel,
        to: r.listings.label,
      }),
    },
    visits: {
      listing: r.one.listings({
        from: r.visits.listingLabel,
        to: r.listings.label,
      }),
    },
  })
);
