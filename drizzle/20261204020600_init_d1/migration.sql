CREATE TABLE `ActivityLog` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`action` text NOT NULL,
	`targetLabel` text(16),
	`targetCount` integer DEFAULT 1 NOT NULL,
	`details` text,
	`createdAt` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `Item` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`value` text NOT NULL,
	`createdAt` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`listingLabel` text(255) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `Listing` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`label` text(16) NOT NULL UNIQUE,
	`title` text(255) DEFAULT 'misorter' NOT NULL,
	`createdAt` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updatedAt` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `Notice` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`message` text NOT NULL,
	`type` text DEFAULT 'info' NOT NULL,
	`isActive` integer,
	`expiresAt` integer,
	`createdAt` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`updatedAt` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `RateLimit` (
	`key` text PRIMARY KEY,
	`windowStart` integer NOT NULL,
	`count` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `SupportSubmission` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`type` text NOT NULL,
	`topic` text(255) NOT NULL,
	`message` text NOT NULL,
	`email` text(255),
	`createdAt` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `Visit` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`createdAt` integer DEFAULT (cast(unixepoch('subsec') * 1000 as integer)) NOT NULL,
	`listingLabel` text(255) NOT NULL,
	`source` text(255)
);
--> statement-breakpoint
CREATE INDEX `ActivityLog_createdAt_idx` ON `ActivityLog` (`createdAt`);--> statement-breakpoint
CREATE INDEX `Item_listingLabel_idx` ON `Item` (`listingLabel`);--> statement-breakpoint
CREATE INDEX `Visit_listingLabel_idx` ON `Visit` (`listingLabel`);--> statement-breakpoint
CREATE INDEX `Visit_createdAt_listingLabel_idx` ON `Visit` (`createdAt`,`listingLabel`);