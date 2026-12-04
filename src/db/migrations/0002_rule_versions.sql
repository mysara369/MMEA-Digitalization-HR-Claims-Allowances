ALTER TABLE "service_rule_versions" ADD COLUMN "separate_verifier_approver" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "service_rule_versions" ADD COLUMN "change_reason" text;--> statement-breakpoint
ALTER TABLE "service_rule_versions" ADD COLUMN "published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "service_rule_versions" ADD COLUMN "published_by" uuid;--> statement-breakpoint
ALTER TABLE "service_rule_versions" ADD CONSTRAINT "service_rule_versions_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "service_rule_versions_in_force_idx" ON "service_rule_versions" USING btree ("service_id","effective_from");--> statement-breakpoint
ALTER TABLE "service_rule_versions" ADD CONSTRAINT "service_rule_versions_published_has_reason" CHECK ("service_rule_versions"."published_at" IS NULL OR coalesce(length(btrim("service_rule_versions"."change_reason")), 0) > 0);