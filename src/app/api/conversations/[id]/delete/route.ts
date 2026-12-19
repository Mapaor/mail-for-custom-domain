import { MailError, mailErrorResponse, readMailJson, retryTransaction, uuid } from '@/lib/mail/service';
import { headers, id, owner, sql } from '../../_shared';

export const dynamic = 'force-dynamic';
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await owner();
    const requested = id((await params).id);
    const input = await readMailJson(request);
    if (input.confirm !== true || !Array.isArray(input.trash_ids) || input.trash_ids.length < 1 ||
      !input.trash_ids.every(uuid) || new Set((input.trash_ids as string[]).map(value => value.toLowerCase())).size !== input.trash_ids.length)
      throw new MailError('Explicit Trash message ID confirmation required');
    const expected = input.trash_ids as string[];
    const results = await retryTransaction(() => sql.transaction([
      sql`SELECT public.mail_lock(${user}::uuid)`,
      sql`WITH snapshot AS MATERIALIZED (
        SELECT coalesce(array_agg(e.id ORDER BY e.id), ARRAY[]::uuid[]) AS ids FROM public.emails e
        WHERE e.user_id = ${user}::uuid AND e.conversation_id = public.mail_resolve_conversation(${user}::uuid,${requested}::uuid)
          AND e.folder = 'trash'
      ), deleted AS MATERIALIZED (
        SELECT public.mail_delete_message(${user}::uuid, item.id) AS result
        FROM snapshot s CROSS JOIN LATERAL unnest(CASE WHEN s.ids = ARRAY(SELECT supplied.id FROM unnest(${expected}::uuid[]) AS supplied(id) ORDER BY supplied.id)
          THEN s.ids ELSE ARRAY[]::uuid[] END) AS item(id)
      ), outcome AS (
        SELECT count(*)::int AS deleted_count, coalesce(bool_and(result->>'deleted' = 'true'), false) AS all_deleted FROM deleted
      ) SELECT cardinality(snapshot.ids) AS trash_count, outcome.deleted_count,
        1 / CASE WHEN outcome.deleted_count = 0 OR outcome.all_deleted THEN 1 ELSE 0 END AS verified
        FROM snapshot CROSS JOIN outcome`,
    ]));
    const count = results[1][0].trash_count as number | null;
    if (!count) throw new MailError('No trashed messages found', 404);
    if (count !== expected.length || results[1][0].deleted_count !== expected.length)
      throw new MailError('Trash messages changed; refresh confirmation', 409);
    return Response.json({ success: true, deleted_count: results[1][0].deleted_count }, { headers });
  } catch (error) { return mailErrorResponse(error); }
}
