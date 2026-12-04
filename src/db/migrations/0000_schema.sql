CREATE TYPE "public"."application_status" AS ENUM('draft', 'submitted', 'under_verification', 'returned', 'verified', 'pending_approval', 'approved', 'rejected', 'sent_to_finance', 'handed_over', 'completed');--> statement-breakpoint
CREATE TYPE "public"."channel" AS ENUM('phone', 'desktop');--> statement-breakpoint
CREATE TYPE "public"."document_sensitivity" AS ENUM('normal', 'medical');--> statement-breakpoint
CREATE TYPE "public"."location_type" AS ENUM('hq', 'state_base', 'remote_station');--> statement-breakpoint
CREATE TYPE "public"."outbox_status" AS ENUM('pending', 'exported');--> statement-breakpoint
CREATE TYPE "public"."outbox_target" AS ENUM('hrmis', 'jpa', 'finance');--> statement-breakpoint
CREATE TYPE "public"."role" AS ENUM('applicant', 'verifier', 'approver', 'finance', 'management', 'auditor', 'admin');--> statement-breakpoint
CREATE TYPE "public"."service_status" AS ENUM('open', 'closed');--> statement-breakpoint
CREATE TYPE "public"."workflow_action" AS ENUM('create', 'submit', 'verify', 'return', 'approve', 'reject', 'mark_paid', 'hand_over');--> statement-breakpoint
CREATE TABLE "application_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"doc_type" text NOT NULL,
	"sensitivity" "document_sensitivity" NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"page_count" smallint,
	"uploaded_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_documents_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "application_documents_size_positive" CHECK ("application_documents"."size_bytes" > 0),
	CONSTRAINT "application_documents_page_count_non_negative" CHECK ("application_documents"."page_count" IS NULL OR "application_documents"."page_count" >= 0),
	CONSTRAINT "application_documents_sha256_hex" CHECK ("application_documents"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"applicant_user_id" uuid NOT NULL,
	"rc_id" smallint NOT NULL,
	"service_id" smallint NOT NULL,
	"rule_version_id" uuid,
	"status" "application_status" DEFAULT 'draft' NOT NULL,
	"current_step" smallint,
	"claimed_sen" bigint DEFAULT 0 NOT NULL,
	"approved_sen" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone,
	CONSTRAINT "applications_claimed_non_negative" CHECK ("applications"."claimed_sen" >= 0),
	CONSTRAINT "applications_approved_non_negative" CHECK ("applications"."approved_sen" IS NULL OR "applications"."approved_sen" >= 0),
	CONSTRAINT "applications_approved_within_claimed" CHECK ("applications"."approved_sen" IS NULL OR "applications"."approved_sen" <= "applications"."claimed_sen"),
	CONSTRAINT "applications_pinned_after_draft" CHECK ("applications"."status" = 'draft' OR "applications"."rule_version_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "guidelines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"service_id" smallint NOT NULL,
	"title" text NOT NULL,
	"circular_ref" text,
	"url" text,
	"storage_key" text,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guidelines_has_target" CHECK ("guidelines"."url" IS NOT NULL OR "guidelines"."storage_key" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "integration_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"target" "outbox_target" NOT NULL,
	"record_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" "outbox_status" DEFAULT 'pending' NOT NULL,
	"exported_at" timestamp with time zone,
	"exported_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_outbox_exported_complete" CHECK (("integration_outbox"."status" = 'exported') = ("integration_outbox"."exported_at" IS NOT NULL AND "integration_outbox"."exported_by" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recipient_user_id" uuid NOT NULL,
	"workflow_event_id" bigint NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_recipient_event" UNIQUE("recipient_user_id","workflow_event_id")
);
--> statement-breakpoint
CREATE TABLE "personnel_ref" (
	"service_no" text PRIMARY KEY NOT NULL,
	"full_name" text NOT NULL,
	"rc_id" smallint NOT NULL,
	"grade" text,
	"post" text,
	"source" text NOT NULL,
	"synced_at" timestamp with time zone NOT NULL,
	CONSTRAINT "personnel_ref_synthetic_only" CHECK ("personnel_ref"."service_no" LIKE 'SYN-%')
);
--> statement-breakpoint
CREATE TABLE "rate_limit_bucket" (
	"key" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limit_bucket_key_window_start_pk" PRIMARY KEY("key","window_start"),
	CONSTRAINT "rate_limit_bucket_count_non_negative" CHECK ("rate_limit_bucket"."count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "responsibility_centres" (
	"id" smallint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "responsibility_centres_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 32767 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"name" text NOT NULL,
	"location_type" "location_type" NOT NULL,
	"state" text,
	CONSTRAINT "responsibility_centres_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "role_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "role" NOT NULL,
	"rc_id" smallint,
	"service_id" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "role_assignments_unique" UNIQUE NULLS NOT DISTINCT("user_id","role","rc_id","service_id")
);
--> statement-breakpoint
CREATE TABLE "route_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_version_id" uuid NOT NULL,
	"step_order" smallint NOT NULL,
	"role" "role" NOT NULL,
	"allowed_actions" "workflow_action"[] NOT NULL,
	"sla_days" smallint,
	CONSTRAINT "route_steps_version_order" UNIQUE("rule_version_id","step_order"),
	CONSTRAINT "route_steps_order_positive" CHECK ("route_steps"."step_order" > 0),
	CONSTRAINT "route_steps_sla_positive" CHECK ("route_steps"."sla_days" IS NULL OR "route_steps"."sla_days" > 0),
	CONSTRAINT "route_steps_has_action" CHECK (cardinality("route_steps"."allowed_actions") > 0)
);
--> statement-breakpoint
CREATE TABLE "service_rule_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"service_id" smallint NOT NULL,
	"version" integer NOT NULL,
	"checklist" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"entitlement_cap_sen" bigint,
	"sla_days" smallint,
	"circular_ref" text,
	"document_access" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"return_reason_codes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"effective_from" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_rule_versions_service_version" UNIQUE("service_id","version"),
	CONSTRAINT "service_rule_versions_version_positive" CHECK ("service_rule_versions"."version" > 0),
	CONSTRAINT "service_rule_versions_cap_non_negative" CHECK ("service_rule_versions"."entitlement_cap_sen" IS NULL OR "service_rule_versions"."entitlement_cap_sen" >= 0),
	CONSTRAINT "service_rule_versions_sla_positive" CHECK ("service_rule_versions"."sla_days" IS NULL OR "service_rule_versions"."sla_days" > 0)
);
--> statement-breakpoint
CREATE TABLE "services" (
	"id" smallint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "services_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 32767 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"name" text NOT NULL,
	"status" "service_status" DEFAULT 'closed' NOT NULL,
	"description" text,
	CONSTRAINT "services_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"auth_subject" text,
	"service_no" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_auth_subject_unique" UNIQUE("auth_subject"),
	CONSTRAINT "users_service_no_unique" UNIQUE("service_no")
);
--> statement-breakpoint
CREATE TABLE "workflow_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "workflow_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"application_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"actor_role" "role" NOT NULL,
	"action" "workflow_action" NOT NULL,
	"from_status" "application_status",
	"to_status" "application_status" NOT NULL,
	"comment" text,
	"reason_code" text,
	"channel" "channel",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_events_return_reject_reasoned" CHECK ("workflow_events"."action" NOT IN ('return', 'reject') OR ("workflow_events"."reason_code" IS NOT NULL AND coalesce(length(btrim("workflow_events"."comment")), 0) > 0))
);
--> statement-breakpoint
ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_applicant_user_id_users_id_fk" FOREIGN KEY ("applicant_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_rc_id_responsibility_centres_id_fk" FOREIGN KEY ("rc_id") REFERENCES "public"."responsibility_centres"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_rule_version_id_service_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."service_rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guidelines" ADD CONSTRAINT "guidelines_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_outbox" ADD CONSTRAINT "integration_outbox_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_outbox" ADD CONSTRAINT "integration_outbox_exported_by_users_id_fk" FOREIGN KEY ("exported_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_user_id_users_id_fk" FOREIGN KEY ("recipient_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workflow_event_id_workflow_events_id_fk" FOREIGN KEY ("workflow_event_id") REFERENCES "public"."workflow_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personnel_ref" ADD CONSTRAINT "personnel_ref_rc_id_responsibility_centres_id_fk" FOREIGN KEY ("rc_id") REFERENCES "public"."responsibility_centres"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_rc_id_responsibility_centres_id_fk" FOREIGN KEY ("rc_id") REFERENCES "public"."responsibility_centres"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_steps" ADD CONSTRAINT "route_steps_rule_version_id_service_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."service_rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_rule_versions" ADD CONSTRAINT "service_rule_versions_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_service_no_personnel_ref_service_no_fk" FOREIGN KEY ("service_no") REFERENCES "public"."personnel_ref"("service_no") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_events" ADD CONSTRAINT "workflow_events_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_events" ADD CONSTRAINT "workflow_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "application_documents_application_idx" ON "application_documents" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "applications_applicant_idx" ON "applications" USING btree ("applicant_user_id");--> statement-breakpoint
CREATE INDEX "applications_queue_idx" ON "applications" USING btree ("status","rc_id","service_id");--> statement-breakpoint
CREATE INDEX "integration_outbox_status_idx" ON "integration_outbox" USING btree ("status","target");--> statement-breakpoint
CREATE INDEX "notifications_recipient_idx" ON "notifications" USING btree ("recipient_user_id","read_at");--> statement-breakpoint
CREATE INDEX "workflow_events_application_idx" ON "workflow_events" USING btree ("application_id","created_at");--> statement-breakpoint
CREATE INDEX "workflow_events_actor_idx" ON "workflow_events" USING btree ("actor_user_id","created_at");