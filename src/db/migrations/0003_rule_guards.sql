-- Ticket 4: published service rules are read-only (ARCHITECTURE §5, §6).
-- These hold even if app code is wrong or someone connects with psql.
--
-- 1. A rule version is created as a draft (published_at IS NULL), gets its
--    route steps, and is then published by setting published_at. A version
--    can't be inserted already published.
-- 2. Publishing needs route steps numbered 1..n with no gap, and an
--    effective_from no earlier than the service's latest published version.
--    Two more publish rules are enforced only by the publish service,
--    publishRuleVersion() in src/server/rules.ts, because they are hard to
--    express in SQL: a mandatory control can't be removed or weakened, and
--    each step has exactly one forward action matching its role. Every
--    publish, including ticket 12's, must go through that function.
-- 3. A published version is frozen: UPDATE and DELETE are refused, and so is
--    any INSERT, UPDATE or DELETE of its route steps. A rule change is a new
--    version, never an edit. TRUNCATE is refused on both tables.
-- 4. An application can only be pinned to a published version (extends the
--    ticket 1 guard in 0001_guards.sql; the rest of that function is unchanged).
--
-- Rollback: DROP the four triggers and two functions below, and restore
-- eharmony_check_application_rules() from 0001_guards.sql. The columns,
-- index and check constraint added by 0002 stay (harmless) unless dropped too.

CREATE FUNCTION eharmony_guard_rule_version() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_steps int;
  v_max smallint;
  v_latest date;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION '% is not allowed on service rules: published versions are read-only', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.published_at IS NOT NULL THEN
      RAISE EXCEPTION 'Create a rule version as a draft, add its route steps, then publish it'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE or DELETE
  IF OLD.published_at IS NOT NULL THEN
    RAISE EXCEPTION 'Rule version % is published and read-only: % is not allowed', OLD.version, TG_OP
      USING ERRCODE = 'insufficient_privilege',
            HINT = 'Publish a new version instead.';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  IF NEW.published_at IS NOT NULL THEN
    SELECT count(*), max(step_order) INTO v_steps, v_max FROM route_steps WHERE rule_version_id = NEW.id;
    IF v_steps = 0 THEN
      RAISE EXCEPTION 'A rule version needs at least one route step before it is published'
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_max <> v_steps THEN
      RAISE EXCEPTION 'Route steps must be numbered 1 to % with no gap', v_steps
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT max(effective_from) INTO v_latest FROM service_rule_versions
      WHERE service_id = NEW.service_id AND published_at IS NOT NULL AND id <> NEW.id;
    IF v_latest IS NOT NULL AND NEW.effective_from < v_latest THEN
      RAISE EXCEPTION 'A new rule version can''t take effect before % (the latest published version)', v_latest
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER service_rule_versions_guard
  BEFORE INSERT OR UPDATE OR DELETE ON service_rule_versions
  FOR EACH ROW EXECUTE FUNCTION eharmony_guard_rule_version();
--> statement-breakpoint
CREATE TRIGGER service_rule_versions_no_truncate
  BEFORE TRUNCATE ON service_rule_versions
  FOR EACH STATEMENT EXECUTE FUNCTION eharmony_guard_rule_version();
--> statement-breakpoint
CREATE FUNCTION eharmony_guard_route_step() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_published timestamptz;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION '% is not allowed on route steps: published versions are read-only', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- FOR SHARE waits for a concurrent publish of the same version to finish,
  -- so a step can't slip in while the version is being published.
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT published_at INTO v_published FROM service_rule_versions WHERE id = OLD.rule_version_id FOR SHARE;
    IF v_published IS NOT NULL THEN
      RAISE EXCEPTION 'Route steps of a published rule version are read-only: % is not allowed', TG_OP
        USING ERRCODE = 'insufficient_privilege',
              HINT = 'Publish a new version instead.';
    END IF;
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT published_at INTO v_published FROM service_rule_versions WHERE id = NEW.rule_version_id FOR SHARE;
    IF v_published IS NOT NULL THEN
      RAISE EXCEPTION 'Route steps of a published rule version are read-only: % is not allowed', TG_OP
        USING ERRCODE = 'insufficient_privilege',
              HINT = 'Publish a new version instead.';
    END IF;
    RETURN NEW;
  END IF;

  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER route_steps_guard
  BEFORE INSERT OR UPDATE OR DELETE ON route_steps
  FOR EACH ROW EXECUTE FUNCTION eharmony_guard_route_step();
--> statement-breakpoint
CREATE TRIGGER route_steps_no_truncate
  BEFORE TRUNCATE ON route_steps
  FOR EACH STATEMENT EXECUTE FUNCTION eharmony_guard_route_step();
--> statement-breakpoint
-- Same as 0001_guards.sql, plus: the pinned version must be published.
CREATE OR REPLACE FUNCTION eharmony_check_application_rules() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_service_id smallint;
  v_cap bigint;
  v_published timestamptz;
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.rule_version_id IS NOT NULL
     AND NEW.rule_version_id IS DISTINCT FROM OLD.rule_version_id THEN
    RAISE EXCEPTION 'An application stays pinned to the rule version it was submitted under'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.rule_version_id IS NOT NULL THEN
    SELECT service_id, entitlement_cap_sen, published_at INTO v_service_id, v_cap, v_published
      FROM service_rule_versions WHERE id = NEW.rule_version_id;
    IF v_service_id IS DISTINCT FROM NEW.service_id THEN
      RAISE EXCEPTION 'The pinned rule version belongs to a different service'
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_published IS NULL THEN
      RAISE EXCEPTION 'An application can only be pinned to a published rule version'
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
