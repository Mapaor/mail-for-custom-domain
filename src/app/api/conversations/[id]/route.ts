import { MailError, mailErrorResponse, publicEmail, readMailJson, retryTransaction, uuid } from '@/lib/mail/service';
import { canonical, headers, id, owner, page, sql } from '../_shared';

export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  try {
    const user = await owner();
    const target = await canonical(user, id((await context.params).id));
    const { limit, offset } = page(new URL(request.url).searchParams);
    const [state, messages] = await Promise.all([
      sql`SELECT c.id,c.is_pinned,c.is_priority,bool_or(e.is_starred) AS is_starred,count(e.id)::int AS message_count,
        count(e.id) FILTER (WHERE NOT e.is_read)::int AS unread_count,
        count(e.id) FILTER (WHERE e.folder = 'inbox' AND e.type = 'incoming')::int AS inbox_count,
        count(e.id) FILTER (WHERE e.folder = 'inbox' AND e.type = 'outgoing')::int AS sent_count,
        count(e.id) FILTER (WHERE e.folder = 'trash')::int AS trash_count,
                coalesce(array_agg(e.id ORDER BY e.id) FILTER (WHERE e.folder = 'trash'), ARRAY[]::uuid[]) AS trash_ids,
        count(e.id) FILTER (WHERE e.folder = 'archived')::int AS archived_count,
        (array_agg(coalesce(nullif(e.subject,''),'(No Subject)') ORDER BY
          coalesce(e.original_date,e.received_at,e.sent_at),coalesce(e.received_at,e.sent_at),e.id))[1] AS subject
        FROM public.conversations c JOIN public.emails e ON e.user_id = c.user_id AND e.conversation_id = c.id
        WHERE c.user_id = ${user}::uuid AND c.id = ${target}::uuid GROUP BY c.id,c.is_pinned,c.is_priority`,
      sql`SELECT e.*,c.is_pinned,c.is_priority FROM public.emails e JOIN public.conversations c
        ON c.user_id = e.user_id AND c.id = e.conversation_id
        WHERE e.user_id = ${user}::uuid AND e.conversation_id = ${target}::uuid
        ORDER BY coalesce(e.original_date,e.received_at,e.sent_at),coalesce(e.received_at,e.sent_at),e.id
        LIMIT ${limit} OFFSET ${offset}`,
    ]);
    if (!state.length) throw new MailError('Conversation not found', 404);
    return Response.json({ success: true, canonical_id: target, conversation: state[0], messages: messages.map(publicEmail), limit, offset }, { headers });
  } catch (error) { return mailErrorResponse(error); }
}

export async function PATCH(request: Request, context: Context) {
  try {
    const user = await owner();
    const requested = id((await context.params).id);
    const input = await readMailJson(request);
    const action = input.action;
    if (!['pin','priority','read','star','folder','ack','read-through','unread-from'].includes(String(action))) throw new MailError('Invalid action');
    if ((action === 'pin' || action === 'priority' || action === 'read' || action === 'star') && typeof input.value !== 'boolean') throw new MailError('Boolean value required');
    if (action === 'folder' && !['trash','archived','restore-trash','restore-archived'].includes(String(input.value))) throw new MailError('Invalid folder operation');
    if ((action === 'read-through' || action === 'unread-from') && !uuid(input.message_id)) throw new MailError('Invalid boundary message');
    if (action === 'star' && input.message_id !== undefined && !uuid(input.message_id)) throw new MailError('Invalid message ID');
    if (action === 'ack' && (!Array.isArray(input.ids) || input.ids.length < 1 || input.ids.length > 100 || !input.ids.every(uuid) || new Set(input.ids).size !== input.ids.length)) throw new MailError('Invalid loaded IDs');
    const result = await retryTransaction(async () => {
      const queries = [sql`SELECT public.mail_lock(${user}::uuid)`,
        sql`SELECT public.mail_resolve_conversation(${user}::uuid,${requested}::uuid) AS id`];
      // The resolver is evaluated inside the locked transaction; mutations reference its result in SQL.

      if (action === 'pin') queries.push(sql`UPDATE public.conversations SET is_pinned = ${input.value as boolean},updated_at = now()
        WHERE user_id = ${user}::uuid AND id = public.mail_resolve_conversation(${user}::uuid,${requested}::uuid) RETURNING id`);
      if (action === 'priority') queries.push(sql`UPDATE public.conversations SET is_priority = ${input.value as boolean},updated_at = now()
        WHERE user_id = ${user}::uuid AND id = public.mail_resolve_conversation(${user}::uuid,${requested}::uuid) RETURNING id`);
      if (action === 'read') queries.push(sql`UPDATE public.emails SET is_read = ${input.value as boolean}
        WHERE user_id = ${user}::uuid AND conversation_id = public.mail_resolve_conversation(${user}::uuid,${requested}::uuid) RETURNING id`);
      if (action === 'star' && input.message_id !== undefined) queries.push(sql`UPDATE public.emails SET is_starred = ${input.value as boolean}
        WHERE user_id = ${user}::uuid AND conversation_id = public.mail_resolve_conversation(${user}::uuid,${requested}::uuid)
          AND id = ${input.message_id as string}::uuid RETURNING id`);
      if (action === 'star' && input.message_id === undefined && input.value === true) queries.push(sql`WITH target AS (
        SELECT id FROM public.emails WHERE user_id = ${user}::uuid
          AND conversation_id = public.mail_resolve_conversation(${user}::uuid,${requested}::uuid)
        ORDER BY coalesce(original_date,received_at,sent_at) DESC,coalesce(received_at,sent_at) DESC,id DESC LIMIT 1
      ) UPDATE public.emails SET is_starred = true
        WHERE user_id = ${user}::uuid AND id IN (SELECT id FROM target)
          AND NOT EXISTS (SELECT 1 FROM public.emails WHERE user_id = ${user}::uuid
            AND conversation_id = public.mail_resolve_conversation(${user}::uuid,${requested}::uuid) AND is_starred)
        RETURNING id`);
      if (action === 'star' && input.message_id === undefined && input.value === false) queries.push(sql`UPDATE public.emails SET is_starred = false
        WHERE user_id = ${user}::uuid AND conversation_id = public.mail_resolve_conversation(${user}::uuid,${requested}::uuid)
          AND is_starred RETURNING id`);
      if (action === 'folder') {
        const operation = String(input.value);
        const source = operation === 'restore-trash' ? 'trash' : 'archived';
        const destination = operation.startsWith('restore-') ? 'inbox' : operation;
        queries.push(sql`UPDATE public.emails SET folder = ${destination}
          WHERE user_id = ${user}::uuid AND conversation_id = public.mail_resolve_conversation(${user}::uuid,${requested}::uuid)
          AND (${operation} NOT IN ('restore-trash','restore-archived') OR folder = ${source}) RETURNING id`);
      }
      if (action === 'ack') {
        const ids = input.ids as string[];
        queries.push(sql`WITH supplied AS (SELECT unnest(${ids}::uuid[]) AS id), valid AS (
          SELECT e.id FROM public.emails e JOIN supplied s ON s.id = e.id
          WHERE e.user_id = ${user}::uuid AND e.conversation_id = public.mail_resolve_conversation(${user}::uuid,${requested}::uuid)
        ) UPDATE public.emails e SET is_read = true WHERE e.user_id = ${user}::uuid AND e.id IN (SELECT id FROM valid)
          AND (SELECT count(*) FROM valid) = ${ids.length} RETURNING e.id`);
      }
      if (action === 'read-through' || action === 'unread-from') {
        const boundary = input.message_id as string;
        const read = action === 'read-through';
        queries.push(sql`WITH anchor AS (
          SELECT coalesce(original_date,received_at,sent_at) AS display_at,
            coalesce(received_at,sent_at) AS activity_at,id FROM public.emails
          WHERE user_id = ${user}::uuid AND conversation_id = public.mail_resolve_conversation(${user}::uuid,${requested}::uuid)
            AND id = ${boundary}::uuid
        ) UPDATE public.emails e SET is_read = ${read} FROM anchor a
          WHERE e.user_id = ${user}::uuid AND e.conversation_id = public.mail_resolve_conversation(${user}::uuid,${requested}::uuid)
          AND (CASE WHEN ${read} THEN
            (coalesce(e.original_date,e.received_at,e.sent_at),coalesce(e.received_at,e.sent_at),e.id) <= (a.display_at,a.activity_at,a.id)
          ELSE (coalesce(e.original_date,e.received_at,e.sent_at),coalesce(e.received_at,e.sent_at),e.id) >= (a.display_at,a.activity_at,a.id) END)
          RETURNING e.id`);
      }
      return sql.transaction(queries);
    });
    const target = result[1][0]?.id;
    if (!target) throw new MailError('Conversation not found', 404);
    if (action === 'ack' && result[2].length === 0) {
      // An already-read valid batch may still return rows; zero means invalid membership.
      throw new MailError('Loaded IDs do not belong to this conversation', 409);
    }
    if ((action === 'read-through' || action === 'unread-from') && result[2].length === 0) throw new MailError('Boundary message not found', 404);
    if (action === 'star' && input.message_id !== undefined && result[2].length === 0) throw new MailError('Message not found', 404);
    return Response.json({ success: true, canonical_id: target, affected: result[2].length }, { headers });
  } catch (error) { return mailErrorResponse(error); }
}
