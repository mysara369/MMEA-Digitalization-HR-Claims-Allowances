ALTER TABLE "service_rule_versions" ADD COLUMN "separate_verifier_approver" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "service_rule_versions" ADD COLUMN "change_reason" text;--> statement-breakpoint
ALTER TABLE "service_rule_versions" ADD COLUMN "published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "service_rule_versions" ADD COLUMN "published_by" uuid;--> statement-breakpoint
ALTER TABLE "service_rule_versions" ADD CONSTRAINT "service_rule_versions_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "service_rule_versions_in_force_idx" ON "service_rule_versions" USING btree ("service_id","effective_from");--> statement-breakpoint
ALTER TABLE "service_rule_versions" ADD CONSTRAINT "service_rule_versions_published_has_reason" CHECK ("service_rule_versions"."published_at" IS NULL OR coalesce(length(btrim("service_rule_versions"."change_reason")), 0) > 0);--> statement-breakpoint
-- Ticket 4: any rule version created before this migration was in use as a
-- published version, so keep it that way (0003 freezes published versions).
-- The pilot had none when this was written; this only protects other copies.
UPDATE "service_rule_versions" SET "change_reason" = coalesce("change_reason", 'Existed before ticket 4; marked published by migration 0002'), "published_at" = "created_at" WHERE "published_at" IS NULL;
