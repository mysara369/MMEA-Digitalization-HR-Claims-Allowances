-- Ticket 17: Finance print templates are read-only once published
-- (ARCHITECTURE §5 `document_templates`), like rule versions (0003).
-- A template change is a new version, never an edit, so every printed Kew.8
-- can be traced to the exact template that drew it.
--
-- Rollback: DROP the two triggers and the function below, and REVOKE the grant.

CREATE FUNCTION eharmony_refuse_template_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'document_templates are read-only once published: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege',
          HINT = 'Insert a new template version instead.';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER document_templates_no_update_delete
  BEFORE UPDATE OR DELETE ON document_templates
  FOR EACH ROW EXECUTE FUNCTION eharmony_refuse_template_change();
--> statement-breakpoint
CREATE TRIGGER document_templates_no_truncate
  BEFORE TRUNCATE ON document_templates
  FOR EACH STATEMENT EXECUTE FUNCTION eharmony_refuse_template_change();
--> statement-breakpoint
-- 0001 granted the app role access to the tables that existed then; a new
-- table needs its own grant. Read and add only.
GRANT SELECT, INSERT ON document_templates TO eharmony_app;
