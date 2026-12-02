# ClientSphere — Multi-Tenant Enterprise CRM

ClientSphere is a multi-tenant, least-privilege CRM platform built with Next.js App Router, Node 22 + Express + TypeScript (`pg` with `FORCE ROW LEVEL SECURITY`), PostgreSQL 16, Redis 7 + BullMQ, and a stateless authz-blind Python 3.12 FastAPI `intelligence` service.

> **Sandbox Notice**: All seeded accounts, leads, contacts, companies, and deals are synthetic (`SANDBOX - synthetic data`). Email uses Mailpit and telephony uses a `MOCK` webhook module ([docs/LIMITATIONS.md](docs/LIMITATIONS.md)).

## Architecture & Repository Layout

- `web/` — Next.js 15 App Router UI (TypeScript strict, Tailwind light theme, Radix primitives, TanStack Query, dnd-kit Kanban, Recharts dashboard).
- `api/` — Express + TypeScript REST API (`/api/v1`), Argon2id auth, in-memory JWT + rotating hashed `httpOnly; SameSite=Strict` refresh cookie + `X-CSRF-Refresh`, central deny-by-default `ROUTE_REGISTRY`, shared `visibleTo` RLS/row visibility, `field_policies`, `If-Match` `428`/`409` optimistic locking, transactional outbox worker, Prometheus `/metrics`.
- `py/` — Internal-only `intelligence` FastAPI service (`X-Service-Token`, Pydantic v2 strict, `Decimal`, RapidFuzz deduplication, `phonenumbers` E.164 normalization, deterministic `as_of` forecasting).
- `db/migrations/` — Forward-only SQL schema, RLS policies, append-only triggers, partial indexes, and `CHECKSUMS`.
- `infra/` — `postgres-init.sql` (`clientsphere_app` `NOBYPASSRLS`), `Caddyfile`, Prometheus alerts (`alerts.yml`), Grafana provisioning & dashboard.
- `docs/` — [ACCESS.md](docs/ACCESS.md), [A01-A15.md](docs/A01-A15.md), [INCIDENT-001.md](docs/INCIDENT-001.md), [TRADEOFFS.md](docs/TRADEOFFS.md), [RETENTION.md](docs/RETENTION.md), [HOTFIX.md](docs/HOTFIX.md), [DEPLOY.md](docs/DEPLOY.md), [LIMITATIONS.md](docs/LIMITATIONS.md), [MANUAL_STEPS.md](docs/MANUAL_STEPS.md), [openapi.yaml](docs/openapi.yaml), [postman_collection.json](docs/postman_collection.json).

## Windows Quick Start (Docker `.bat` Scripts)

All Windows helper batch scripts live at the repo root (`<= 10` lines each):
- `setup.bat` — Generates random local `secrets/` + `.env` if absent, builds & starts stack, runs migrations and seed.
- `run.bat` — Starts containers, opens `http://localhost:3000`, prints all URLs and sandbox logins.
- `test.bat` — Runs API, Python, Web unit, and E2E checks inside containers with logs in `evidence/`.
- `demo.bat` — Executes the 12-check Domain-Specific Capstone (`PASS`/`FAIL` table).
- `incident.bat` — Executes the 5-scenario Incident Simulation + `50k` row `EXPLAIN ANALYZE` (`docs/INCIDENT-001.md`).
- `backup.bat` / `restore.bat` — Encrypted backup (7d/4w retention + SHA-256 sidecar) and verified restore drill.
- `check.bat` / `check.bat full` — Preflight verification table (`full` includes fresh-clone compose check).
- `stop.bat` — Stops running containers.

## Sandbox Personas (Password: `ClientSphere!2026`)
- `emea.rep1@clientsphere.local` (`sales_rep`, EMEA)
- `emea.rep2@clientsphere.local` (`sales_rep`, EMEA)
- `emea.mgr@clientsphere.local` (`sales_manager`, EMEA)
- `na.rep1@clientsphere.local` (`sales_rep`, NA)
- `marketing@clientsphere.local` (`marketing_user` — no opportunities/amounts, masked PII)
- `support@clientsphere.local` (`support_user` — contacts/companies/activities, masked PII)
- `admin@clientsphere.local` (`crm_admin` — users, teams, automation, integrations, audit logs; no hidden CRM data)
