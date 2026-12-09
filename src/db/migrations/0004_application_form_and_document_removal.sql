ALTER TABLE "application_documents" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "form_data" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
-- Ticket 6: uploaded documents are never deleted by the app. Removing one
-- from a draft sets removed_at; the row and the stored file stay until a
-- retention rule (decision 12) says otherwise.
REVOKE DELETE, TRUNCATE ON application_documents FROM eharmony_app;
