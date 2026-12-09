-- A channel is its folder's project and any project made inside that folder.
ALTER TABLE "channel_projects" DROP CONSTRAINT "channel_projects_pkey";--> statement-breakpoint
ALTER TABLE "channel_projects" ALTER COLUMN "claimed" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "channel_projects" ADD CONSTRAINT "channel_projects_channel_id_project_id_pk" PRIMARY KEY("channel_id","project_id");
