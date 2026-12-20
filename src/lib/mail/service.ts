import 'server-only';
import { sql } from '@/lib/neon/server';
import { mailHtmlDisplayMode, sanitizeMailHtml } from './sanitize';
import { AttachmentError } from './attachments';

export class MailError extends Error {
  constructor(message: string, public status = 400, public code = 'INVALID_MAIL_REQUEST') { super(message); }
}
export function uuid(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
}
export async function readMailBody(request: Request, limit = 256 * 1024): Promise<Buffer> {
  const length = Number(request.headers.get('content-length'));
  if (length > limit) throw new MailError('Request too large', 413, 'MESSAGE_TOO_LARGE');
  if (!request.body) throw new MailError('Request body required');
  const reader = request.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) throw new MailError('Request too large', 413, 'MESSAGE_TOO_LARGE');
      chunks.push(Buffer.from(next.value));
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  return Buffer.concat(chunks);
}
export async function readMailJson(request: Request) {
  const bytes = await readMailBody(request);
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch { throw new MailError('Invalid JSON body'); }
}
export async function retryTransaction<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await operation(); } catch (error) {
      const code = (error as { code?: string }).code;
      if (attempt >= 2 || !['40001', '40P01'].includes(code ?? '')) throw error;
      await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
}
export function mailErrorResponse(error: unknown) {
  if (error instanceof MailError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
  if (error instanceof AttachmentError) return Response.json({ error: error.message, code: 'ATTACHMENT_UNAVAILABLE' }, { status: error.status });
  const code = (error as { code?: string }).code;
  // Database error strings may contain full failing rows, including Bcc/body.
  console.error('Mail operation failed', { code: code ?? 'unknown' });
  if (code === '23505') return Response.json({ error: 'Attempt ID already used with different content', code: 'ATTEMPT_CONFLICT' }, { status: 409 });
  return Response.json({ error: 'Mail service unavailable; check attempt status before resending', code: 'MAIL_UNAVAILABLE' }, { status: 503 });
}
export function publicEmail(row: Record<string, unknown>) {
  const { metadata: _metadata, ...email } = row;
  void _metadata;
  const html = typeof row.html_body === 'string' ? row.html_body : '';
  const htmlDisplayMode = mailHtmlDisplayMode(html);
  return { ...email, html_body: sanitizeMailHtml(html, htmlDisplayMode), html_display_mode: htmlDisplayMode,
    attachments: Array.isArray(row.attachments) ? row.attachments.map(a => {
      const { path: _path, ...safe } = a as Record<string, unknown>;
      void _path;
      return safe;
    }) : [] };
}
// Only unclaimed prepared attempts can expire without uncertain delivery. Never
// release submitting/unknown holds based on age alone.
export async function expirePreparedSends() {
  const owners = await sql`SELECT DISTINCT user_id FROM public.mail_send_attempts
    WHERE status = 'prepared' AND updated_at < now() - interval '24 hours' LIMIT 100`;
  for (const { user_id: owner } of owners) {
    await retryTransaction(() => sql.transaction([
      sql`SELECT public.mail_lock(${owner}::uuid)`,
      sql`WITH expired AS (
        UPDATE public.mail_send_attempts SET status = 'rejected', updated_at = now(),
          provider_result = jsonb_build_object('status','rejected','reason','expired-before-submission')
        WHERE user_id = ${owner}::uuid AND status = 'prepared' AND updated_at < now() - interval '24 hours'
        RETURNING id
      ) DELETE FROM public.mail_send_attachments s WHERE s.user_id = ${owner}::uuid AND s.attempt_id IN (SELECT id FROM expired)`,
    ]));
  }
}
export async function ingestMail(owner: string, message: Record<string, unknown>, deliveryKey: string | null = null) {
  const rows = await retryTransaction(() => sql`SELECT public.mail_ingest(${owner}::uuid,${JSON.stringify(message)}::jsonb,${deliveryKey}) AS result`);
  return rows[0].result as { email: Record<string, unknown>; created: boolean };
}
