# Manual Steps & Live Review Checklist

1. **Install / Run Docker Desktop for Full Stack & Fresh-Clone Check**:
   - On a host with Docker Desktop running, run `setup.bat`, `check.bat full`, and `test.bat` to verify real Postgres 16 (`clientsphere_app` `NOBYPASSRLS` + `FORCE ROW LEVEL SECURITY`), Redis 7 + BullMQ, Mailpit, internal-only `intelligence` container, and Playwright + axe E2E in containers.
2. **GitHub Branch Protection (A10)**:
   - Enable branch protection on `main` requiring PR approvals (`CODEOWNERS` owns `/db/migrations/`), required status checks (`lint-and-test`, `security-scan`), and `reviewed-migration` label before merging destructive SQL.
3. **GitHub Environments & Secret Manager (A11 / A14)**:
   - Configure `staging` and `production` environments in GitHub Settings with manual approval on `production`.
   - Provision secrets via Docker/secret manager (`jwt_secret`, `credentials_encryption_key`, `service_token`, `postgres_password`, `telephony_webhook_secret`, `webhook_outbound_secret`, `backup_passphrase`, `grafana_password`) rather than committing `secrets/`.
4. **Domain, DNS & Caddy HTTPS (A14)**:
   - Point DNS A/CNAME records to the host running `docker compose -f docker-compose.prod.yml up -d` with `infra/Caddyfile`.
   - Capture live UI screenshots & demo walkthrough video against `http://localhost:3000`.
