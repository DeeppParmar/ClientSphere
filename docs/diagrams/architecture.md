# ClientSphere Architecture Diagram

```mermaid
flowchart LR
  User["Browser (Next.js App Router :3000)"] -->|HTTPS / REST JSON| Caddy["Caddy TLS Proxy (Prod)"]
  Caddy --> Web["web (Next.js 15)"]
  Caddy --> Api["api (Node 22 Express :4000)"]
  User -->|Local REST| Api
  Api -->|X-Service-Token JSON| Py["intelligence (FastAPI :8000, Internal Only)"]
  Api -->|pg + SET LOCAL RLS| PG["PostgreSQL 16 (pg_trgm)"]
  Api -->|BullMQ Jobs| Redis["Redis 7"]
  Worker["worker (BullMQ + Outbox)"] --> PG
  Worker --> Redis
  Worker -->|SMTP + .ics| Mailpit["Mailpit Sandbox (:1025)"]
  ExtForm["External Lead Form"] -->|X-API-Key| Api
  TelMock["Telephony Mock"] -->|HMAC + Timestamp| Api
  Prom["Prometheus"] -->|/metrics| Api
  Graf["Grafana"] --> Prom
```
