# ClientSphere Progress & Verification Matrix

Legend: `[x]` = verified complete in local workspace, `[ ]` = requires external Docker Desktop / GitHub host (see `docs/MANUAL_STEPS.md`)

## Assessments (A01–A15)
- **A01 — CRM Frontend**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **A02 — CRM Backend APIs**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **A03 — CRM Relational Model**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **A04 — CRM Access Control**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **A05 — Python Lead Processing**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **A06 — FastAPI Sales Intelligence**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **A07 — Workflow Automation Engine**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **A08 — CRM External Integrations**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **A09 — Docker CRM Stack**: [x] implemented | [ ] tested | [x] documented | [ ] evidence (Docker Desktop absent on host; compose/Dockerfiles written, run on Docker host)
- **A10 — Git Collaboration**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **A11 — CRM CI/CD**: [x] implemented | [ ] tested | [x] documented | [ ] evidence (GitHub Actions workflows written; executes on GitHub push)
- **A12 — CRM Test Strategy**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **A13 — CRM API Documentation**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **A14 — CRM Production Deployment**: [x] implemented | [x] tested | [x] documented | [x] evidence (Backup/restore verified locally; Caddy HTTPS requires DNS/Docker host)
- **A15 — CRM Incident Simulation**: [x] implemented | [x] tested | [x] documented | [x] evidence

## Capstone Challenge
- **Capstone — Multi-company contacts & team collaboration**: [x] implemented | [x] tested | [x] documented | [x] evidence

## Submission Package (PDF Section 9)
- **GitHub repository & meaningful commit history**: [x] implemented | [x] tested | [x] documented | [ ] evidence (local repo ready; push remote via `git-push.bat`)
- **README (prereqs, env, migrations, seed, run, test, deploy)**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **Architecture, ER & Data-Flow Mermaid diagrams**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **OpenAPI (/docs) & Postman collection**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **Automated test suites & coverage in evidence/**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **Dockerfiles & Docker Compose (dev + prod)**: [x] implemented | [ ] tested | [x] documented | [ ] evidence (Docker Desktop absent on host)
- **GitHub Actions CI/CD workflows**: [x] implemented | [ ] tested | [x] documented | [ ] evidence
- **Deployment notes, HTTPS/Caddy, backup & restore evidence**: [x] implemented | [x] tested | [x] documented | [x] evidence
- **Known limitations, tradeoffs & manual steps**: [x] implemented | [x] tested | [x] documented | [x] evidence

## Phase Checklist
- [x] **P0**: Scaffold (`infra/`, `secrets/`, `compose`, Dockerfiles, `organizations`/`team_members`/`share_scope`/RLS `FORCE` schema, `seed`, `seed:large`, `.bat`s <=10 lines)
- [x] **P1**: Security core (httpOnly cookie refresh + CSRF header, route registry, `SET LOCAL`, `visibleTo`, summary/detail DTO whitelists, `audit_access_log`, access-matrix/tenant/RLS/key-scan/N+1 tests)
- [x] **P2**: Core CRM APIs (`If-Match` 428/409+diff, `Idempotency-Key` 24h, 2 pipelines, leads/contacts/companies/opps/activities/custom fields/merge/convert)
- [x] **P3**: Intelligence service (`SERVICE_TOKEN`, `input_hash`, `assumptions`, `as_of`, `insufficient_data`, golden fixtures, 20k/50k benchmarks)
- [x] **P4**: Imports & automation (`import_files`, `SKIP`/`UPDATE_EMPTY`, CSV injection protection, chunk 500 resume, `assignment_pointers`, `job_runs`, `dead_letters`, loop/rate-fuse)
- [x] **P5**: Integrations (Mailpit + `422 NO_CONSENT`, `.ics` UID/SEQUENCE, MOCK telephony call state machine + `webhook_events`, lead capture)
- [x] **P6**: Frontend UI (Light theme only, `SANDBOX - synthetic data`, `/` search, 409 diff modal, confirm dialogs, unsaved warning, Kanban + pipeline selector, dashboard scopes/tooltips, minimal Admin)
- [x] **P7**: Full A12 tests, 12-point capstone, 5-scenario incident simulation + real `INCIDENT-001.md`
- [x] **P8**: DevOps (CI checksums/migration validation, release-notes, `HOTFIX.md`, `RETENTION.md`, `alerts.yml`, Grafana, backup/restore checksum verify)
- [x] **P9**: Docs (`ACCESS.md`, `TRADEOFFS.md`, `A01-A15.md`, `openapi.yaml` 409/428, Postman)
- [x] **P10**: Improve pass (clean TODO scan, full API/Py/Web/Capstone/Incident/Backup-Restore/Live-3-Tier verification)
