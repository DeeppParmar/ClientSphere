# ClientSphere Deployment Guide (A14)

## Environments
- **Local Windows (no Docker)**: `.env` with `DATABASE_URL=pglite://./.local-pglite` (created by `setup.bat`).
- **Docker Compose Dev**: `docker compose up -d --build` (Postgres 16, Redis 7, Mailpit, py, api, worker, web).
- **Staging / Production-Like**: `.env.staging.example` and `.env.prod.example` with `docker-compose.prod.yml`.

## Production Topology & Hardening
1. **TLS / Reverse Proxy**: `Caddyfile` terminates HTTPS for `app.${DOMAIN}` -> `web:3000` and `api.${DOMAIN}` -> `api:4000`.
2. **Private Database**: `postgres` and `redis` attach only to the `internal: true` Docker network and publish **zero host ports** in `docker-compose.prod.yml`.
3. **Non-Root Multi-Stage Containers**: `api`, `py`, and `web` Dockerfiles build artifacts in builder stages and run as non-root `appuser`.
4. **Log Rotation**: All services use `json-file` logging (`max-size: 10m`, `max-file: 5`).
5. **Observability**: Prometheus scrapes `api:4000/metrics` (`docs/prometheus.yml`); Grafana auto-provisions `docs/grafana/dashboards/clientsphere.json` (request rate, p95 latency, 5xx errors, outbox depth).
6. **Encrypted Backups**: Run `backup.bat` (`scripts/backup.ps1`) for AES-256 encrypted snapshots and `restore.bat` (`scripts/restore.ps1`) to decrypt and run the verification query.
7. **Deployment & Rollback**: `.github/workflows/deploy.yml` gates production behind `staging` health verification and manual `production` environment approval, rolling back on `/ready` failure.
