import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express, { Router } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { config, REPO_ROOT } from './config.js';
import { getPool } from './db/pool.js';
import { errorHandler } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { httpRequestDuration, httpRequestsTotal, registry } from './lib/metrics.js';
import { enforceRouteRegistry } from './lib/routeRegistry.js';
import { extractAuthIfPresent } from './middleware/auth.js';
import { isRedisReady } from './services/queue.js';
import { authRouter } from './routes/auth.js';
import { leadsRouter } from './routes/leads.js';
import { contactsRouter } from './routes/contacts.js';
import { companiesRouter } from './routes/companies.js';
import { opportunitiesRouter } from './routes/opportunities.js';
import { activitiesRouter } from './routes/activities.js';
import { searchRouter } from './routes/search.js';
import { adminRouter } from './routes/admin.js';
import { importsRouter } from './routes/imports.js';
import { automationsRouter } from './routes/automations.js';
import { integrationsRouter } from './routes/integrations.js';

export function createApp() {
  const app = express();

  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cors({ origin: true, credentials: true }));
  app.use(
    express.json({
      limit: '2mb',
      verify: (req: any, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    })
  );

  // Request ID & Prometheus instrumentation
  app.use((req: any, res, next) => {
    const rid = (req.headers['x-request-id'] as string) || crypto.randomUUID();
    req.requestId = rid;
    res.setHeader('X-Request-Id', rid);
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const sec = Number(process.hrtime.bigint() - start) / 1e9;
      const routeLabel = req.route?.path || req.path || 'unknown';
      httpRequestsTotal.inc({ method: req.method, route: routeLabel, status: String(res.statusCode) });
      httpRequestDuration.observe({ method: req.method, route: routeLabel, status: String(res.statusCode) }, sec);
    });
    next();
  });

  if (config.nodeEnv !== 'test') {
    app.use(
      pinoHttp({
        logger,
        genReqId: (req: any) => req.requestId,
      })
    );
  }

  // Health, readiness, and Prometheus metrics
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'clientsphere-api' });
  });

  app.get('/ready', async (_req, res) => {
    try {
      await getPool().query('SELECT 1');
      const redisStatus = await isRedisReady();
      if (redisStatus === 'error') {
        res.status(503).json({ status: 'not_ready', db: 'ok', redis: 'error' });
        return;
      }
      res.json({ status: 'ready', db: 'ok', redis: redisStatus });
    } catch {
      res.status(503).json({ status: 'not_ready', db: 'error' });
    }
  });

  app.get('/metrics', async (_req, res) => {
    res.setHeader('Content-Type', registry.contentType);
    res.send(await registry.metrics());
  });

  // OpenAPI & Swagger documentation at /docs
  app.get('/docs/openapi.yaml', async (_req, res, next) => {
    try {
      const yaml = await fs.readFile(path.join(REPO_ROOT, 'docs', 'openapi.yaml'), 'utf8');
      res.setHeader('Content-Type', 'application/yaml; charset=utf-8');
      res.send(yaml);
    } catch (err) {
      next(err);
    }
  });

  app.get('/docs', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>ClientSphere API Docs</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>SwaggerUIBundle({ url: '/docs/openapi.yaml', dom_id: '#swagger-ui' });</script>
</body>
</html>`);
  });

  // Versioned /api/v1 routes protected by central deny-by-default ROUTE_REGISTRY
  const apiV1 = Router();
  apiV1.use(extractAuthIfPresent);
  apiV1.use(enforceRouteRegistry);
  apiV1.use('/auth', authRouter);
  apiV1.use('/leads', leadsRouter);
  apiV1.use('/contacts', contactsRouter);
  apiV1.use('/companies', companiesRouter);
  apiV1.use('/opportunities', opportunitiesRouter);
  apiV1.use('/activities', activitiesRouter);
  apiV1.use('/imports', importsRouter);
  apiV1.use('/automations', automationsRouter);
  apiV1.use('/', searchRouter);
  apiV1.use('/', adminRouter);
  apiV1.use('/', integrationsRouter);
  app.use('/api/v1', apiV1);

  app.use((req: any, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: `Route ${req.method} ${req.path} not found`,
        requestId: req.requestId || 'unknown',
      },
    });
  });

  app.use(errorHandler);
  return app;
}
