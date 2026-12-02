# ClientSphere Emergency Hotfix & Incident Runbook

## 1. Alert Response Triage
1. Check `/ready` (Postgres & Redis connectivity) and `/metrics` (`clientsphere_outbox_lag_seconds`, `clientsphere_dead_letters_total`, `clientsphere_http_requests_total`).
2. Correlate failing requests via structured `pino` JSON logs using the `requestId` displayed in UI error toasts.

## 2. Database Migration Safety
- Migrations under `db/migrations/` are **forward-only** (`NEVER` mutate an applied file).
- Every migration file must match `db/migrations/CHECKSUMS`; verify before deploy with `node scripts/migration-lint.mjs`.
- To revert an application regression cleanly, roll back the container tag (`docker compose up -d --no-deps api web`) against backward-compatible Additive Schema columns.

## 3. Automation Dead-Letter Replay & Loop Mitigation
- If a downstream webhook or Mailpit outage trips `dead_letters`, inspect `/api/v1/automations/dead-letters` (or Settings/Automation UI).
- Once downstream health recovers, invoke `POST /api/v1/automations/steps/:stepId/replay` to execute safely (`dead_letters.replayed_at` marked).
- Runaway rules trigger the per-rule hourly rate fuse (`disabled_reason = 'RATE_FUSE_TRIPPED'`); audit via `audit_log` before re-enabling.

## 4. Break-Glass User Disable & Session Revocation
- Disable a compromised account immediately via `PATCH /api/v1/users/:id` (`{ "status": "disabled" }`). This atomically sets `status = 'disabled'` and revokes all active refresh token families.
