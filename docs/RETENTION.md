# ClientSphere Data Retention & Backup Policy

| Store / Table | Policy | Mechanism |
| :--- | :--- | :--- |
| `leads`, `contacts`, `companies`, `opportunities`, `activities` | Soft-delete (`archived_at`) | `ON DELETE RESTRICT` across all CRM foreign keys; archived rows excluded from active views and forecasts. |
| `audit_log`, `audit_access_log`, `stage_history`, `consents` | Append-only immutable | Database `REVOKE UPDATE, DELETE` from `clientsphere_app` + append-only triggers (`002_rls_and_triggers.sql`). |
| `idempotency_keys` | 24-hour TTL | Unique per `(org_id, idempotency_key, method, path)` with `expires_at = now() + interval '24 hours'`; expired keys pruned periodically. |
| `refresh_tokens` | 7-day rolling expiry | Hashed tokens expire in 7 days or immediately upon reuse detection / user disable (`status = 'disabled'`). |
| `import_files` | Stored in Postgres (`<= 5 MB`) | SHA-256 `file_hash` deduplicated per org (`UNIQUE(org_id, file_hash)`). |
| Encrypted Backups (`scripts/backup.ps1`) | 7 daily + 4 weekly | AES-256 encrypted archives stored with `.sha256` verification sidecars; older snapshots automatically pruned. |
