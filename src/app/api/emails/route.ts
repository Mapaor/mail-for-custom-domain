import { auth } from '@/lib/auth/server';
import { sql } from '@/lib/neon/server';
import { MailError, mailErrorResponse, publicEmail, readMailJson, retryTransaction, uuid } from '@/lib/mail/service';

export const dynamic = 'force-dynamic';
const responseHeaders = { 'Cache-Control': 'private, no-store' };
// Phase-one message reads; the conversation summary/detail API arrives in phase two.
export async function GET(request: Request) {
  try {
    const { data: session } = await auth.getSession();
    if (!session?.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const params = new URL(request.url).searchParams;
    const folder = params.get('folder') ?? 'inbox';
    if (!['inbox', 'trash', 'archived'].includes(folder)) throw new MailError('Invalid folder');
    const limit = Number(params.get('limit') ?? 50), offset = Number(params.get('offset') ?? 0);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500 || !Number.isSafeInteger(offset) || offset < 0) throw new MailError('Invalid pagination');
    const type = params.get('type');
    if (type && !['incoming', 'outgoing'].includes(type)) throw new MailError('Invalid message type');
    const owner = session.user.id;
    const rows = await sql`SELECT e.*,c.is_pinned FROM public.emails e JOIN public.conversations c
      ON e.user_id = c.user_id AND e.conversation_id = c.id WHERE e.user_id = ${owner}::uuid AND e.folder = ${folder}
      AND (${type}::text IS NULL OR e.type = ${type}) ORDER BY e.created_at DESC,e.id DESC LIMIT ${limit} OFFSET ${offset}`;
    const counts = await sql`SELECT count(*)::int AS count FROM public.emails WHERE user_id = ${owner}::uuid AND folder = ${folder}
      AND (${type}::text IS NULL OR type = ${type})`;
    return Response.json({ success: true, emails: rows.map(publicEmail), total: counts[0].count, limit, offset }, { headers: responseHeaders });
  } catch (error) { return mailErrorResponse(error); }
}
export async function DELETE(request: Request) {
  try {
    const { data: session } = await auth.getSession();
    if (!session?.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const input = await readMailJson(request);
    if (!uuid(input.id) || input.permanent !== true) throw new MailError('Trash-only permanent deletion must be explicit');
    const rows = await retryTransaction(() => sql`SELECT public.mail_delete_message(${session.user.id}::uuid,${input.id as string}::uuid) AS result`);
    if (!rows[0].result.deleted) throw new MailError('Email not found', 404);
    return Response.json({ success: true, ...rows[0].result }, { headers: responseHeaders });
  } catch (error) { return mailErrorResponse(error); }
}
export async function PATCH(request: Request) {
  try {
    const { data: session } = await auth.getSession();
    if (!session?.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const owner = session.user.id;
    const input = await readMailJson(request);
    if (!uuid(input.id)) throw new MailError('Invalid email ID');
    const operations = [typeof input.is_read === 'boolean', typeof input.is_starred === 'boolean', typeof input.is_pinned === 'boolean', input.folder !== undefined].filter(Boolean).length;
    if (operations !== 1 || (input.folder !== undefined && !['inbox', 'trash', 'archived'].includes(String(input.folder)))) throw new MailError('Provide exactly one valid message operation');
    const id = input.id;
    const query = input.folder !== undefined
      ? sql`UPDATE public.emails SET folder = ${String(input.folder)} WHERE user_id = ${owner}::uuid AND id = ${id}::uuid RETURNING *`
      : typeof input.is_read === 'boolean'
        ? sql`UPDATE public.emails SET is_read = ${input.is_read} WHERE user_id = ${owner}::uuid AND id = ${id}::uuid RETURNING *`
        : typeof input.is_starred === 'boolean'
          ? sql`UPDATE public.emails SET is_starred = ${input.is_starred} WHERE user_id = ${owner}::uuid AND id = ${id}::uuid RETURNING *`
          : sql`UPDATE public.conversations c SET is_pinned = ${input.is_pinned as boolean} FROM public.emails e
            WHERE e.user_id = ${owner}::uuid AND e.id = ${id}::uuid AND c.user_id = e.user_id AND c.id = e.conversation_id RETURNING c.id`;
    const results = await retryTransaction(() => sql.transaction([
      sql`SELECT public.mail_lock(${owner}::uuid)`, query,
      sql`SELECT e.*,c.is_pinned FROM public.emails e JOIN public.conversations c ON e.user_id = c.user_id AND e.conversation_id = c.id
        WHERE e.user_id = ${owner}::uuid AND e.id = ${id}::uuid`,
    ]));
    const email = results[2][0];
    if (!email) throw new MailError('Email not found', 404);
    return Response.json({ success: true, email: publicEmail(email) }, { headers: responseHeaders });
  } catch (error) { return mailErrorResponse(error); }
}
