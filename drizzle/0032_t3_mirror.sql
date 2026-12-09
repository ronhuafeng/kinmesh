CREATE TABLE "channel_projects" (
	"channel_id" text PRIMARY KEY NOT NULL,
	"team_id" text NOT NULL,
	"environment_id" text NOT NULL,
	"project_id" text NOT NULL,
	"claimed" boolean NOT NULL,
	"mirrored_until" text
);
--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "t3_environment_id" text;--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "t3_thread_id" text;--> statement-breakpoint
ALTER TABLE "topics" ADD COLUMN "t3_after_position" integer;--> statement-breakpoint
ALTER TABLE "channel_projects" ADD CONSTRAINT "channel_projects_channel_id_team_id_channels_id_team_id_fk" FOREIGN KEY ("channel_id","team_id") REFERENCES "public"."channels"("id","team_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_project_native" ON "channel_projects" USING btree ("environment_id","project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "topic_t3_thread" ON "topics" USING btree ("t3_environment_id","t3_thread_id");--> statement-breakpoint
ALTER TABLE "topics" ADD CONSTRAINT "topic_t3_thread_whole" CHECK (("topics"."t3_environment_id" IS NULL) = ("topics"."t3_thread_id" IS NULL));