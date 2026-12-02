-- 003_indexes_and_policies.sql: Real query indexes (composite, partial, GIN custom fields, pg_trgm, keyset)

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Composite & partial indexes matching CRM list, reporting & keyset pagination
CREATE INDEX IF NOT EXISTS idx_leads_org_owner_status ON leads (org_id, owner_id, status) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_leads_org_created_id ON leads (org_id, created_at DESC, id DESC) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_contacts_org_owner ON contacts (org_id, owner_id) WHERE archived_at IS NULL AND merged_into_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_contacts_org_created_id ON contacts (org_id, created_at DESC, id DESC) WHERE archived_at IS NULL AND merged_into_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_companies_org_owner ON companies (org_id, owner_id) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_companies_org_created_id ON companies (org_id, created_at DESC, id DESC) WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_opps_org_owner_stage ON opportunities (org_id, owner_id, stage_id) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_opps_org_stage_close ON opportunities (org_id, stage_id, close_date) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_opps_org_created_id ON opportunities (org_id, created_at DESC, id DESC) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_opps_open_forecast ON opportunities (org_id, pipeline_id, stage_id, close_date)
  WHERE archived_at IS NULL AND lost_reason IS NULL;

-- Custom fields JSONB GIN indexes
CREATE INDEX IF NOT EXISTS idx_leads_custom_gin ON leads USING gin (custom_fields);
CREATE INDEX IF NOT EXISTS idx_contacts_custom_gin ON contacts USING gin (custom_fields);
CREATE INDEX IF NOT EXISTS idx_companies_custom_gin ON companies USING gin (custom_fields);
CREATE INDEX IF NOT EXISTS idx_opps_custom_gin ON opportunities USING gin (custom_fields);

-- Relationship, timeline, outbox & team membership lookups
CREATE INDEX IF NOT EXISTS idx_team_members_user ON team_members (org_id, user_id, team_id);
CREATE INDEX IF NOT EXISTS idx_contact_companies_company ON contact_companies (org_id, company_id);
CREATE INDEX IF NOT EXISTS idx_opp_team_user ON opportunity_team (org_id, user_id, opportunity_id);
CREATE INDEX IF NOT EXISTS idx_activities_org_due ON activities (org_id, status, due_at) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_activities_lead ON activities (org_id, lead_id, created_at DESC) WHERE lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_activities_contact ON activities (org_id, contact_id, created_at DESC) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_activities_company ON activities (org_id, company_id, created_at DESC) WHERE company_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_activities_opp ON activities (org_id, opportunity_id, created_at DESC) WHERE opportunity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_outbox_unprocessed ON outbox (created_at) WHERE processed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_consents_latest ON consents (org_id, subject_type, subject_id, channel, captured_at DESC);

-- Trigram search indexes
CREATE INDEX IF NOT EXISTS idx_leads_trgm_name ON leads USING gin ((first_name || ' ' || last_name) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_contacts_trgm_name ON contacts USING gin ((first_name || ' ' || last_name) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_companies_trgm_name ON companies USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_opps_trgm_title ON opportunities USING gin (title gin_trgm_ops);
