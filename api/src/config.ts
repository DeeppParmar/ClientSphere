import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

function readSecret(envKey: string, fallback: string): string {
  const filePath = process.env[`${envKey}_FILE`];
  if (filePath && fs.existsSync(filePath)) {
    return fs.readFileSync(filePath, 'utf8').trim();
  }
  const localSecret = path.join(REPO_ROOT, 'secrets', envKey.toLowerCase());
  if (fs.existsSync(localSecret)) {
    return fs.readFileSync(localSecret, 'utf8').trim();
  }
  return process.env[envKey] || fallback;
}

const dbHost = process.env.DATABASE_HOST;
const dbName = process.env.DATABASE_NAME || 'clientsphere';
const dbAppPass = readSecret('DB_APP_PASSWORD', 'change_me_app');
const dbAdminPass = readSecret('DB_ADMIN_PASSWORD', 'change_me_admin');

export const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 4000),
  databaseUrl:
    process.env.DATABASE_URL ||
    (dbHost
      ? `postgres://clientsphere_app:${encodeURIComponent(dbAppPass)}@${dbHost}:5432/${dbName}`
      : 'pglite://./.local-pglite'),
  databaseAdminUrl:
    process.env.DATABASE_ADMIN_URL ||
    (dbHost
      ? `postgres://postgres:${encodeURIComponent(dbAdminPass)}@${dbHost}:5432/${dbName}`
      : process.env.DATABASE_URL || 'pglite://./.local-pglite'),
  redisUrl: process.env.REDIS_URL || '',
  pyServiceUrl: process.env.PY_SERVICE_URL || 'http://127.0.0.1:8000',
  serviceToken: readSecret('SERVICE_TOKEN', 'dev_internal_service_token_change_me'),
  jwtSecret: readSecret('JWT_SECRET', 'dev_only_jwt_secret_change_in_production_32chars'),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '15m',
  refreshTtlDays: Number(process.env.REFRESH_TOKEN_TTL_DAYS || 7),
  credentialsEncryptionKey: readSecret(
    'CREDENTIALS_ENCRYPTION_KEY',
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
  ),
  smtpHost: process.env.SMTP_HOST || '127.0.0.1',
  smtpPort: Number(process.env.SMTP_PORT || 1025),
  smtpFrom: process.env.SMTP_FROM || 'noreply@clientsphere.local',
  telephonyWebhookSecret: readSecret('TELEPHONY_WEBHOOK_SECRET', 'local_mock_telephony_secret'),
  outboundWebhookSecret: readSecret('WEBHOOK_OUTBOUND_SECRET', 'local_outbound_webhook_secret'),
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000',
};
