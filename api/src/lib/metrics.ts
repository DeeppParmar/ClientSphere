import client from 'prom-client';

export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });

export const httpRequestsTotal = new client.Counter({
  name: 'clientsphere_http_requests_total',
  help: 'Total HTTP requests',
  labelNames: ['method', 'route', 'status'],
  registers: [registry],
});

export const httpRequestDuration = new client.Histogram({
  name: 'clientsphere_http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [registry],
});

export const queueDepthGauge = new client.Gauge({
  name: 'clientsphere_outbox_pending',
  help: 'Number of unprocessed outbox events',
  registers: [registry],
});

export const outboxLagGauge = new client.Gauge({
  name: 'clientsphere_outbox_lag_seconds',
  help: 'Age in seconds of oldest unprocessed outbox event',
  registers: [registry],
});

export const deadLettersGauge = new client.Gauge({
  name: 'clientsphere_dead_letters_total',
  help: 'Number of unreplayed dead-letter items',
  registers: [registry],
});

export const lastJobRunGauge = new client.Gauge({
  name: 'clientsphere_last_job_run_timestamp_seconds',
  help: 'Epoch timestamp of most recent completed background job',
  labelNames: ['job_name'],
  registers: [registry],
});
