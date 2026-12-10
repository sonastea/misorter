-- Custom migration (drizzle-kit generate --custom). Deleting a list used to
-- leave its Item and Visit rows behind; listing.delete and deleteMany now
-- remove them in the same batch. This drops the rows already orphaned: one
-- pass over Item and Visit, each row probing Listing's unique label index.
DELETE FROM `Item` WHERE NOT EXISTS (
	SELECT 1 FROM `Listing` WHERE `Listing`.`label` = `Item`.`listingLabel`
);--> statement-breakpoint
DELETE FROM `Visit` WHERE NOT EXISTS (
	SELECT 1 FROM `Listing` WHERE `Listing`.`label` = `Visit`.`listingLabel`
);
