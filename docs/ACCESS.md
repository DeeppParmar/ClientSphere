# ClientSphere Access Control Matrix (`docs/ACCESS.md`)

Generated directly from `api/src/lib/routeRegistry.ts` (`ROUTE_REGISTRY`), `api/src/lib/visibility.ts` (`visibleTo`), and `api/src/lib/fieldPolicy.ts` (`SUMMARY_DTO_WHITELIST` & `field_policies`).

## Route Registry (Deny-by-Default)

| Method | Path Pattern | Module | Allowed Roles |
| :--- | :--- | :--- | :--- |
| `POST` | `/auth/login` | auth | `PUBLIC` (API Key / HMAC / Auth) |
| `POST` | `/auth/refresh` | auth | `PUBLIC` (API Key / HMAC / Auth) |
| `POST` | `/auth/logout` | auth | `PUBLIC` (API Key / HMAC / Auth) |
| `GET` | `/auth/me` | auth | `sales_rep`, `sales_manager`, `marketing_user`, `support_user`, `crm_admin` |
| `POST` | `/capture/leads` | capture | `PUBLIC` (API Key / HMAC / Auth) |
| `POST` | `/webhooks/telephony` | webhooks | `PUBLIC` (API Key / HMAC / Auth) |
| `GET` | `/leads` | leads | `sales_rep`, `sales_manager`, `marketing_user` |
| `GET` | `/leads/export` | leads | `sales_rep`, `sales_manager`, `marketing_user` |
| `POST` | `/leads` | leads | `sales_rep`, `sales_manager`, `marketing_user` |
| `GET` | `/leads/:id` | leads | `sales_rep`, `sales_manager`, `marketing_user` |
| `PATCH` | `/leads/:id` | leads | `sales_rep`, `sales_manager`, `marketing_user` |
| `DELETE` | `/leads/:id` | leads | `sales_rep`, `sales_manager`, `marketing_user` |
| `POST` | `/leads/:id/unarchive` | leads | `sales_rep`, `sales_manager`, `marketing_user` |
| `POST` | `/leads/:id/convert` | leads | `sales_rep`, `sales_manager` |
| `GET` | `/leads/:id/duplicates` | leads | `sales_rep`, `sales_manager`, `marketing_user` |
| `GET` | `/contacts` | contacts | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `GET` | `/contacts/export` | contacts | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `POST` | `/contacts` | contacts | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `GET` | `/contacts/:id` | contacts | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `PATCH` | `/contacts/:id` | contacts | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `DELETE` | `/contacts/:id` | contacts | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `POST` | `/contacts/:id/unarchive` | contacts | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `GET` | `/contacts/:id/duplicates` | contacts | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `POST` | `/contacts/:id/companies` | relationships | `sales_rep`, `sales_manager`, `marketing_user` |
| `PATCH` | `/contacts/:id/companies/:companyId/primary` | relationships | `sales_rep`, `sales_manager`, `marketing_user` |
| `DELETE` | `/contacts/:id/companies/:companyId` | relationships | `sales_rep`, `sales_manager`, `marketing_user` |
| `POST` | `/contacts/:id/merge` | contacts | `sales_rep`, `sales_manager` |
| `GET` | `/companies` | companies | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `GET` | `/companies/export` | companies | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `POST` | `/companies` | companies | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `GET` | `/companies/:id` | companies | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `PATCH` | `/companies/:id` | companies | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `DELETE` | `/companies/:id` | companies | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `POST` | `/companies/:id/unarchive` | companies | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `GET` | `/opportunities` | opportunities | `sales_rep`, `sales_manager` |
| `GET` | `/opportunities/kanban` | opportunities | `sales_rep`, `sales_manager` |
| `GET` | `/opportunities/export` | opportunities | `sales_rep`, `sales_manager` |
| `POST` | `/opportunities` | opportunities | `sales_rep`, `sales_manager` |
| `GET` | `/opportunities/:id` | opportunities | `sales_rep`, `sales_manager` |
| `PATCH` | `/opportunities/:id` | opportunities | `sales_rep`, `sales_manager` |
| `DELETE` | `/opportunities/:id` | opportunities | `sales_rep`, `sales_manager` |
| `POST` | `/opportunities/:id/stage` | opportunities | `sales_rep`, `sales_manager` |
| `POST` | `/opportunities/:id/collaborators` | opportunities | `sales_rep`, `sales_manager` |
| `DELETE` | `/opportunities/:id/collaborators/:userId` | opportunities | `sales_rep`, `sales_manager` |
| `POST` | `/opportunities/:id/contacts` | relationships | `sales_rep`, `sales_manager` |
| `GET` | `/pipelines` | pipelines | `sales_rep`, `sales_manager`, `crm_admin` |
| `GET` | `/activities` | activities | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `POST` | `/activities` | activities | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `PATCH` | `/activities/:id` | activities | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `POST` | `/activities/:id/cancel` | activities | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `GET` | `/imports` | imports | `sales_rep`, `sales_manager`, `marketing_user` |
| `POST` | `/imports/upload` | imports | `sales_rep`, `sales_manager`, `marketing_user` |
| `POST` | `/imports/:id/map` | imports | `sales_rep`, `sales_manager`, `marketing_user` |
| `POST` | `/imports/:id/dry-run` | imports | `sales_rep`, `sales_manager`, `marketing_user` |
| `POST` | `/imports/:id/commit` | imports | `sales_rep`, `sales_manager`, `marketing_user` |
| `GET` | `/imports/:id` | imports | `sales_rep`, `sales_manager`, `marketing_user` |
| `GET` | `/imports/:id/errors.csv` | imports | `sales_rep`, `sales_manager`, `marketing_user` |
| `GET` | `/automations` | automation | `crm_admin`, `sales_manager`, `sales_rep` |
| `POST` | `/automations` | automation | `crm_admin`, `sales_manager` |
| `PATCH` | `/automations/:id` | automation | `crm_admin`, `sales_manager` |
| `GET` | `/automations/runs` | automation | `crm_admin`, `sales_manager`, `sales_rep` |
| `GET` | `/automations/dead-letters` | automation | `crm_admin`, `sales_manager` |
| `POST` | `/automations/steps/:stepId/replay` | automation | `crm_admin`, `sales_manager` |
| `POST` | `/automations/process-outbox` | automation | `crm_admin`, `sales_manager`, `sales_rep` |
| `GET` | `/integrations` | integrations | `crm_admin`, `sales_manager` |
| `PUT` | `/integrations/:provider` | integrations | `crm_admin` |
| `POST` | `/integrations/lead-capture-keys` | integrations | `crm_admin` |
| `DELETE` | `/integrations/lead-capture-keys/:id` | integrations | `crm_admin` |
| `POST` | `/integrations/telephony/call` | integrations | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `GET` | `/search` | search | `sales_rep`, `sales_manager`, `marketing_user`, `support_user`, `crm_admin` |
| `GET` | `/dashboard` | analytics | `sales_rep`, `sales_manager` |
| `POST` | `/consents` | consents | `sales_rep`, `sales_manager`, `marketing_user`, `support_user` |
| `GET` | `/users` | users | `sales_rep`, `sales_manager`, `marketing_user`, `support_user`, `crm_admin` |
| `POST` | `/users` | users | `crm_admin` |
| `PATCH` | `/users/:id` | users | `crm_admin` |
| `GET` | `/teams` | teams | `sales_rep`, `sales_manager`, `marketing_user`, `support_user`, `crm_admin` |
| `POST` | `/teams` | teams | `crm_admin` |
| `GET` | `/field-policies` | audit | `crm_admin`, `sales_manager` |
| `PUT` | `/field-policies` | audit | `crm_admin` |
| `GET` | `/custom-fields` | custom_fields | `sales_rep`, `sales_manager`, `marketing_user`, `support_user`, `crm_admin` |
| `POST` | `/custom-fields` | custom_fields | `crm_admin` |
| `GET` | `/audit-logs` | audit | `crm_admin` |
| `GET` | `/audit-access-logs` | audit | `crm_admin` |

## Row-Level Visibility (`visibleTo`) & Tenancy
- **Tenancy**: `org_id` comes strictly from the JWT (`or lead_capture_keys`). Composite FKs `(id, org_id)` + Postgres `FORCE ROW LEVEL SECURITY` (`clientsphere_app` `NOBYPASSRLS`) isolate tenants. Cross-org IDs always return `404`.
- **Share Scope**:
  - `PRIVATE`: owner (`owner_id = user.id`) + managers of `team_id` (`team_members.is_manager = true`) + explicit `opportunity_team` collaborators.
  - `TEAM` (default): owner + members/managers of `team_id` + `opportunity_team` collaborators.
  - `ORG`: anyone in the organization with module access.
- **Admin boundary**: `crm_admin` configures users, teams, pipelines, custom fields, field policies, automation, and reads audit logs — `crm_admin` has **no** access to CRM record routes (`/leads`, `/contacts`, `/companies`, `/opportunities`, `/activities`, `/imports`).

## Field Masking & Summary DTO Whitelist
- List & global-search endpoints serialize only `SUMMARY_DTO_WHITELIST` fields (never `email`, `phone`, `internal_margin`, or `custom_fields`).
- Detail & export serializers evaluate `field_policies` (`HIDDEN` removes field, `MASKED` masks `j***@acme.com` / `••••1234`, `READ_ONLY` rejects PATCH mutations with `403`).
- Non-owner reads of unmasked sensitive fields and import commits append to `audit_access_log`.
- Mutation `audit_log` diffs displayed to `crm_admin` are filtered through `field_policies`.
