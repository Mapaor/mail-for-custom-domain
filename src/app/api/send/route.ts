import { createHash, randomUUID } from 'node:crypto';
import sanitizeHtml from 'sanitize-html';
import { auth } from '@/lib/auth/server';
import { sql } from '@/lib/neon/server';
import { sendEmailViaSMTP2GO } from '@/lib/smtp2go';
import { loadAttachments, resolveAttachmentMetadata, stageAttachment } from '@/lib/mail/attachments';
import { normalizeMessageIds, parseAddresses, parseOutgoingAddresses, type MailAddress } from '@/lib/mail/parsing';
import { MailError, mailErrorResponse, readMailJson, retryTransaction, uuid } from '@/lib/mail/service';

export const runtime = 'nodejs';
export const maxDuration = 120;
export const dynamic = 'force-dynamic';

type Attempt = { id: string; status: string; email_id: string | null; message_id: string;
  payload_hash: string; payload: Record<string, unknown>; provider_result: unknown; created_at: string; updated_at: string };
const headers = { 'Cache-Control': 'private, no-store' };
function summary(attempt: Attempt) {
  return { id: attempt.id, status: attempt.status, email_id: attempt.email_id, created_at: attempt.created_at,
    updated_at: attempt.updated_at, subject: attempt.payload.subject ?? '', provider_result: attempt.provider_result };
}
function result(attempt: Attempt) {
  return Response.json({ success: attempt.status === 'accepted', attempt: summary(attempt),
    code: attempt.status.toUpperCase().replaceAll('-', '_') },
  { status: ['prepared', 'submitting', 'submission-unknown'].includes(attempt.status) ? 202 : 200, headers });
}
async function lookup(owner: string, id: string): Promise<Attempt | undefined> {
  const rows = await sql`SELECT * FROM public.mail_send_attempts WHERE user_id = ${owner}::uuid AND id = ${id}::uuid`;
  return rows[0] as Attempt | undefined;
}
async function markStale(owner: string) {
  await retryTransaction(() => sql.transaction([
    sql`SELECT public.mail_lock(${owner}::uuid)`,
    sql`UPDATE public.mail_send_attempts SET status = 'submission-unknown', updated_at = now(),
      provider_result = jsonb_build_object('status','submission-unknown','reason','interrupted-submission')
      WHERE user_id = ${owner}::uuid AND status = 'submitting' AND updated_at < now() - interval '5 minutes'`,
  ]));
}
export async function GET(request: Request) {
  try {
    const { data: session } = await auth.getSession();
    if (!session?.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const owner = session.user.id;
    await markStale(owner);
    const id = new URL(request.url).searchParams.get('attempt_id');
    if (id) {
      if (!uuid(id)) throw new MailError('Invalid attempt ID');
      const attempt = await lookup(owner, id);
      if (!attempt) throw new MailError('Attempt not found', 404);
      return result(attempt);
    }
    const rows = await sql`SELECT * FROM public.mail_send_attempts WHERE user_id = ${owner}::uuid ORDER BY created_at DESC LIMIT 50`;
    return Response.json({ attempts: (rows as Attempt[]).map(summary) }, { headers });
  } catch (error) { return mailErrorResponse(error); }
}
// Manual provider-console reconciliation; this never submits another SMTP request.
export async function PATCH(request: Request) {
  try {
    const { data: session } = await auth.getSession();
    if (!session?.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const admins = await sql`SELECT role FROM public.profiles WHERE id = ${session.user.id}::uuid`;
    if (admins[0]?.role !== 'admin') throw new MailError('Forbidden', 403);
    const input = await readMailJson(request);
    const owner = input.owner_id ?? session.user.id;
    if (!uuid(owner) || !uuid(input.attempt_id) || input.confirm !== true ||
        !['accepted', 'partially-accepted', 'rejected'].includes(String(input.status))) throw new MailError('Explicit provider-confirmed reconciliation is required');
    const attempt = await lookup(owner, input.attempt_id);
    if (!attempt) throw new MailError('Attempt not found', 404);
    if (attempt.status === 'prepared') throw new MailError('Unsubmitted attempt cannot have a provider outcome', 409);
    const providerId = typeof input.provider_id === 'string' ? input.provider_id.slice(0, 200) : null;
    const audit = { status: input.status, providerId, reason: 'operator-confirmed-provider-outcome', reconciled_by: session.user.id };
    const rows = await retryTransaction(() => sql`SELECT public.mail_finish_send(${owner}::uuid,${input.attempt_id as string}::uuid,${String(input.status)},${JSON.stringify(audit)}::jsonb) AS attempt`);
    return result(rows[0].attempt as Attempt);
  } catch (error) { return mailErrorResponse(error); }
}
function recipients(value: unknown, required = false): MailAddress[] {
  if (value === undefined || value === '' || value === null) {
    if (required) throw new MailError('Invalid email address(es)');
    return [];
  }
  if (!(typeof value === 'string' || (Array.isArray(value) && value.every(v => typeof v === 'string'))) ||
      /[\r\n\u0000]/.test(JSON.stringify(value))) throw new MailError('Invalid email address(es)');
  let parsed: MailAddress[];
  try { parsed = parseOutgoingAddresses(value as string | string[]); }
  catch { throw new MailError('Invalid email address(es)'); }
  if (!parsed.length || parsed.length > 100) throw new MailError('Invalid email address(es)');
  return parsed;
}
const display = (addresses: MailAddress[]) => addresses.map(a => a.name ? `${JSON.stringify(a.name)} <${a.address}>` : a.address).join(', ');
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);

async function submitPrepared(owner: string, attempt: Attempt): Promise<Response> {
  let claims;
  try { claims = await retryTransaction(() => sql`SELECT public.mail_claim_send(${owner}::uuid,${attempt.id}::uuid) AS claimed`); }
  catch (error) {
    if ((error as { code?: string }).code === 'P0002') throw new MailError('Forward source changed or is unavailable; start a new composition', 409, 'FORWARD_SOURCE_CHANGED');
    throw error;
  }
  if (!claims[0].claimed) return result((await lookup(owner, attempt.id))!);
  const payload = attempt.payload;
  const addresses = payload.recipients as { from: MailAddress[]; to: MailAddress[]; cc: MailAddress[]; bcc: MailAddress[] };
  const ids = (payload.attachments as { id: string }[]).map(a => a.id);
  let files;
  try { files = await loadAttachments(owner, ids, true); }
  catch {
    const failure = { status: 'rejected', accepted: 0, failed: 0, failures: [], reason: 'attachment-load-failed' };
    const rows = await retryTransaction(() => sql`SELECT public.mail_finish_send(${owner}::uuid,${attempt.id}::uuid,'rejected',${JSON.stringify(failure)}::jsonb) AS attempt`);
    return result(rows[0].attempt as Attempt);
  }
  let outcome;
  try {
    const usedNames = new Set<string>();
    const smtpFiles = files.map(file => {
      let filename = file.filename;
      let suffix = 2;
      while (usedNames.has(filename.toLowerCase())) filename = `${file.filename} (${suffix++})`;
      usedNames.add(filename.toLowerCase());
      return { filename, mimetype: file.content_type, fileblob: file.bytes.toString('base64') };
    });
    outcome = await sendEmailViaSMTP2GO({ from: display(addresses.from), to: addresses.to.map(a => a.address),
      cc: addresses.cc.map(a => a.address), bcc: addresses.bcc.map(a => a.address), subject: String(payload.subject),
      body: String(payload.body || '') || undefined, html_body: String(payload.html_body || '') || undefined,
      message_id: attempt.message_id, in_reply_to: typeof payload.in_reply_to === 'string' ? payload.in_reply_to : undefined,
      references: typeof payload.references === 'string' ? payload.references : undefined,
      attachments: smtpFiles });
  } catch {
    outcome = { status: 'submission-unknown', accepted: 0, failed: 0, failures: [], reason: 'interrupted-provider-call' };
  }
  try {
    const rows = await retryTransaction(() => sql`SELECT public.mail_finish_send(${owner}::uuid,${attempt.id}::uuid,${outcome.status},${JSON.stringify(outcome)}::jsonb) AS attempt`);
    return result(rows[0].attempt as Attempt);
  } catch {
    // The durable submitting record survives even when finalization cannot commit.
    return Response.json({ success: false, attempt: { id: attempt.id, status: 'submission-unknown' }, code: 'SUBMISSION_UNKNOWN' }, { status: 202, headers });
  }
}

export async function POST(request: Request) {
  try {
    const { data: session } = await auth.getSession();
    if (!session?.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (!process.env.SMTP2GO_API_KEY) throw new MailError('Server configuration error', 503);
    const owner = session.user.id;
    const input = await readMailJson(request);
    const id = input.attempt_id;
    if (!uuid(id)) throw new MailError('A valid attempt_id is required');
    if (!['new', 'reply', 'reply-all', 'forward', 'forward-all'].includes(String(input.action))) throw new MailError('Unsupported compose action');
    const isReply = input.action === 'reply' || input.action === 'reply-all';
    const isForward = input.action === 'forward' || input.action === 'forward-all';
    if ((isReply || isForward) && !uuid(input.source_id)) throw new MailError('A source message is required');
    if (!isReply && !isForward && input.source_id) throw new MailError('New messages cannot inherit a source');
    const to = recipients(input.to, true), cc = recipients(input.cc), bcc = recipients(input.bcc);
    const subject = typeof input.subject === 'string' ? input.subject : '';
    const body = typeof input.body === 'string' ? input.body : '';
    const html = typeof input.html_body === 'string' ? input.html_body : '';
    if (!subject || subject.length > 998 || /[\r\n\u0000]/.test(subject) || (!body && !html && !isForward)) throw new MailError('Missing or invalid subject/body');
    if (Buffer.byteLength(body) + Buffer.byteLength(html) > 128 * 1024) throw new MailError('Message body too large', 413, 'MESSAGE_TOO_LARGE');
    const ids = input.attachment_ids ?? [];
    if (!Array.isArray(ids) || ids.length > 10 || !ids.every(uuid) || new Set(ids).size !== ids.length) throw new MailError('Invalid attachment IDs');
    if (input.resend_of !== undefined && !uuid(input.resend_of)) throw new MailError('Invalid previous attempt');
    // Hash only the frozen client intent, not generated IDs, clocks, or mutable source data.
    const hash = createHash('sha256').update(JSON.stringify({ action: input.action, source_id: input.source_id ?? null,
      to, cc, bcc, subject, body, html, ids, resend_of: input.resend_of ?? null })).digest('hex');
    const existing = await lookup(owner, id);
    if (existing) {
      if (existing.payload_hash !== hash) throw new MailError('Attempt ID already used with different content', 409, 'ATTEMPT_CONFLICT');
      // Prepared is safe to claim: no provider call occurred before that transition.
      // All claimants submit the durable frozen payload, never request-local headers.
      return existing.status === 'prepared' ? await submitPrepared(owner, existing) : result(existing);
    }
    if (input.resend_of) {
      const previous = await lookup(owner, input.resend_of as string);
      if (!previous) throw new MailError('Previous attempt not found', 404);
      if (previous.status !== 'rejected' && input.confirm_duplicate_risk !== true) throw new MailError('Explicit duplicate-risk confirmation required', 409, 'CONFIRM_RESEND');
    }
    const profiles = await sql`SELECT email, display_name, signature_enabled, signature_format, signature_editor, signature_html FROM public.profiles WHERE id = ${owner}::uuid`;
    const from = parseAddresses(profiles[0]?.email);
    const displayName = typeof profiles[0]?.display_name === 'string' ? profiles[0].display_name.trim() : '';
    const signatureEnabled = profiles[0]?.signature_enabled === true;
    const signatureFormat = profiles[0]?.signature_format === 'html' ? 'html' : 'editor';
    const rawSignature = signatureFormat === 'html' ? profiles[0]?.signature_html : profiles[0]?.signature_editor;
    const signature = signatureEnabled && typeof rawSignature === 'string' ? sanitizeHtml(rawSignature) : '';
    if (displayName && (displayName.length > 200 || /[\u0000-\u001f\u007f]/.test(displayName))) throw new MailError('Invalid sender display name');
    if (from.length === 1 && displayName) from[0].name = displayName;
    const domain = process.env.NEXT_PUBLIC_APEX_DOMAIN?.replace(/\.$/, '').toLowerCase();
    if (from.length !== 1 || !domain || from[0].address.split('@')[1] !== domain) throw new MailError('Managed sender profile not found', 404);
    let parent: string[] = [], refs: string[] = [];
    type ForwardSource = { id: string; from_email: string; to_email: string; cc_email: string | null;
      subject: string; body: string | null; html_body: string | null; original_date: string | null;
      received_at: string | null; sent_at: string | null; attachment_ids: string[] };
    let forwardSnapshot: ForwardSource[] = [];
    let forwardBody = '';
    let forwardAttachmentIds: string[] = [];
    if (isForward) {
      const rows = await sql`SELECT public.mail_forward_snapshot(${owner}::uuid,
        ${input.source_id as string}::uuid,${input.action === 'forward' ? 'message' : 'all'}) AS snapshot`;
      const sources = rows[0].snapshot as ForwardSource[];
      if (!sources.length) throw new MailError('Source message not found', 404);
      if (sources.length > 200) throw new MailError('Too many messages to forward', 413);
      forwardSnapshot = sources;
      forwardAttachmentIds = sources.flatMap(source => source.attachment_ids as string[]);
      if (forwardAttachmentIds.length + ids.length > 10) throw new MailError('Too many attachments to forward', 413);
      const blocks = sources.map(source => `---------- Forwarded message ----------\nFrom: ${source.from_email}\nDate: ${source.original_date ?? source.received_at ?? source.sent_at ?? 'Unknown'}\nSubject: ${source.subject}\nTo: ${source.to_email}${source.cc_email ? `\nCc: ${source.cc_email}` : ''}\n\n${source.body || sanitizeHtml(String(source.html_body || '').replace(/<br\s*\/?\s*>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n'), { allowedTags: [], allowedAttributes: {} })}`);
      const intro = body || (html ? sanitizeHtml(html.replace(/<br\s*\/?\s*>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n'), { allowedTags: [], allowedAttributes: {} }) : '');
      forwardBody = `${intro ? `${intro}\n\n` : ''}${blocks.join('\n\n')}`;
      if (Buffer.byteLength(forwardBody) + Buffer.byteLength(html) > 128 * 1024) throw new MailError('Forwarded message body too large', 413, 'MESSAGE_TOO_LARGE');
    }
    if (isReply) {
      const sources = await sql`SELECT message_id,"references" FROM public.emails WHERE user_id = ${owner}::uuid AND id = ${input.source_id as string}::uuid`;
      if (!sources[0]) throw new MailError('Source message not found', 404);
      parent = normalizeMessageIds(sources[0].message_id);
      if (parent.length !== 1) parent = [];
      refs = [...new Set([...normalizeMessageIds(sources[0].references), ...parent])];
      // Bound ancestry; the selected parent's own ID is always last when usable.
      refs = refs.slice(-50);
    }
    const allIds = [...ids as string[]];
    if (isForward) {
      const originals = [...new Set(forwardAttachmentIds.map(value => value.toLowerCase()))];
      const used = new Set(allIds.map(value => value.toLowerCase()));
      const repeated = forwardAttachmentIds.some(value => used.has(value.toLowerCase())) ||
        originals.length !== forwardAttachmentIds.length;
      const sourceFiles = repeated ? await loadAttachments(owner, originals) : [];
      for (const sourceId of forwardAttachmentIds) {
        if (!used.has(sourceId.toLowerCase())) {
          allIds.push(sourceId);
          used.add(sourceId.toLowerCase());
          continue;
        }
        const file = sourceFiles.find(item => item.id.toLowerCase() === sourceId.toLowerCase())!;
        const clone = await stageAttachment(owner, { filename: file.filename, contentType: file.content_type,
          bytes: file.bytes, ...(file.content_id ? { contentId: file.content_id } : {}),
          ...(file.disposition ? { disposition: file.disposition } : {}) }, [...originals, ...allIds]);
        allIds.push(clone.id);
        used.add(clone.id.toLowerCase());
      }
    }
    const attachments = await resolveAttachmentMetadata(owner, allIds);

    const messageId = `<${randomUUID()}@${from[0].address.split('@')[1]}>`;
    const signatureHtml = !isForward && signature
      ? `${html || (body ? `<div>${escapeHtml(body).replace(/\r?\n/g, '<br>')}</div>` : '')}${html || body ? '<br>' : ''}${signature}`
      : html;
    if (Buffer.byteLength(body) + Buffer.byteLength(signatureHtml) > 128 * 1024) throw new MailError('Message body too large', 413, 'MESSAGE_TOO_LARGE');
    const payload = { type: 'outgoing', from_email: display(from), to_email: display(to), cc_email: display(cc), bcc_email: display(bcc),
      subject, body: isForward ? forwardBody : body, html_body: isForward ? '' : signatureHtml, recipients: { from, to, cc, bcc }, envelope_recipients: [], attachments,
      message_id: messageId, normalized_message_id: normalizeMessageIds(messageId)[0],
      in_reply_to: parent.length ? `<${parent[0]}>` : null, references: refs.length ? refs.map(v => `<${v}>`).join(' ') : null,
      parent_ids: parent, reference_ids: refs, original_date: null, source_id: isReply ? input.source_id : null,
      resend_of: input.resend_of ?? null, ...(isForward ? { forward_snapshot: forwardSnapshot,
        forward_anchor_id: input.source_id, forward_mode: input.action === 'forward' ? 'message' : 'all' } : {}) };
    const prepared = await retryTransaction(() => sql`SELECT public.mail_prepare_send(${owner}::uuid,${id}::uuid,${hash},${messageId},${JSON.stringify(payload)}::jsonb) AS attempt`);
    return await submitPrepared(owner, prepared[0].attempt as Attempt);
  } catch (error) {
    if ((error as { code?: string }).code === 'P0002') return mailErrorResponse(new MailError('Forward source changed or is unavailable; start a new composition', 409, 'FORWARD_SOURCE_CHANGED'));
    return mailErrorResponse(error);
  }
}
