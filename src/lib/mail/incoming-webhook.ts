import { after } from 'next/server';
import { randomUUID } from 'node:crypto';

import { sql } from '@/lib/neon/server';
import { stageAttachment } from '@/lib/mail/attachments';
import { fingerprintIncoming, parseIncoming } from '@/lib/mail/parsing';
import { authenticateIncoming, WebhookAuthUnavailableError } from '@/lib/mail/webhook-auth';
import { ingestMail, MailError, mailErrorResponse, readMailBody } from '@/lib/mail/service';
import { isPushConfigured, isStalePushSubscriptionError, sendPushNotification, type PushSubscriptionRecord } from '@/lib/push';
import { validateEmailAttachments } from '@/lib/email-attachments';
import { getEmailAttachmentPolicy } from '@/lib/mail/attachment-policy';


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

function withDiagnosticId(response: Response, diagnosticId: string): Response {
  const headers = new Headers(response.headers);
  headers.set('X-Webhook-Diagnostic-ID', diagnosticId);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}



export async function handleIncomingWebhook(request: Request, token: string | null) {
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
    let tokenOwner: { id: string; email: string } | undefined;
    if (token !== null) {
      stage = 'resolve_endpoint';
      const endpoints = await sql`SELECT p.id,lower(p.email) AS email
        FROM public.mail_webhook_endpoints endpoint
        JOIN public.profiles p ON p.id = endpoint.user_id WHERE endpoint.token = ${token}`;
      if (!endpoints.length) throw new MailError('Unknown incoming webhook endpoint', 404);
      tokenOwner = { id: String(endpoints[0].id), email: String(endpoints[0].email) };
    }
    stage = 'parse_payload';
    let payload: unknown;

    let parsed;
    try {
      payload = JSON.parse(raw.toString('utf8'));

      parsed = await parseIncoming(payload);
    } catch { throw new MailError('Unsupported or malformed mail payload', 422); }

    stage = 'validate_payload';
    if (Buffer.byteLength(parsed.body) + Buffer.byteLength(parsed.html_body) > 4 * 1024 * 1024) throw new MailError('Message body too large', 413);
    const attachmentError = validateEmailAttachments(
          parsed.attachments.map(a => ({ size: a.bytes.length })), getEmailAttachmentPolicy().maxIncomingBytes,
        );
    if (attachmentError) throw new MailError('Incoming attachment budget exceeded', 413);
    const domain = process.env.NEXT_PUBLIC_APEX_DOMAIN?.replace(/\.$/, '').toLowerCase();
    if (!domain) throw new MailError('Incoming domain is not configured', 503);
    const recipients = [...new Set(parsed.envelope_recipients.map(a => a.toLowerCase()))];
    if (!recipients.length) throw new MailError('Missing valid incoming envelope recipients', 422);
    if (recipients.some(a => a.slice(a.lastIndexOf('@') + 1) !== domain)) throw new MailError('Unmanaged envelope recipient domain', 422);
    // Match full owned addresses, never a local part at an arbitrary domain.
    stage = 'match_profiles';
    if (tokenOwner && recipients.some(address => address !== tokenOwner.email)) {
      throw new MailError('Envelope recipients do not match webhook owner', 422);
    }
    // Cached shared-URL deliveries get one day to drain after token provisioning.
    // The token route always enforces its owner, including during this window.
    const profiles = tokenOwner ? [tokenOwner] : await sql`SELECT p.id,lower(p.email) AS email
      FROM public.profiles p WHERE lower(p.email) = ANY(${recipients}::text[])
      AND NOT EXISTS (SELECT 1 FROM public.mail_webhook_endpoints endpoint WHERE endpoint.user_id = p.id
        AND endpoint.created_at <= NOW() - INTERVAL '24 hours')`;
    const owners = new Map<string, string[]>();
    for (const row of profiles) owners.set(String(row.id), recipients.filter(a => a === row.email));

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
