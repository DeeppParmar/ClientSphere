import pino from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers["x-api-key"]',
      'req.body.password',
      'req.body.refreshToken',
      '*.password_hash',
      '*.encrypted_config',
    ],
    censor: '[REDACTED]',
  },
});
