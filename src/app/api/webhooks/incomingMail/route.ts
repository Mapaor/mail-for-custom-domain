import { after } from 'next/server';
import { randomUUID } from 'node:crypto';
import { auth } from '@/lib/auth/server';
import { sql } from '@/lib/neon/server';
import { stageAttachment } from '@/lib/mail/attachments';
import { fingerprintIncoming, parseAddresses, parseIncoming } from '@/lib/mail/parsing';
import { authenticateIncoming, WebhookAuthUnavailableError } from '@/lib/mail/webhook-auth';
import { ingestMail, MailError, mailErrorResponse, readMailBody } from '@/lib/mail/service';
import { isPushConfigured, isStalePushSubscriptionError, sendPushNotification, type PushSubscriptionRecord } from '@/lib/push';
import { validateEmailAttachments } from '@/lib/email-attachments';

export const runtime = 'nodejs';
export const maxDuration = 120;
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const { data: session } = await auth.getSession();
    if (!session?.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const profiles = await sql`SELECT role FROM public.profiles WHERE id = ${session.user.id}::uuid`;
    if (profiles[0]?.role !== 'admin') return Response.json({ error: 'Forbidden' }, { status: 403 });
    const requested = Number(new URL(request.url).searchParams.get('limit') ?? 10);
    const limit = Number.isSafeInteger(requested) ? Math.max(1, Math.min(requested, 100)) : 10;
    const rows = await sql`SELECT id,from_email,to_email,envelope_recipients,subject,received_at FROM public.emails WHERE type = 'incoming' ORDER BY created_at DESC LIMIT ${limit}`;
    return Response.json({ success: true, count: rows.length, webhooks: rows.map(e => ({ id: e.id, from: e.from_email,
      to: e.to_email, envelope_recipients: e.envelope_recipients, subject: e.subject,
      received_at: e.received_at, body_preview: '' })) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) { return mailErrorResponse(error); }
}
async function notify(owner: string, email: Record<string, unknown>) {
  if (!isPushConfigured()) return;
  try {
    const rows = await sql`SELECT endpoint,p256dh,auth,expiration_time FROM public.push_subscriptions WHERE user_id = ${owner}::uuid`;
    await Promise.all((rows as PushSubscriptionRecord[]).map(async subscription => {
      const result = await sendPushNotification(subscription, { title: 'New email received', body: `${email.from_email}: ${email.subject}`,
        url: `/dashboard/inbox?conversationId=${email.conversation_id}&emailId=${email.id}`, emailId: String(email.id),
        fromEmail: String(email.from_email), subject: String(email.subject) });
      if (result.error && isStalePushSubscriptionError(result.error)) await sql`DELETE FROM public.push_subscriptions WHERE user_id = ${owner}::uuid AND endpoint = ${subscription.endpoint}`;
    }));
  } catch { console.error('Mail push dispatch failed'); }
}
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function field(value: unknown, ...keys: string[]): unknown {
  const obj = record(value);
  if (!obj) return undefined;
  for (const key of keys) {
    const found = Object.keys(obj).find(candidate => candidate.toLowerCase() === key.toLowerCase());
    if (found !== undefined) return obj[found];
  }
}

function withDiagnosticId(response: Response, diagnosticId: string): Response {
  const headers = new Headers(response.headers);
  headers.set('X-Webhook-Diagnostic-ID', diagnosticId);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function incomingRecipientContext(payload: unknown) {
  const headers = field(payload, 'headers');
  const relevantHeaderNames = new Set(['to', 'cc', 'x-original-to', 'delivered-to', 'received']);
  const selectedHeaders = Object.fromEntries(Object.entries(record(headers) ?? {})
    .filter(([name]) => relevantHeaderNames.has(name.toLowerCase())));
  const headerLines = field(payload, 'headerLines');
  const selectedHeaderLines = Array.isArray(headerLines)
    ? headerLines.filter((entry) => {
      const key = field(entry, 'key');
      return typeof key === 'string' && relevantHeaderNames.has(key.toLowerCase());
    }).slice(0, 20)
    : [];
  const session = field(payload, 'session');
  const rawRecipients = JSON.stringify(field(payload, 'recipients'));
  return {
    topLevelKeys: Object.keys(record(payload) ?? {}).sort(),
    recipients: rawRecipients === undefined ? null : rawRecipients.slice(0, 4000),
    to: field(payload, 'to') ?? null,
    cc: field(payload, 'cc') ?? null,
    envelope: field(payload, 'envelope') ?? null,
    session: {
      recipient: field(session, 'recipient') ?? null,
      mta: field(session, 'mta') ?? null,
      clientHostname: field(session, 'clientHostname') ?? null,
      arrivalDate: field(session, 'arrivalDate') ?? null,
    },
    headers: selectedHeaders,
    headerLines: selectedHeaderLines,
  };
}

function incomingRecipientDiagnostics(payload: unknown) {
  const envelope = field(payload, 'envelope');
  const session = field(payload, 'session');
  const rawRecipients = field(payload, 'recipients');
  const recipientsShape = {
    type: Array.isArray(rawRecipients) ? 'array' : rawRecipients === null ? 'null' : typeof rawRecipients,
    arrayLength: Array.isArray(rawRecipients) ? rawRecipients.length : null,
    itemTypes: Array.isArray(rawRecipients) ? rawRecipients.slice(0, 20).map(item =>
      Array.isArray(item) ? 'array' : item === null ? 'null' : typeof item) : [],
    objectKeys: Array.isArray(rawRecipients)
      ? [...new Set(rawRecipients.flatMap(item => Object.keys(record(item) ?? {})))].sort().slice(0, 30)
      : Object.keys(record(rawRecipients) ?? {}).sort().slice(0, 30),
  };
  const candidates = {
    recipients: parseAddresses(field(payload, 'recipients')).length,
    envelopeRcptToOrTo: parseAddresses(field(envelope, 'rcptTo', 'to')).length,
    sessionRecipient: parseAddresses(field(session, 'recipient')).length,
  };
  const selectedSource = field(payload, 'recipients') !== undefined ? 'recipients'
    : field(envelope, 'rcptTo', 'to') !== undefined ? 'envelope'
      : field(session, 'recipient') !== undefined ? 'session' : 'missing';
  return { topLevelKeys: Object.keys(record(payload) ?? {}).sort(), recipientsShape, candidates, selectedSource };
}

export async function POST(request: Request) {
  const diagnosticId = randomUUID();
  let stage = 'read_body';
  try {
    const raw = await readMailBody(request, 4_400_000);
    stage = 'authenticate';
    if (!(await authenticateIncoming(request))) {
      // 401 is retryable at ForwardEmail; avoid permanent bounce on config mistakes.
      console.warn('incoming_mail_webhook', { diagnosticId, stage: 'authentication_rejected', status: 401 });
      return Response.json({ error: 'Unauthenticated mail delivery' }, { status: 401,
        headers: { 'X-Webhook-Diagnostic-ID': diagnosticId } });
    }
    stage = 'parse_payload';
    let payload: unknown;
    let diagnostics: ReturnType<typeof incomingRecipientDiagnostics> | undefined;
    let parsed;
    try {
      payload = JSON.parse(raw.toString('utf8'));
      diagnostics = incomingRecipientDiagnostics(payload);
      if (process.env.LOG_INCOMING_WEBHOOK_RECIPIENTS === 'true') {
        console.warn('incoming_mail_webhook_recipient_context', {
          diagnosticId,
          ...incomingRecipientContext(payload),
          parsedRecipients: parseAddresses(field(payload, 'recipients')).map(item => item.address),
        });
      }
      parsed = await parseIncoming(payload);
    } catch { throw new MailError('Unsupported or malformed mail payload', 422); }
    console.info('incoming_mail_webhook', { diagnosticId, stage, payloadBytes: raw.length,
      ...diagnostics, parsedEnvelopeRecipientCount: parsed.envelope_recipients.length,
      headerToCount: parsed.recipients.to.length, headerCcCount: parsed.recipients.cc.length });
    stage = 'validate_payload';
    if (Buffer.byteLength(parsed.body) + Buffer.byteLength(parsed.html_body) > 4 * 1024 * 1024) throw new MailError('Message body too large', 413);
    const attachmentError = validateEmailAttachments(parsed.attachments.map(a => ({ size: a.bytes.length })));
    if (attachmentError) throw new MailError('Incoming attachment budget exceeded', 413);
    const domain = process.env.NEXT_PUBLIC_APEX_DOMAIN?.replace(/\.$/, '').toLowerCase();
    if (!domain) throw new MailError('Incoming domain is not configured', 503);
    const recipients = [...new Set(parsed.envelope_recipients.map(a => a.toLowerCase()))];
    if (recipients.some(a => a.slice(a.lastIndexOf('@') + 1) !== domain)) throw new MailError('Unmanaged envelope recipient domain', 422);
    // Match full owned addresses, never a local part at an arbitrary domain.
    stage = 'match_profiles';
    const profiles = await sql`SELECT id,lower(email) AS email FROM public.profiles WHERE lower(email) = ANY(${recipients}::text[])`;
    const owners = new Map<string, string[]>();
    for (const row of profiles) owners.set(String(row.id), recipients.filter(a => a === row.email));
    const matchedCount = [...owners.values()].reduce((count, addresses) => count + addresses.length, 0);
    console.info('incoming_mail_webhook', { diagnosticId, stage, envelopeRecipientCount: recipients.length,
      matchedProfileCount: profiles.length, matchedRecipientCount: matchedCount,
      unmatchedRecipientCount: recipients.length - matchedCount });
    if (!owners.size) {
      console.warn('incoming_mail_webhook', { diagnosticId, stage: 'no_profile_match', status: 404,
        envelopeRecipientCount: recipients.length });
      return withDiagnosticId(Response.json({ error: 'No managed recipient matched' }, { status: 404 }), diagnosticId);
    }
    const fingerprint = fingerprintIncoming(parsed);
    const key = fingerprint ? `content:${fingerprint}` : null;
    const created: { id: unknown; conversation_id: unknown }[] = [];
    stage = 'ingest';
    for (const [owner, envelope] of owners) {
      const { attachments: sourceAttachments, headers: originalHeaders, ...fields } = parsed;
      const original_headers = Object.fromEntries(['message-id', 'in-reply-to', 'references', 'date', 'from', 'to', 'cc', 'bcc', 'reply-to']
        .filter(name => originalHeaders[name] !== undefined).map(name => [name, originalHeaders[name]]));
      // Skip storage work on a confident duplicate, but atomically merge envelope data.
      const duplicates = key ? await sql`SELECT e.attachments FROM public.mail_delivery_keys d JOIN public.emails e
        ON e.user_id = d.user_id AND e.id = d.email_id WHERE d.user_id = ${owner}::uuid AND d.delivery_key = ${key}` : [];
      const attachments = duplicates.length ? duplicates[0].attachments : [];
      if (!duplicates.length) for (const attachment of sourceAttachments) {
        attachments.push(await stageAttachment(owner, attachment, attachments.map((a: { id: string }) => a.id)));
      }
      const stored = await ingestMail(owner, { ...fields, original_headers, attachments, type: 'incoming', envelope_recipients: envelope }, key);
      if (stored.created) {
        created.push({ id: stored.email.id, conversation_id: stored.email.conversation_id });
        after(() => notify(owner, stored.email));
      }
    }
    console.info('incoming_mail_webhook', { diagnosticId, stage: 'complete', envelopeRecipientCount: recipients.length,
      matchedRecipientCount: matchedCount, ownerCount: owners.size, createdCount: created.length });
    return withDiagnosticId(Response.json({ success: true, created_count: created.length, created }), diagnosticId);
  } catch (error) {
    const status = error instanceof WebhookAuthUnavailableError ? 503
      : error instanceof MailError ? error.status : 503;
    console.error('incoming_mail_webhook', { diagnosticId, stage, status,
      errorType: error instanceof Error ? error.name : 'unknown' });
    const response = error instanceof WebhookAuthUnavailableError
      ? Response.json({ error: error.message }, { status }) : mailErrorResponse(error);
    return withDiagnosticId(response, diagnosticId);
  }
}
