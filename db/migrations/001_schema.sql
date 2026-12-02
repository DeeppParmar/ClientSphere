-- 001_schema.sql: ClientSphere multi-tenant CRM relational schema (A03)

-- Organizations (tenants)
CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  default_region CHAR(2) NOT NULL DEFAULT 'US',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);

-- Teams inside an organization
CREATE TABLE IF NOT EXISTS teams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  region TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ,
  UNIQUE (id, org_id),
  UNIQUE (org_id, name)
);

-- Users with fixed RBAC roles and status
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('sales_rep', 'sales_manager', 'marketing_user', 'support_user', 'crm_admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ,
  UNIQUE (id, org_id),
  UNIQUE (org_id, email)
);

-- Team membership + manager flag (supports managers overseeing 1+ teams)
CREATE TABLE IF NOT EXISTS team_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  team_id UUID NOT NULL,
  user_id UUID NOT NULL,
  is_manager BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (team_id, user_id),
  FOREIGN KEY (team_id, org_id) REFERENCES teams(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (user_id, org_id) REFERENCES users(id, org_id) ON DELETE RESTRICT
);

-- Rotating hashed refresh tokens with revocation tracking
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  family_id UUID NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  replaced_by_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id, org_id) REFERENCES users(id, org_id) ON DELETE RESTRICT
);

-- Per-role field policy: HIDDEN | MASKED | READ_ONLY
CREATE TABLE IF NOT EXISTS field_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('lead', 'contact', 'company', 'opportunity')),
  field_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('sales_rep', 'sales_manager', 'marketing_user', 'support_user', 'crm_admin')),
  mode TEXT NOT NULL CHECK (mode IN ('HIDDEN', 'MASKED', 'READ_ONLY')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, entity_type, field_name, role)
);

-- Custom field definitions validated server-side
CREATE TABLE IF NOT EXISTS custom_field_defs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('lead', 'contact', 'company', 'opportunity')),
  field_key TEXT NOT NULL,
  label TEXT NOT NULL,
  field_type TEXT NOT NULL CHECK (field_type IN ('text', 'number', 'date', 'boolean', 'select')),
  options JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_required BOOLEAN NOT NULL DEFAULT false,
  is_restricted BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ,
  UNIQUE (id, org_id),
  UNIQUE (org_id, entity_type, field_key)
);

-- Companies
CREATE TABLE IF NOT EXISTS companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  domain TEXT,
  normalized_domain TEXT,
  industry TEXT,
  employee_count INT CHECK (employee_count IS NULL OR employee_count >= 0),
  annual_revenue NUMERIC(14, 2) CHECK (annual_revenue IS NULL OR annual_revenue >= 0),
  owner_id UUID NOT NULL,
  team_id UUID,
  share_scope TEXT NOT NULL DEFAULT 'TEAM' CHECK (share_scope IN ('PRIVATE', 'TEAM', 'ORG')),
  custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ,
  UNIQUE (id, org_id),
  FOREIGN KEY (owner_id, org_id) REFERENCES users(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (team_id, org_id) REFERENCES teams(id, org_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_companies_org_domain
  ON companies (org_id, normalized_domain)
  WHERE normalized_domain IS NOT NULL AND archived_at IS NULL;

-- Contacts
CREATE TABLE IF NOT EXISTS contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT,
  normalized_email TEXT,
  phone TEXT,
  normalized_phone TEXT,
  job_title TEXT,
  owner_id UUID NOT NULL,
  team_id UUID,
  share_scope TEXT NOT NULL DEFAULT 'TEAM' CHECK (share_scope IN ('PRIVATE', 'TEAM', 'ORG')),
  merged_into_id UUID,
  custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ,
  UNIQUE (id, org_id),
  FOREIGN KEY (owner_id, org_id) REFERENCES users(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (team_id, org_id) REFERENCES teams(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (merged_into_id, org_id) REFERENCES contacts(id, org_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_contacts_org_email
  ON contacts (org_id, normalized_email)
  WHERE normalized_email IS NOT NULL AND archived_at IS NULL AND merged_into_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_contacts_org_phone
  ON contacts (org_id, normalized_phone)
  WHERE normalized_phone IS NOT NULL AND archived_at IS NULL AND merged_into_id IS NULL;

-- Many-to-many contact <-> company with exactly ONE primary per contact
CREATE TABLE IF NOT EXISTS contact_companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  contact_id UUID NOT NULL,
  company_id UUID NOT NULL,
  role_title TEXT NOT NULL DEFAULT 'Member',
  is_primary BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, org_id),
  UNIQUE (contact_id, company_id),
  FOREIGN KEY (contact_id, org_id) REFERENCES contacts(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id, org_id) REFERENCES companies(id, org_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_contact_companies_one_primary
  ON contact_companies (contact_id)
  WHERE is_primary = true;

-- Pipelines & ordered stages
CREATE TABLE IF NOT EXISTS pipelines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ,
  UNIQUE (id, org_id),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS stages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  pipeline_id UUID NOT NULL,
  name TEXT NOT NULL,
  position INT NOT NULL,
  probability INT NOT NULL CHECK (probability >= 0 AND probability <= 100),
  is_won BOOLEAN NOT NULL DEFAULT false,
  is_lost BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, org_id),
  UNIQUE (pipeline_id, position),
  CHECK (NOT (is_won AND is_lost)),
  FOREIGN KEY (pipeline_id, org_id) REFERENCES pipelines(id, org_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS stage_transitions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  pipeline_id UUID NOT NULL,
  from_stage_id UUID NOT NULL,
  to_stage_id UUID NOT NULL,
  requires_manager BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (pipeline_id, from_stage_id, to_stage_id),
  FOREIGN KEY (pipeline_id, org_id) REFERENCES pipelines(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (from_stage_id, org_id) REFERENCES stages(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (to_stage_id, org_id) REFERENCES stages(id, org_id) ON DELETE RESTRICT
);

-- Opportunities
CREATE TABLE IF NOT EXISTS opportunities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  pipeline_id UUID NOT NULL,
  stage_id UUID NOT NULL,
  company_id UUID NOT NULL,
  owner_id UUID NOT NULL,
  team_id UUID,
  share_scope TEXT NOT NULL DEFAULT 'TEAM' CHECK (share_scope IN ('PRIVATE', 'TEAM', 'ORG')),
  amount NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (amount >= 0),
  close_date DATE,
  lost_reason TEXT,
  custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ,
  UNIQUE (id, org_id),
  FOREIGN KEY (pipeline_id, org_id) REFERENCES pipelines(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (stage_id, org_id) REFERENCES stages(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id, org_id) REFERENCES companies(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (owner_id, org_id) REFERENCES users(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (team_id, org_id) REFERENCES teams(id, org_id) ON DELETE RESTRICT
);

-- Leads
CREATE TABLE IF NOT EXISTS leads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT,
  normalized_email TEXT,
  phone TEXT,
  normalized_phone TEXT,
  company_name TEXT,
  normalized_domain TEXT,
  job_title TEXT,
  country TEXT DEFAULT 'US',
  source TEXT NOT NULL DEFAULT 'manual',
  external_id TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'qualified', 'converted', 'disqualified')),
  score INT NOT NULL DEFAULT 0,
  score_factors JSONB NOT NULL DEFAULT '[]'::jsonb,
  owner_id UUID NOT NULL,
  team_id UUID,
  share_scope TEXT NOT NULL DEFAULT 'TEAM' CHECK (share_scope IN ('PRIVATE', 'TEAM', 'ORG')),
  custom_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  converted_contact_id UUID,
  converted_company_id UUID,
  converted_opportunity_id UUID,
  converted_at TIMESTAMPTZ,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ,
  UNIQUE (id, org_id),
  FOREIGN KEY (owner_id, org_id) REFERENCES users(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (team_id, org_id) REFERENCES teams(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (converted_contact_id, org_id) REFERENCES contacts(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (converted_company_id, org_id) REFERENCES companies(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (converted_opportunity_id, org_id) REFERENCES opportunities(id, org_id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_org_email
  ON leads (org_id, normalized_email)
  WHERE normalized_email IS NOT NULL AND archived_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_org_phone
  ON leads (org_id, normalized_phone)
  WHERE normalized_phone IS NOT NULL AND archived_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_org_external
  ON leads (org_id, source, external_id)
  WHERE external_id IS NOT NULL AND archived_at IS NULL;

-- Opportunity <-> Contacts M2M
CREATE TABLE IF NOT EXISTS opportunity_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  opportunity_id UUID NOT NULL,
  contact_id UUID NOT NULL,
  role TEXT NOT NULL DEFAULT 'Stakeholder',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (opportunity_id, contact_id),
  FOREIGN KEY (opportunity_id, org_id) REFERENCES opportunities(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (contact_id, org_id) REFERENCES contacts(id, org_id) ON DELETE RESTRICT
);

-- Opportunity Collaborators
CREATE TABLE IF NOT EXISTS opportunity_team (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  opportunity_id UUID NOT NULL,
  user_id UUID NOT NULL,
  role TEXT NOT NULL DEFAULT 'collaborator',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (opportunity_id, user_id),
  FOREIGN KEY (opportunity_id, org_id) REFERENCES opportunities(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (user_id, org_id) REFERENCES users(id, org_id) ON DELETE RESTRICT
);

-- Append-only stage change history
CREATE TABLE IF NOT EXISTS stage_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  opportunity_id UUID NOT NULL,
  from_stage_id UUID,
  to_stage_id UUID NOT NULL,
  changed_by UUID NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (opportunity_id, org_id) REFERENCES opportunities(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (from_stage_id, org_id) REFERENCES stages(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (to_stage_id, org_id) REFERENCES stages(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (changed_by, org_id) REFERENCES users(id, org_id) ON DELETE RESTRICT
);

-- Activities (task | call | email | meeting | note) linked to >= 1 CRM entity
CREATE TABLE IF NOT EXISTS activities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK (type IN ('task', 'call', 'email', 'meeting', 'note')),
  subject TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'cancelled')),
  due_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  assignee_id UUID,
  owner_id UUID NOT NULL,
  team_id UUID,
  share_scope TEXT NOT NULL DEFAULT 'TEAM' CHECK (share_scope IN ('PRIVATE', 'TEAM', 'ORG')),
  lead_id UUID,
  contact_id UUID,
  company_id UUID,
  opportunity_id UUID,
  provider_call_id TEXT,
  call_direction TEXT CHECK (call_direction IS NULL OR call_direction IN ('inbound', 'outbound')),
  duration_seconds INT CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  call_outcome TEXT,
  start_at TIMESTAMPTZ,
  end_at TIMESTAMPTZ,
  attendees JSONB NOT NULL DEFAULT '[]'::jsonb,
  ics_sequence INT NOT NULL DEFAULT 0,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ,
  UNIQUE (id, org_id),
  CHECK (num_nonnulls(lead_id, contact_id, company_id, opportunity_id) >= 1),
  FOREIGN KEY (assignee_id, org_id) REFERENCES users(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (owner_id, org_id) REFERENCES users(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (team_id, org_id) REFERENCES teams(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (lead_id, org_id) REFERENCES leads(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (contact_id, org_id) REFERENCES contacts(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id, org_id) REFERENCES companies(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (opportunity_id, org_id) REFERENCES opportunities(id, org_id) ON DELETE RESTRICT
);

-- Append-only consents
CREATE TABLE IF NOT EXISTS consents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('lead', 'contact')),
  subject_id UUID NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'phone', 'marketing')),
  status TEXT NOT NULL CHECK (status IN ('granted', 'revoked')),
  policy_version TEXT NOT NULL,
  source TEXT NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Append-only mutation audit log
CREATE TABLE IF NOT EXISTS audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  actor_id UUID,
  entity_type TEXT NOT NULL,
  entity_id UUID NOT NULL,
  action TEXT NOT NULL,
  before_data JSONB,
  after_data JSONB,
  request_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Append-only sensitive access / commit / policy-change audit log
CREATE TABLE IF NOT EXISTS audit_access_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  actor_id UUID NOT NULL,
  actor_role TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id UUID,
  access_type TEXT NOT NULL CHECK (access_type IN ('read_sensitive', 'export', 'import_commit', 'field_policy_change')),
  fields_accessed TEXT[] NOT NULL,
  request_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Transactional outbox for at-least-once event dispatch
CREATE TABLE IF NOT EXISTS outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id UUID NOT NULL,
  payload JSONB NOT NULL,
  chain_id UUID NOT NULL DEFAULT gen_random_uuid(),
  depth INT NOT NULL DEFAULT 0,
  origin TEXT NOT NULL DEFAULT 'user',
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- HTTP Idempotency Keys (24h retention)
CREATE TABLE IF NOT EXISTS idempotency_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_status INT NOT NULL,
  response_body JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, idempotency_key, method, path)
);

-- Background job execution & dead-letter registry
CREATE TABLE IF NOT EXISTS job_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID REFERENCES organizations(id) ON DELETE RESTRICT,
  job_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS dead_letters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  run_id UUID,
  step_id UUID,
  job_name TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT NOT NULL,
  replayed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- CSV Import Files (raw UTF-8 bytes stored in Postgres <=5 MB) & Imports
CREATE TABLE IF NOT EXISTS import_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  filename TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  content_bytes BYTEA NOT NULL,
  size_bytes INT NOT NULL CHECK (size_bytes <= 5242880),
  row_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, org_id),
  UNIQUE (org_id, file_hash)
);

CREATE TABLE IF NOT EXISTS imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  file_id UUID NOT NULL,
  created_by UUID NOT NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('lead', 'contact', 'company')),
  filename TEXT NOT NULL,
  file_hash TEXT NOT NULL,
  duplicate_mode TEXT NOT NULL DEFAULT 'SKIP' CHECK (duplicate_mode IN ('SKIP', 'UPDATE_EMPTY')),
  status TEXT NOT NULL DEFAULT 'uploaded' CHECK (status IN ('uploaded', 'mapped', 'dry_run', 'committing', 'completed', 'failed')),
  column_mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  total_rows INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, org_id),
  FOREIGN KEY (file_id, org_id) REFERENCES import_files(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (created_by, org_id) REFERENCES users(id, org_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS import_rows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  import_id UUID NOT NULL,
  row_no INT NOT NULL,
  raw_data JSONB NOT NULL,
  normalized_data JSONB,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'created', 'updated', 'skipped', 'duplicate', 'failed')),
  error_code TEXT,
  error_message TEXT,
  created_record_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (import_id, row_no),
  FOREIGN KEY (import_id, org_id) REFERENCES imports(id, org_id) ON DELETE RESTRICT
);

-- Workflow Automation Engine
CREATE TABLE IF NOT EXISTS automation_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('record_created', 'stage_changed', 'field_changed', 'task_overdue')),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('lead', 'contact', 'company', 'opportunity', 'activity')),
  conditions JSONB NOT NULL DEFAULT '{"op":"AND","rules":[]}'::jsonb,
  actions JSONB NOT NULL DEFAULT '[]'::jsonb,
  ignore_automation_originated BOOLEAN NOT NULL DEFAULT true,
  rate_limit_per_hour INT NOT NULL DEFAULT 60,
  is_active BOOLEAN NOT NULL DEFAULT true,
  disabled_reason TEXT,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ,
  UNIQUE (id, org_id)
);

CREATE TABLE IF NOT EXISTS automation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  rule_id UUID NOT NULL,
  event_id UUID NOT NULL,
  record_type TEXT NOT NULL,
  record_id UUID NOT NULL,
  chain_id UUID NOT NULL,
  depth INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'halted_loop', 'dead_letter', 'skipped_rate_fuse', 'skipped_no_consent')),
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  UNIQUE (id, org_id),
  UNIQUE (rule_id, record_id, event_id),
  FOREIGN KEY (rule_id, org_id) REFERENCES automation_rules(id, org_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS automation_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  run_id UUID NOT NULL,
  step_idx INT NOT NULL,
  action_type TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed', 'retrying', 'dead_letter', 'skipped_no_consent')),
  attempts INT NOT NULL DEFAULT 0,
  next_retry_at TIMESTAMPTZ,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  result JSONB,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, step_idx),
  FOREIGN KEY (run_id, org_id) REFERENCES automation_runs(id, org_id) ON DELETE RESTRICT
);

-- Round-robin assignment pointers per org/team
CREATE TABLE IF NOT EXISTS assignment_pointers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  team_id UUID NOT NULL,
  last_user_idx INT NOT NULL DEFAULT -1,
  last_user_id UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, team_id),
  FOREIGN KEY (team_id, org_id) REFERENCES teams(id, org_id) ON DELETE RESTRICT
);

-- Integrations, Capture Keys & Webhook Deduplication
CREATE TABLE IF NOT EXISTS integration_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK (type IN ('email_mailpit', 'calendar_ics', 'telephony_mock', 'lead_capture', 'webhook_outbound')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ERROR', 'DISABLED')),
  encrypted_config TEXT,
  config_iv TEXT,
  config_tag TEXT,
  last_success_at TIMESTAMPTZ,
  last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, type)
);

CREATE TABLE IF NOT EXISTS lead_capture_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL DEFAULT 'web_form',
  scopes TEXT[] NOT NULL DEFAULT ARRAY['leads:write'],
  is_active BOOLEAN NOT NULL DEFAULT true,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  provider TEXT NOT NULL,
  provider_event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_event_id)
);
