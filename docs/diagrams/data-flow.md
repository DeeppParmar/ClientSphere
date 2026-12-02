# ClientSphere Data-Flow Diagram

```mermaid
sequenceDiagram
  participant Client as Web UI / API Client
  participant API as Express API (:4000)
  participant DB as PostgreSQL 16 (RLS)
  participant Py as FastAPI (:8000)
  participant Outbox as Outbox / Worker

  Client->>API: Request with Bearer JWT (orgId, role, teamId)
  API->>DB: BEGIN + SET LOCAL app.org_id + visibleTo(user)
  alt Lead Import Dry-Run
    API->>Py: POST /v1/leads/parse-csv (authz-blind)
    Py-->>API: Normalized E.164/email + row errors
  else Sales Dashboard Analytics
    DB-->>API: Filtered visible rows only
    API->>Py: POST /v1/analytics/forecast (as_of, Decimal)
    Py-->>API: Weighted forecast + bounds + assumptions
  end
  API->>DB: Write entity + audit_log + audit_access_log + outbox
  DB-->>API: COMMIT
  API-->>Client: Masked JSON response (or 404/409 with requestId)
  Outbox->>DB: Poll unprocessed outbox (depth <= 3, rate fuse)
  Outbox->>DB: Record automation_runs & automation_steps
```
