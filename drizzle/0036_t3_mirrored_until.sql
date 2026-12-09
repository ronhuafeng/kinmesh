-- How far a channel's project is mirrored is kept with the channel's folder,
-- which says what project that is; the table that linked them goes.
ALTER TABLE "channel_spaces" ADD COLUMN "t3_mirrored_until" text;--> statement-breakpoint
UPDATE "channel_spaces" SET "t3_mirrored_until" = (
	SELECT max("mirrored_until") FROM "channel_projects"
	WHERE "channel_projects"."channel_id" = "channel_spaces"."channel_id"
);--> statement-breakpoint
DROP TABLE "channel_projects" CASCADE;
