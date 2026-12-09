ALTER TABLE "application_documents" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "form_data" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
-- Ticket 6: uploaded documents are never deleted by the app. Removing one
-- from a draft sets removed_at; the row and the stored file stay until a
-- retention rule (decision 12) says otherwise.
REVOKE DELETE, TRUNCATE ON application_documents FROM eharmony_app;
--> statement-breakpoint
-- A stored document's record is fixed once written, for every role (like the
-- rule guards in 0003). Only two changes are allowed: removing it from a
-- draft (removed_at goes from NULL to a time, once), and tightening its
-- sensitivity to medical when the rule version pinned at submit says so.
-- Rollback: DROP TRIGGER application_documents_guard ON application_documents;
-- DROP FUNCTION eharmony_guard_application_document();
CREATE FUNCTION eharmony_guard_application_document() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.application_id IS DISTINCT FROM OLD.application_id
     OR NEW.storage_key IS DISTINCT FROM OLD.storage_key
     OR NEW.doc_type IS DISTINCT FROM OLD.doc_type
     OR NEW.mime_type IS DISTINCT FROM OLD.mime_type
     OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes
     OR NEW.sha256 IS DISTINCT FROM OLD.sha256
     OR NEW.page_count IS DISTINCT FROM OLD.page_count
     OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'An uploaded document''s record cannot be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.removed_at IS NOT NULL AND NEW.removed_at IS DISTINCT FROM OLD.removed_at THEN
    RAISE EXCEPTION 'A removed document stays removed'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.sensitivity IS DISTINCT FROM OLD.sensitivity AND NEW.sensitivity <> 'medical' THEN
    RAISE EXCEPTION 'A document''s sensitivity can only be tightened to medical'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER application_documents_guard
  BEFORE UPDATE ON application_documents
  FOR EACH ROW EXECUTE FUNCTION eharmony_guard_application_document();
