## Summary
<!-- Describe the change and link the assessment (A01-A15) or issue. -->

## Checklist
- [ ] All server-side validation, RBAC, and `visibleTo(user)` visibility checks enforced
- [ ] No secrets or `.env` files committed
- [ ] Automated tests added for success, invalid input, authz/boundary, and failure paths
- [ ] If modifying `db/migrations/`, new migration file added (never edit merged migrations) and `reviewed-migration` label applied if destructive
- [ ] `docs/openapi.yaml` and `PROGRESS.md` updated if endpoints/contracts changed
