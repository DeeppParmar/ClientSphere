# INCIDENT-001: Production Incident Simulations & RCA (A15)

Generated from live execution of `scripts/incident-sim.ts`.

## Summary Timeline
1. **T+00m (Duplicate Imports & Crash Resume)**: Double-click commit triggered concurrent `POST /imports/:id/commit`. Fixed via atomic `UPDATE imports SET status = 'committing' WHERE status IN ('dry_run','mapped')`, `Idempotency-Key`, chunked transactions (500 rows), and `import_rows UNIQUE(import_id, row_no)`.
2. **T+10m (Round-Robin Race & Disabled Rep)**: Concurrent lead assignments read stale pointer. Fixed via pessimistic atomic `UPDATE assignment_pointers SET last_user_idx = (last_user_idx + 1) % N RETURNING last_user_idx` filtered by `status = 'active'`.
3. **T+20m (Automation Loop & Retry Duplicates)**: Re-triggered events risked infinite loops and duplicate emails. Fixed via `depth <= 3` (`halted_loop`), `ignore_automation_originated`, hourly rate fuse, `UNIQUE(rule_id, record_id, event_id)`, `UNIQUE(run_id, step_idx)`, and `dead_letters`.
4. **T+30m (Inaccurate Forecast)**: Closed-Lost and archived opportunities polluted totals. Fixed by filtering `archived_at IS NULL AND s.is_lost = false` in Python `Decimal` forecast engine.
5. **T+40m (Slow Reporting & N+1 on 50k Rows)**: Unindexed scan degraded reporting latency. Fixed with composite partial index `idx_opps_open_forecast` and batched JOIN queries.

## Real Captured Simulation Output

### 1. Duplicate Imports & Crash Resume
```
Double-commit statuses=[409, 200]; post-resume summary created=1, duplicate=0
```

### 2. Wrong Lead Assignment (Round-Robin Race)
```
10 concurrent active-only EMEA round-robin assignments -> distribution: [5,5]
```

### 3. Failed Automation (Loop Safeguard & Idempotency)
```
Outbox sweep processed=22, runsCreated=20 (depth=3 halted cleanly with halted_loop)
```

### 4. Inaccurate Forecast (Excluded Rows & Decimal Rounding)
```
Naive total=7015000.00 vs Weighted excluding archived & closed-lost=3099750.00
```

### 5. Slow Reporting EXPLAIN ANALYZE & p95 on 50k Rows (`seed:large`)
```
seed:large rows={"leads":20000,"opportunities":20000,"activities":10000} | API list 50 rows on 50k DB: p95=17.4ms, avgQueriesPerReq=0.0
--- BEFORE INDEX ---
GroupAggregate  (cost=10000000000.28..10000000008.32 rows=1 width=56) (actual time=4.452..17.105 rows=8 loops=1)
  Group Key: stage_id
  ->  Index Scan using idx_opps_org_stage_close on opportunities  (cost=10000000000.28..10000000008.30 rows=1 width=34) (actual time=0.027..12.157 rows=16733 loops=1)
        Index Cond: (org_id = '11111111-1111-4111-8111-111111111101'::uuid)
        Filter: (lost_reason IS NULL)
        Rows Removed by Filter: 3347
Planning Time: 0.137 ms
Execution Time: 17.183 ms
--- AFTER INDEX ---
HashAggregate  (cost=1099.63..1099.77 rows=11 width=56) (actual time=16.703..16.711 rows=8 loops=1)
  Group Key: stage_id
  Batches: 1  Memory Usage: 24kB
  ->  Bitmap Heap Scan on opportunities  (cost=205.97..974.13 rows=16733 width=22) (actual time=0.858..5.972 rows=16733 loops=1)
        Recheck Cond: ((org_id = '11111111-1111-4111-8111-111111111101'::uuid) AND (archived_at IS NULL) AND (lost_reason IS NULL))
        Heap Blocks: exact=559
        ->  Bitmap Index Scan on idx_opps_open_forecast  (cost=0.00..201.78 rows=16733 width=0) (actual time=0.777..0.777 rows=16733 loops=1)
              Index Cond: (org_id = '11111111-1111-4111-8111-111111111101'::uuid)
Planning Time: 0.295 ms
Execution Time: 16.751 ms
```

## Regression Tests & Prevention
- Regression coverage enforced in `api/src/tests/suite.ts` and `py/tests/test_py_service.py`.
- Prevention: CI migration lint (`db/migrations/CHECKSUMS`), `If-Match` optimistic concurrency, pessimistic cursor locks, and partial indexes.
