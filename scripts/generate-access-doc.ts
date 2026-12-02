import fs from 'node:fs/promises';
import path from 'node:path';
import { REPO_ROOT } from '../api/src/config.js';
import { ROUTE_REGISTRY } from '../api/src/lib/routeRegistry.js';

async function main() {
  const lines: string[] = [
    '# ClientSphere Access Control Matrix (`docs/ACCESS.md`)',
    '',
    'Generated directly from `api/src/lib/routeRegistry.ts` (`ROUTE_REGISTRY`), `api/src/lib/visibility.ts` (`visibleTo`), and `api/src/lib/fieldPolicy.ts` (`SUMMARY_DTO_WHITELIST` & `field_policies`).',
    '',
    '## Route Registry (Deny-by-Default)',
    '',
    '| Method | Path Pattern | Module | Allowed Roles |',
    '| :--- | :--- | :--- | :--- |',
  ];

  for (const r of ROUTE_REGISTRY) {
    const roles = r.roles === 'PUBLIC' ? '`PUBLIC` (API Key / HMAC / Auth)' : r.roles.map((x) => `\`${x}\``).join(', ');
    lines.push(`| \`${r.method}\` | \`${r.pathPattern}\` | ${r.module} | ${roles} |`);
  }

  lines.push(
    '',
    '## Row-Level Visibility (`visibleTo`) & Tenancy',
    '- **Tenancy**: `org_id` comes strictly from the JWT (`or lead_capture_keys`). Composite FKs `(id, org_id)` + Postgres `FORCE ROW LEVEL SECURITY` (`clientsphere_app` `NOBYPASSRLS`) isolate tenants. Cross-org IDs always return `404`.',
    '- **Share Scope**:',
    '  - `PRIVATE`: owner (`owner_id = user.id`) + managers of `team_id` (`team_members.is_manager = true`) + explicit `opportunity_team` collaborators.',
    '  - `TEAM` (default): owner + members/managers of `team_id` + `opportunity_team` collaborators.',
    '  - `ORG`: anyone in the organization with module access.',
    '- **Admin boundary**: `crm_admin` configures users, teams, pipelines, custom fields, field policies, automation, and reads audit logs — `crm_admin` has **no** access to CRM record routes (`/leads`, `/contacts`, `/companies`, `/opportunities`, `/activities`, `/imports`).',
    '',
    '## Field Masking & Summary DTO Whitelist',
    '- List & global-search endpoints serialize only `SUMMARY_DTO_WHITELIST` fields (never `email`, `phone`, `internal_margin`, or `custom_fields`).',
    '- Detail & export serializers evaluate `field_policies` (`HIDDEN` removes field, `MASKED` masks `j***@acme.com` / `••••1234`, `READ_ONLY` rejects PATCH mutations with `403`).',
    '- Non-owner reads of unmasked sensitive fields and import commits append to `audit_access_log`.',
    '- Mutation `audit_log` diffs displayed to `crm_admin` are filtered through `field_policies`.',
    ''
  );

  const outPath = path.join(REPO_ROOT, 'docs', 'ACCESS.md');
  await fs.writeFile(outPath, lines.join('\n'), 'utf8');
  console.log(`Generated ${outPath} with ${ROUTE_REGISTRY.length} registered routes.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
