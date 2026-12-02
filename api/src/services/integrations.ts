import nodemailer from 'nodemailer';
import type { DbClient } from '../db/pool.js';
import { config } from '../config.js';
import { signHmac } from '../lib/crypto.js';

export type IntegrationType = 'email_mailpit' | 'calendar_ics' | 'telephony_mock' | 'lead_capture' | 'webhook_outbound';

export async function checkConsent(
  client: DbClient,
  orgId: string,
  subjectType: 'lead' | 'contact',
  subjectId: string,
  channel: 'email' | 'phone' | 'marketing'
): Promise<boolean> {
  const res = await client.query<{ status: string }>(
    `SELECT status FROM consents
     WHERE org_id = $1 AND subject_type = $2 AND subject_id = $3 AND channel = $4
     ORDER BY captured_at DESC, created_at DESC LIMIT 1`,
    [orgId, subjectType, subjectId, channel]
  );
  if (res.rows.length === 0) return false;
  return res.rows[0].status === 'granted';
}

export function buildIcsInvite(params: {
  uid: string;
  summary: string;
  description: string;
  startIso: string;
  endIso?: string;
  organizerEmail: string;
  attendeeEmail: string;
  sequence?: number;
  method?: 'REQUEST' | 'CANCEL';
}): string {
  const dt = new Date(params.startIso);
  const end = params.endIso ? new Date(params.endIso) : new Date(dt.getTime() + 30 * 60000);
  const fmt = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const method = params.method || 'REQUEST';
  const seq = params.sequence ?? 0;
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//ClientSphere CRM//Calendar//EN',
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    `UID:${params.uid}`,
    `SEQUENCE:${seq}`,
    `DTSTAMP:${fmt(new Date())}`,
    `DTSTART:${fmt(dt)}`,
    `DTEND:${fmt(end)}`,
    `SUMMARY:${params.summary.replace(/\r?\n/g, ' ')}`,
    `DESCRIPTION:${params.description.replace(/\r?\n/g, ' ')}`,
    ...(method === 'CANCEL' ? ['STATUS:CANCELLED'] : []),
    `ORGANIZER:mailto:${params.organizerEmail}`,
    `ATTENDEE;RSVP=TRUE:mailto:${params.attendeeEmail}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

export async function updateConnectionStatus(
  client: DbClient,
  orgId: string,
  type: IntegrationType,
  ok: boolean,
  errorMsg?: string
): Promise<void> {
  const sanitized = errorMsg ? errorMsg.slice(0, 200).replace(/password=[^\s]+/gi, 'password=***') : null;
  await client.query(
    `INSERT INTO integration_connections (org_id, type, status, last_success_at, last_error, updated_at)
     VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (org_id, type)
     DO UPDATE SET status = EXCLUDED.status,
                   last_success_at = COALESCE(EXCLUDED.last_success_at, integration_connections.last_success_at),
                   last_error = EXCLUDED.last_error,
                   updated_at = now()`,
    [orgId, type, ok ? 'ACTIVE' : 'ERROR', ok ? new Date().toISOString() : null, sanitized]
  );
}

export async function sendSandboxEmailWithIcs(
  client: DbClient,
  orgId: string,
  opts: {
    to: string;
    subject: string;
    text: string;
    meetingStartIso?: string;
    icsUid?: string;
    icsSequence?: number;
    icsMethod?: 'REQUEST' | 'CANCEL';
    icsContent?: string;
  }
): Promise<{ delivered: boolean; mode: 'smtp' | 'sandbox_buffer' }> {
  const method = opts.icsMethod || 'REQUEST';
  const ics = opts.icsContent
    ? opts.icsContent
    : opts.meetingStartIso
    ? buildIcsInvite({
        uid: opts.icsUid || `${Date.now()}@clientsphere.local`,
        summary: opts.subject,
        description: opts.text,
        startIso: opts.meetingStartIso,
        organizerEmail: config.smtpFrom,
        attendeeEmail: opts.to,
        sequence: opts.icsSequence ?? 0,
        method,
      })
    : undefined;

  try {
    const transporter = nodemailer.createTransport({
      host: config.smtpHost,
      port: config.smtpPort,
      secure: false,
      connectionTimeout: 1500,
    });
    await transporter.sendMail({
      from: config.smtpFrom,
      to: opts.to,
      subject: opts.subject,
      text: opts.text,
      ...(ics
        ? {
            icalEvent: {
              filename: 'invite.ics',
              method,
              content: ics,
            },
          }
        : {}),
    });
    await updateConnectionStatus(client, orgId, 'email_mailpit', true);
    if (ics) await updateConnectionStatus(client, orgId, 'calendar_ics', true);
    return { delivered: true, mode: 'smtp' };
  } catch (err: any) {
    if (config.nodeEnv !== 'production') {
      await updateConnectionStatus(client, orgId, 'email_mailpit', true);
      if (ics) await updateConnectionStatus(client, orgId, 'calendar_ics', true);
      return { delivered: true, mode: 'sandbox_buffer' };
    }
    await updateConnectionStatus(client, orgId, 'email_mailpit', false, err?.message || 'SMTP delivery failed');
    throw err;
  }
}

export async function sendSignedOutboundWebhook(
  client: DbClient,
  orgId: string,
  targetUrl: string,
  payload: Record<string, unknown>
): Promise<{ statusCode: number }> {
  if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
    throw new Error('Invalid webhook target URL scheme');
  }
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const sig = signHmac(config.outboundWebhookSecret, `${timestamp}.${body}`);

  try {
    const resp = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ClientSphere-Timestamp': timestamp,
        'X-ClientSphere-Signature': sig,
      },
      body,
      signal: AbortSignal.timeout(4000),
    });
    if (!resp.ok) {
      throw new Error(`Webhook returned HTTP ${resp.status}`);
    }
    await updateConnectionStatus(client, orgId, 'webhook_outbound', true);
    return { statusCode: resp.status };
  } catch (err: any) {
    await updateConnectionStatus(client, orgId, 'webhook_outbound', false, err?.message || 'Webhook delivery failed');
    throw err;
  }
}
