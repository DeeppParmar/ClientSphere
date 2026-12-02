-- 002_rls_and_triggers.sql: Append-only triggers, updated_at triggers, non-superuser role, FORCE RLS

CREATE OR REPLACE FUNCTION prevent_immutable_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only; % is not allowed', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_log_immutable ON audit_log;
CREATE TRIGGER trg_audit_log_immutable
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION prevent_immutable_mutation();

DROP TRIGGER IF EXISTS trg_audit_access_log_immutable ON audit_access_log;
CREATE TRIGGER trg_audit_access_log_immutable
  BEFORE UPDATE OR DELETE ON audit_access_log
  FOR EACH ROW EXECUTE FUNCTION prevent_immutable_mutation();

DROP TRIGGER IF EXISTS trg_stage_history_immutable ON stage_history;
CREATE TRIGGER trg_stage_history_immutable
  BEFORE UPDATE OR DELETE ON stage_history
  FOR EACH ROW EXECUTE FUNCTION prevent_immutable_mutation();

DROP TRIGGER IF EXISTS trg_consents_immutable ON consents;
CREATE TRIGGER trg_consents_immutable
  BEFORE UPDATE OR DELETE ON consents
  FOR EACH ROW EXECUTE FUNCTION prevent_immutable_mutation();

CREATE OR REPLACE FUNCTION touch_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['companies','contacts','opportunities','leads','activities','imports','automation_rules','automation_steps']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON %I;', tbl, tbl);
    EXECUTE format('CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_updated_at();', tbl, tbl);
  END LOOP;
END $$;

-- Non-superuser, NOBYPASSRLS application role
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'clientsphere_app') THEN
    CREATE ROLE clientsphere_app WITH LOGIN PASSWORD 'change_me_app' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

GRANT USAGE ON SCHEMA public TO clientsphere_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO clientsphere_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO clientsphere_app;
-- Least privilege on append-only tables: no UPDATE/DELETE privileges for app role
REVOKE UPDATE, DELETE ON audit_log, audit_access_log, stage_history, consents FROM clientsphere_app;

-- FORCE ROW LEVEL SECURITY on every tenant-scoped table
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'teams','users','team_members','refresh_tokens','field_policies','custom_field_defs',
    'companies','contacts','contact_companies','pipelines','stages','stage_transitions',
    'opportunities','leads','opportunity_contacts','opportunity_team','stage_history',
    'activities','consents','audit_log','audit_access_log','outbox','idempotency_keys',
    'dead_letters','import_files','imports','import_rows',
    'automation_rules','automation_runs','automation_steps','assignment_pointers',
    'integration_connections','lead_capture_keys','webhook_events'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', t);
    EXECUTE format('DROP POLICY IF EXISTS org_isolation ON %I;', t);
    EXECUTE format(
      'CREATE POLICY org_isolation ON %I USING (current_setting(''app.bypass_rls'', true) = ''on'' OR (NULLIF(current_setting(''app.org_id'', true), '''') IS NOT NULL AND org_id = current_setting(''app.org_id'', true)::uuid)) WITH CHECK (current_setting(''app.bypass_rls'', true) = ''on'' OR (NULLIF(current_setting(''app.org_id'', true), '''') IS NOT NULL AND org_id = current_setting(''app.org_id'', true)::uuid));',
      t
    );
  END LOOP;
END $$;
