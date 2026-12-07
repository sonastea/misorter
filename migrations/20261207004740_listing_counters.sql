ALTER TABLE `Listing` ADD `itemCount` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `Listing` ADD `visitCount` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Backfill (added by hand; drizzle-kit only generates the DDL). Also the
-- repair query if the counters ever drift, see DEPLOYMENT.md.
UPDATE `Listing` SET
	`itemCount` = (SELECT count(*) FROM `Item` WHERE `Item`.`listingLabel` = `Listing`.`label`),
	`visitCount` = (SELECT count(*) FROM `Visit` WHERE `Visit`.`listingLabel` = `Listing`.`label`);--> statement-breakpoint
CREATE INDEX `Listing_empty_idx` ON `Listing` (`id`) WHERE "Listing"."itemCount" = 0;