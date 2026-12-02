import { execSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
let gitLog = '';
try {
  gitLog = execSync('git log -n 25 --pretty=format:"- %h %s (%ad)" --date=short', { cwd: root, encoding: 'utf8' }).trim();
} catch {
  gitLog = '- Initial ClientSphere multi-tenant CRM release (git log unavailable)';
}

const content = `# Changelog

All notable releases and engineering verification milestones for **ClientSphere**.

## v1.1.0 — Sandbox Multi-Tenant CRM Release
- **Tenancy & RLS**: \`organizations\`, \`team_members (is_manager)\`, composite \`(id, org_id)\` foreign keys, non-superuser \`clientsphere_app\` with \`FORCE ROW LEVEL SECURITY\`, \`SET LOCAL app.org_id\`.
- **Auth & RBAC**: In-memory JWT access tokens, rotating hashed refresh tokens in \`httpOnly; SameSite=Strict\` cookie + \`X-CSRF-Refresh\`, central deny-by-default \`ROUTE_REGISTRY\`, \`share_scope\` (\`PRIVATE|TEAM|ORG\`), \`field_policies\` (\`HIDDEN|MASKED|READ_ONLY\`).
- **Concurrency & Reliability**: \`If-Match\` optimistic locking (\`428\` missing / \`409\` conflict with \`currentVersion\` + \`current\`), \`Idempotency-Key\` (24h store), chunked (500-row) CSV import resume via \`import_files\` + \`import_rows\`, transactional \`outbox\` + \`dead_letters\` + \`job_runs\`.
- **Intelligence Service (\`py/\`)**: Internal-only FastAPI service enforcing \`X-Service-Token\`, deterministic \`input_hash\`, \`Decimal\` \`ROUND_HALF_UP\` forecasting, \`insufficient_data\` velocity guard, and RapidFuzz duplicate bands.
- **UI & Ops**: Light-only UI with \`"SANDBOX - synthetic data"\` tag, \`/\` search shortcut, field-level 409 diff dialog, confirm dialogs, Prometheus alerts + Grafana dashboard, Docker Secrets + Caddy TLS reverse proxy.

## Recent Commits
${gitLog}
`;

await fs.writeFile(path.join(root, 'CHANGELOG.md'), content, 'utf8');
console.log('Generated CHANGELOG.md');
