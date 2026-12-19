import { after } from 'next/server';
import { auth } from '@/lib/auth/server';
import { sql } from '@/lib/neon/server';
import { stageAttachment } from '@/lib/mail/attachments';
import { fingerprintIncoming, parseIncoming } from '@/lib/mail/parsing';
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
    const rows = await sql`SELECT id,from_email,to_email,subject,received_at FROM public.emails WHERE type = 'incoming' ORDER BY created_at DESC LIMIT ${limit}`;
    return Response.json({ success: true, count: rows.length, webhooks: rows.map(e => ({ id: e.id, from: e.from_email,
      to: e.to_email, subject: e.subject, received_at: e.received_at, body_preview: '' })) }, { headers: { 'Cache-Control': 'private, no-store' } });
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
export async function POST(request: Request) {
  try {
    const raw = await readMailBody(request, 4_400_000);
    if (!(await authenticateIncoming(request))) {
      // 401 is retryable at ForwardEmail; avoid permanent bounce on config mistakes.
      return Response.json({ error: 'Unauthenticated mail delivery' }, { status: 401 });
    }
    let parsed;
    try { parsed = await parseIncoming(JSON.parse(raw.toString('utf8'))); }
    catch { throw new MailError('Unsupported or malformed mail payload', 422); }
    if (Buffer.byteLength(parsed.body) + Buffer.byteLength(parsed.html_body) > 4 * 1024 * 1024) throw new MailError('Message body too large', 413);
    const attachmentError = validateEmailAttachments(parsed.attachments.map(a => ({ size: a.bytes.length })));
    if (attachmentError) throw new MailError('Incoming attachment budget exceeded', 413);
    const domain = process.env.NEXT_PUBLIC_APEX_DOMAIN?.replace(/\.$/, '').toLowerCase();
    if (!domain) throw new MailError('Incoming domain is not configured', 503);
    const recipients = [...new Set(parsed.envelope_recipients.map(a => a.toLowerCase()))];
    if (recipients.some(a => a.slice(a.lastIndexOf('@') + 1) !== domain)) throw new MailError('Unmanaged envelope recipient domain', 422);
    // Match full owned addresses, never a local part at an arbitrary domain.
    const profiles = await sql`SELECT id,lower(email) AS email FROM public.profiles WHERE lower(email) = ANY(${recipients}::text[])`;
    const owners = new Map<string, string[]>();
    for (const row of profiles) owners.set(String(row.id), recipients.filter(a => a === row.email));
    if (!owners.size) return Response.json({ error: 'No managed recipient matched' }, { status: 404 });
    const fingerprint = fingerprintIncoming(parsed);
    const key = fingerprint ? `content:${fingerprint}` : null;
    const matchedCount = [...owners.values()].reduce((count, addresses) => count + addresses.length, 0);
    if (matchedCount < recipients.length) console.warn('Incoming mail has unmatched managed recipients', { count: recipients.length - matchedCount });
    const created: { id: unknown; conversation_id: unknown }[] = [];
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
    return Response.json({ success: true, created_count: created.length, created });
  } catch (error) {
    if (error instanceof WebhookAuthUnavailableError) return Response.json({ error: error.message }, { status: 503 });
    return mailErrorResponse(error);
  }
}
