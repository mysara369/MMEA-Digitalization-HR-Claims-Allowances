-- Ticket 1: database-level guards (ARCHITECTURE §5). These hold even if app
-- code is wrong or someone connects with psql.
--
-- 1. workflow_events is append-only: a trigger refuses UPDATE, DELETE and
--    TRUNCATE for every role (including the table owner), and the app role
--    is granted only SELECT and INSERT on it.
-- 2. approved_sen may not exceed the pinned rule version's entitlement cap.
--    A check constraint can't read another table, so this is a trigger.
--    The action transaction repeats the check (ticket 8).
-- 3. Once pinned at submit, an application's rule version never changes, and
--    it must belong to the application's own service.
-- Check constraints (amounts >= 0, approved <= claimed) are in 0000_schema.sql.

CREATE FUNCTION eharmony_refuse_audit_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'workflow_events is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege',
          HINT = 'Record a correction as a new workflow event instead.';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER workflow_events_no_update_delete
  BEFORE UPDATE OR DELETE ON workflow_events
  FOR EACH ROW EXECUTE FUNCTION eharmony_refuse_audit_change();
--> statement-breakpoint
CREATE TRIGGER workflow_events_no_truncate
  BEFORE TRUNCATE ON workflow_events
  FOR EACH STATEMENT EXECUTE FUNCTION eharmony_refuse_audit_change();
--> statement-breakpoint
CREATE FUNCTION eharmony_check_application_rules() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_service_id smallint;
  v_cap bigint;
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.rule_version_id IS NOT NULL
     AND NEW.rule_version_id IS DISTINCT FROM OLD.rule_version_id THEN
    RAISE EXCEPTION 'An application stays pinned to the rule version it was submitted under'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.rule_version_id IS NOT NULL THEN
    SELECT service_id, entitlement_cap_sen INTO v_service_id, v_cap
      FROM service_rule_versions WHERE id = NEW.rule_version_id;
    IF v_service_id IS DISTINCT FROM NEW.service_id THEN
      RAISE EXCEPTION 'The pinned rule version belongs to a different service'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NEW.approved_sen IS NOT NULL THEN
    IF NEW.rule_version_id IS NULL THEN
      RAISE EXCEPTION 'An approved amount needs a pinned rule version'
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_cap IS NOT NULL AND NEW.approved_sen > v_cap THEN
      RAISE EXCEPTION 'approved_sen (%) exceeds the entitlement cap (%) of the pinned rule version', NEW.approved_sen, v_cap
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER applications_rule_guards
  BEFORE INSERT OR UPDATE OF rule_version_id, service_id, approved_sen ON applications
  FOR EACH ROW EXECUTE FUNCTION eharmony_check_application_rules();
--> statement-breakpoint
-- The app's database role. NOLOGIN: the login role the app connects with
-- (created in the Neon console) is made a member of it, so the app never
-- runs as the table owner. See docs/DEPLOY.md.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'eharmony_app') THEN
    CREATE ROLE eharmony_app NOLOGIN;
  END IF;
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO eharmony_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO eharmony_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON workflow_events FROM eharmony_app;
--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO eharmony_app;
