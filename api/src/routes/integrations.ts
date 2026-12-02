import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { withOrgTransaction, withTransaction } from '../db/pool.js';
import { encryptSecret, sha256Hex, verifyHmac } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';
import { enqueueOutbox, writeAuditLog } from '../lib/audit.js';
import { normalizeEmail, normalizePhone } from '../lib/normalize.js';
import { visibleTo } from '../lib/visibility.js';
import { updateConnectionStatus } from '../services/integrations.js';
import { captureLimiter, type AuthedRequest } from '../middleware/auth.js';

export const integrationsRouter = Router();

const CALL_STATE_RANK: Record<string, number> = {
  initiated: 1,
  ringing: 2,
  answered: 3,
  completed: 4,
  missed: 4,
};

// Admin / Manager view of integration health (never returns decrypted secrets!)
integrationsRouter.get('/integrations', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const rows = await withOrgTransaction(user.orgId, async (c) => {
      const conns = await c.query(
        `SELECT id, type, type AS provider, status, (encrypted_config IS NOT NULL) AS has_credentials,
                last_success_at, last_error, updated_at
         FROM integration_connections WHERE org_id = $1 ORDER BY type ASC`,
        [user.orgId]
      );
      const keys = user.role === 'crm_admin'
        ? (await c.query(
            `SELECT id, name, key_prefix, source, scopes, is_active, last_used_at, created_at
             FROM lead_capture_keys WHERE org_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC`,
            [user.orgId]
          )).rows
        : [];
      return { connections: conns.rows, captureKeys: keys };
    });
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// Store encrypted per-org integration credentials (AES-256-GCM)
integrationsRouter.put('/integrations/:provider', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const type = z.enum(['email_mailpit', 'calendar_ics', 'telephony_mock', 'lead_capture', 'webhook_outbound']).parse(String(req.params.provider));
    const body = z.object({
      status: z.enum(['ACTIVE', 'DISABLED']).default('ACTIVE'),
      config: z.record(z.unknown()),
    }).parse(req.body);

    const enc = encryptSecret(JSON.stringify(body.config));
    const saved = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `INSERT INTO integration_connections (org_id, type, status, encrypted_config, config_iv, config_tag, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (org_id, type)
         DO UPDATE SET status = EXCLUDED.status, encrypted_config = EXCLUDED.encrypted_config,
                       config_iv = EXCLUDED.config_iv, config_tag = EXCLUDED.config_tag, updated_at = now()
         RETURNING id, type, type AS provider, status, updated_at`,
        [user.orgId, type, body.status, enc.ciphertext, enc.iv, enc.tag]
      );
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'integration_connection',
        entityId: r.rows[0].id,
        action: 'configure',
        afterData: { type, status: body.status, hasCredentials: true },
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    res.json({ connection: saved });
  } catch (err) {
    next(err);
  }
});

integrationsRouter.post('/integrations/lead-capture-keys', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = z.object({ name: z.string().min(1).max(100), source: z.string().min(1).max(60).default('web_form') }).parse(req.body);
    const rawKey = `cs_live_${crypto.randomBytes(20).toString('hex')}`;
    const prefix = rawKey.slice(0, 12);
    const hash = sha256Hex(rawKey);

    const created = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `INSERT INTO lead_capture_keys (org_id, name, key_prefix, key_hash, source)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, name, key_prefix, source, scopes, created_at`,
        [user.orgId, body.name, prefix, hash, body.source]
      );
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'lead_capture_key',
        entityId: r.rows[0].id,
        action: 'create',
        afterData: { name: body.name, prefix, source: body.source },
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    res.status(201).json({ key: created, apiKey: rawKey });
  } catch (err) {
    next(err);
  }
});

integrationsRouter.delete('/integrations/lead-capture-keys/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const keyId = String(req.params.id);
    await withOrgTransaction(user.orgId, async (c) => {
      const upd = await c.query(
        `UPDATE lead_capture_keys SET is_active = false, revoked_at = now()
         WHERE id = $1 AND org_id = $2 AND revoked_at IS NULL RETURNING id`,
        [keyId, user.orgId]
      );
      if (upd.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Capture key not found');
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'lead_capture_key',
        entityId: keyId,
        action: 'revoke',
        requestId: req.requestId,
      });
    });
    res.json({ revoked: true, id: keyId });
  } catch (err) {
    next(err);
  }
});

// MOCK Click-to-Call initiation from contact/lead detail -> creates initiated call activity
integrationsRouter.post('/integrations/telephony/call', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = z.object({
      subjectType: z.enum(['contact', 'lead']),
      subjectId: z.string().uuid(),
      toPhone: z.string().min(5).max(40),
      subject: z.string().min(1).max(200).optional(),
    }).parse(req.body);

    const callId = `mock_call_${crypto.randomUUID()}`;
    const activity = await withOrgTransaction(user.orgId, async (c) => {
      const tbl = body.subjectType === 'contact' ? 'contacts' : 'leads';
      const params: unknown[] = [];
      const addP = (v: unknown) => { params.push(v); return `$${params.length}`; };
      const vis = visibleTo(user, body.subjectType, 't', addP);
      const idP = addP(body.subjectId);
      const subj = await c.query<{ id: string; team_id: string | null }>(
        `SELECT t.id, t.team_id FROM ${tbl} t WHERE t.id = ${idP} AND t.archived_at IS NULL AND ${vis}`,
        params
      );
      if (subj.rows.length === 0) throw new AppError(404, 'NOT_FOUND', `${body.subjectType} not found`);

      const ins = await c.query(
        `INSERT INTO activities (
           org_id, type, subject, body, status, owner_id, team_id,
           contact_id, lead_id, provider_call_id, call_direction, call_outcome, metadata
         ) VALUES ($1,'call',$2,$3,'open',$4,$5,$6,$7,$8,'outbound','initiated',$9::jsonb)
         RETURNING id, provider_call_id, call_direction, call_outcome`,
        [
          user.orgId,
          body.subject || `[MOCK] Outbound call to ${body.toPhone}`,
          `MOCK click-to-call initiated by ${user.email}`,
          user.id,
          subj.rows[0].team_id,
          body.subjectType === 'contact' ? body.subjectId : null,
          body.subjectType === 'lead' ? body.subjectId : null,
          callId,
          JSON.stringify({ mock: true, callStatus: 'initiated', phone: normalizePhone(body.toPhone) }),
        ]
      );
      await updateConnectionStatus(c, user.orgId, 'telephony_mock', true);
      return ins.rows[0];
    });
    res.status(201).json({ activity, mock: true });
  } catch (err) {
    next(err);
  }
});

// Public External Lead Capture Endpoint (per-org hashed API key, rate limit, required consent, external_id idempotency)
const captureLeadSchema = z.object({
  externalId: z.string().min(1).max(120),
  firstName: z.string().min(1).max(120),
  lastName: z.string().min(1).max(120),
  email: z.string().trim().email().optional().nullable(),
  phone: z.string().max(40).optional().nullable(),
  companyName: z.string().max(200).optional().nullable(),
  jobTitle: z.string().max(160).optional().nullable(),
  consent: z.object({
    granted: z.boolean(),
    policyVersion: z.string().min(1).max(40),
    capturedAt: z.string().min(10).optional(),
    consentedAt: z.string().min(10).optional(),
    channel: z.enum(['email', 'phone', 'marketing']).default('email'),
  }),
});

integrationsRouter.post('/capture/leads', captureLimiter, async (req, res, next) => {
  try {
    const apiKey = req.header('X-API-Key');
    if (!apiKey) throw new AppError(401, 'MISSING_API_KEY', 'X-API-Key header required');
    const keyHash = sha256Hex(apiKey.trim());
    const body = captureLeadSchema.parse(req.body);
    const capturedAt = body.consent.capturedAt || body.consent.consentedAt || new Date().toISOString();

    const keyRow = await withTransaction(async (c) => {
      await c.query("SELECT set_config('app.bypass_rls', 'on', true)");
      const r = await c.query<{ id: string; org_id: string; source: string; is_active: boolean }>(
        `SELECT id, org_id, source, is_active FROM lead_capture_keys WHERE key_hash = $1 AND revoked_at IS NULL`,
        [keyHash]
      );
      if (r.rows.length === 0 || !r.rows[0].is_active) {
        throw new AppError(401, 'INVALID_API_KEY', 'API key invalid or revoked');
      }
      return r.rows[0];
    });

    const result = await withOrgTransaction(keyRow.org_id, async (c) => {
      await c.query(`UPDATE lead_capture_keys SET last_used_at = now() WHERE id = $1`, [keyRow.id]);

      const dupExt = await c.query<{ id: string }>(
        `SELECT id FROM leads WHERE org_id = $1 AND source = $2 AND external_id = $3 AND archived_at IS NULL`,
        [keyRow.org_id, keyRow.source, body.externalId]
      );
      if (dupExt.rows.length > 0) {
        return { leadId: dupExt.rows[0].id, deduplicated: true };
      }

      const defaultOwner = await c.query<{ id: string; team_id: string | null }>(
        `SELECT u.id, tm.team_id
         FROM users u
         LEFT JOIN team_members tm ON tm.user_id = u.id AND tm.org_id = u.org_id
         WHERE u.org_id = $1 AND u.role = 'sales_rep' AND u.status = 'active' AND u.archived_at IS NULL
         ORDER BY u.id ASC LIMIT 1`,
        [keyRow.org_id]
      );
      if (defaultOwner.rows.length === 0) throw new AppError(500, 'NO_ASSIGNEE', 'No active sales rep in org');

      const normEmail = normalizeEmail(body.email);
      const normPhone = normalizePhone(body.phone);
      const ins = await c.query<{ id: string }>(
        `INSERT INTO leads (org_id, first_name, last_name, email, normalized_email, phone, normalized_phone,
                            company_name, job_title, source, external_id, status, score, owner_id, team_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'new',55,$12,$13) RETURNING id`,
        [
          keyRow.org_id,
          body.firstName,
          body.lastName,
          body.email || null,
          normEmail,
          body.phone || null,
          normPhone,
          body.companyName || null,
          body.jobTitle || null,
          keyRow.source,
          body.externalId,
          defaultOwner.rows[0].id,
          defaultOwner.rows[0].team_id,
        ]
      );
      const leadId = ins.rows[0].id;

      await c.query(
        `INSERT INTO consents (org_id, subject_type, subject_id, channel, status, policy_version, captured_at, source)
         VALUES ($1, 'lead', $2, $3, $4, $5, $6, $7)`,
        [
          keyRow.org_id,
          leadId,
          body.consent.channel,
          body.consent.granted ? 'granted' : 'revoked',
          body.consent.policyVersion,
          capturedAt,
          keyRow.source,
        ]
      );

      await enqueueOutbox(c, {
        orgId: keyRow.org_id,
        eventType: 'record_created',
        aggregateType: 'lead',
        aggregateId: leadId,
        payload: {
          record: {
            id: leadId,
            owner_id: defaultOwner.rows[0].id,
            team_id: defaultOwner.rows[0].team_id,
            score: 55,
            email: body.email,
          },
        },
        origin: 'integration',
      });

      await updateConnectionStatus(c, keyRow.org_id, 'lead_capture', true);
      return { leadId, deduplicated: false };
    });

    res.status(result.deduplicated ? 200 : 201).json(result);
  } catch (err) {
    next(err);
  }
});

// MOCK Telephony Webhook (HMAC + <=300s replay tolerance + webhook_events deduplication + call state machine)
const telephonyWebhookSchema = z.object({
  orgId: z.string().uuid(),
  providerEventId: z.string().min(1).max(160),
  providerCallId: z.string().min(1).max(160).optional(),
  callStatus: z.enum(['initiated', 'ringing', 'answered', 'completed', 'missed']),
  callDirection: z.enum(['inbound', 'outbound']).default('inbound'),
  durationSeconds: z.number().int().nonnegative().default(0),
  contactPhone: z.string().min(5),
  subject: z.string().min(1).max(200).default('[MOCK] Telephony Call'),
  notes: z.string().max(2000).default(''),
});

integrationsRouter.post('/webhooks/telephony', async (req, res, next) => {
  try {
    const tsHeader = req.header('X-Telephony-Timestamp');
    const sigHeader = req.header('X-Telephony-Signature');
    if (!tsHeader || !sigHeader) {
      throw new AppError(401, 'MISSING_SIGNATURE', 'Telephony signature and timestamp headers required');
    }

    const ts = Number(tsHeader);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > 300) {
      throw new AppError(401, 'TIMESTAMP_EXPIRED', 'Webhook timestamp outside 300s tolerance window');
    }

    const rawBody = (req as any).rawBody || JSON.stringify(req.body);
    if (!verifyHmac(config.telephonyWebhookSecret, `${tsHeader}.${rawBody}`, sigHeader)) {
      throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid telephony HMAC signature');
    }

    const body = telephonyWebhookSchema.parse(req.body);
    const providerCallId = body.providerCallId || body.providerEventId;
    const normPhone = normalizePhone(body.contactPhone);

    const result = await withOrgTransaction(body.orgId, async (c) => {
      // Idempotency via webhook_events UNIQUE(provider, provider_event_id)
      const insEv = await c.query<{ id: string }>(
        `INSERT INTO webhook_events (org_id, provider, provider_event_id, event_type, payload)
         VALUES ($1, 'telephony_mock', $2, $3, $4::jsonb)
         ON CONFLICT (provider, provider_event_id) DO NOTHING
         RETURNING id`,
        [body.orgId, body.providerEventId, `call.${body.callStatus}`, JSON.stringify(body)]
      );
      if (insEv.rows.length === 0) {
        const existingAct = await c.query<{ id: string }>(
          `SELECT id FROM activities WHERE org_id = $1 AND provider_call_id = $2 LIMIT 1`,
          [body.orgId, providerCallId]
        );
        return { activityId: existingAct.rows[0]?.id || null, idempotent: true, regressionIgnored: false };
      }

      const existingCall = await c.query<{ id: string; call_outcome: string | null }>(
        `SELECT id, call_outcome FROM activities WHERE org_id = $1 AND provider_call_id = $2 LIMIT 1`,
        [body.orgId, providerCallId]
      );

      if (existingCall.rows.length > 0) {
        const curOutcome = existingCall.rows[0].call_outcome || 'initiated';
        const curRank = CALL_STATE_RANK[curOutcome] ?? 0;
        const nextRank = CALL_STATE_RANK[body.callStatus] ?? 0;
        // Out-of-order regression protection: record webhook_events row above, ignore regression on activity
        if (nextRank <= curRank) {
          return { activityId: existingCall.rows[0].id, idempotent: false, regressionIgnored: true };
        }

        const isTerminal = body.callStatus === 'completed' || body.callStatus === 'missed';
        await c.query(
          `UPDATE activities
           SET status = $1,
               call_outcome = $2,
               duration_seconds = GREATEST(COALESCE(duration_seconds, 0), $3),
               completed_at = CASE WHEN $1 = 'completed' THEN COALESCE(completed_at, now()) ELSE completed_at END,
               metadata = metadata || $4::jsonb,
               version = version + 1,
               updated_at = now()
           WHERE id = $5 AND org_id = $6`,
          [
            isTerminal ? 'completed' : 'open',
            body.callStatus,
            body.durationSeconds,
            JSON.stringify({ callStatus: body.callStatus, durationSeconds: body.durationSeconds, mock: true }),
            existingCall.rows[0].id,
            body.orgId,
          ]
        );
        await updateConnectionStatus(c, body.orgId, 'telephony_mock', true);
        return { activityId: existingCall.rows[0].id, idempotent: false, regressionIgnored: false };
      }

      const contact = normPhone
        ? await c.query<{ id: string; owner_id: string; team_id: string | null }>(
            `SELECT id, owner_id, team_id FROM contacts WHERE org_id = $1 AND normalized_phone = $2 AND archived_at IS NULL LIMIT 1`,
            [body.orgId, normPhone]
          )
        : { rows: [] };

      let contactId = contact.rows[0]?.id || null;
      let ownerId = contact.rows[0]?.owner_id || null;
      let teamId = contact.rows[0]?.team_id || null;

      if (!ownerId) {
        const rep = await c.query<{ id: string; team_id: string | null }>(
          `SELECT u.id, tm.team_id
           FROM users u
           LEFT JOIN team_members tm ON tm.user_id = u.id AND tm.org_id = u.org_id
           WHERE u.org_id = $1 AND u.role = 'sales_rep' AND u.status = 'active' LIMIT 1`,
          [body.orgId]
        );
        if (rep.rows.length === 0) throw new AppError(400, 'NO_USER', 'No active sales rep found in org');
        ownerId = rep.rows[0].id;
        teamId = rep.rows[0].team_id;
      }

      let leadId: string | null = null;
      if (!contactId && normPhone) {
        const ld = await c.query<{ id: string }>(
          `SELECT id FROM leads WHERE org_id = $1 AND normalized_phone = $2 AND archived_at IS NULL LIMIT 1`,
          [body.orgId, normPhone]
        );
        leadId = ld.rows[0]?.id || null;
      }
      if (!contactId && !leadId) {
        const fallbackCont = await c.query<{ id: string }>(
          `SELECT id FROM contacts WHERE org_id = $1 AND archived_at IS NULL LIMIT 1`,
          [body.orgId]
        );
        contactId = fallbackCont.rows[0]?.id || null;
      }
      if (!contactId && !leadId) {
        throw new AppError(404, 'SUBJECT_NOT_FOUND', 'No contact or lead matched phone number');
      }

      const isTerminal = body.callStatus === 'completed' || body.callStatus === 'missed';
      const ins = await c.query<{ id: string }>(
        `INSERT INTO activities (
           org_id, type, subject, body, status, completed_at, owner_id, team_id,
           contact_id, lead_id, provider_call_id, call_direction, duration_seconds, call_outcome, metadata
         )
         VALUES ($1, 'call', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb) RETURNING id`,
        [
          body.orgId,
          body.subject,
          body.notes || `MOCK telephony event (${body.callStatus}, ${body.durationSeconds}s)`,
          isTerminal ? 'completed' : 'open',
          isTerminal ? new Date().toISOString() : null,
          ownerId,
          teamId,
          contactId,
          leadId,
          providerCallId,
          body.callDirection,
          body.durationSeconds,
          body.callStatus,
          JSON.stringify({ callStatus: body.callStatus, durationSeconds: body.durationSeconds, phone: normPhone, mock: true }),
        ]
      );

      await writeAuditLog(c, {
        orgId: body.orgId,
        actorId: null,
        entityType: 'activity',
        entityId: ins.rows[0].id,
        action: 'telephony_webhook',
        afterData: { providerEventId: body.providerEventId, providerCallId, callStatus: body.callStatus },
      });
      await updateConnectionStatus(c, body.orgId, 'telephony_mock', true);

      return { activityId: ins.rows[0].id, idempotent: false, regressionIgnored: false };
    });

    res.status(result.idempotent || result.regressionIgnored ? 200 : 201).json(result);
  } catch (err) {
    next(err);
  }
});
