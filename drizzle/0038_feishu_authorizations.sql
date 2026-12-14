-- People may let agents use Feishu as them: who did, with what Feishu
-- granted, and the authorization under way that names the person.
CREATE TABLE "feishu_authorizations" (
	"human_id" text PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"connected_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "login_states" ADD COLUMN "human_id" text;--> statement-breakpoint
ALTER TABLE "feishu_authorizations" ADD CONSTRAINT "feishu_authorizations_human_id_humans_id_fk" FOREIGN KEY ("human_id") REFERENCES "public"."humans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_states" ADD CONSTRAINT "login_states_human_id_humans_id_fk" FOREIGN KEY ("human_id") REFERENCES "public"."humans"("id") ON DELETE cascade ON UPDATE no action;