ALTER TYPE "public"."workflow_action" ADD VALUE 'generate_document';--> statement-breakpoint
CREATE TABLE "document_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"form_ref" text NOT NULL,
	"layout" text NOT NULL,
	"fields" jsonb NOT NULL,
	"change_reason" text NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_templates_code_version" UNIQUE("code","version"),
	CONSTRAINT "document_templates_version_positive" CHECK ("document_templates"."version" > 0),
	CONSTRAINT "document_templates_code_format" CHECK ("document_templates"."code" ~ '^[a-z][a-z0-9_]{0,39}$')
);
--> statement-breakpoint
ALTER TABLE "responsibility_centres" ADD COLUMN "finance_office" jsonb;--> statement-breakpoint
ALTER TABLE "service_rule_versions" ADD COLUMN "finance_documents" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_events" ADD COLUMN "document_ref" text;--> statement-breakpoint
ALTER TABLE "workflow_events" ADD CONSTRAINT "workflow_events_document_ref_only_for_documents" CHECK (("workflow_events"."action"::text = 'generate_document') = ("workflow_events"."document_ref" IS NOT NULL) AND ("workflow_events"."action"::text <> 'generate_document' OR "workflow_events"."from_status" = "workflow_events"."to_status"));