import { MailError, mailErrorResponse, publicEmail } from '@/lib/mail/service';
import { headers, owner, page, sql } from './_shared';

export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  try {
    const user = await owner();
    const params = new URL(request.url).searchParams;
    const folder = params.get('folder') ?? 'inbox';
    if (!['inbox', 'sent', 'trash', 'archived', 'starred'].includes(folder)) throw new MailError('Invalid folder');
    const { limit, offset } = page(params);
    const rows = await sql`WITH members AS (
      SELECT e.*,coalesce(e.received_at,e.sent_at) AS activity_at,
        coalesce(e.original_date,e.received_at,e.sent_at) AS display_at
      FROM public.emails e WHERE e.user_id = ${user}::uuid
    ), grouped AS (
      SELECT c.id,c.is_pinned,c.is_priority,bool_or(m.is_starred) AS is_starred,count(m.id)::int AS message_count,
        count(m.id) FILTER (WHERE NOT m.is_read)::int AS unread_count,
        count(m.id) FILTER (WHERE m.folder = 'inbox' AND m.type = 'incoming')::int AS inbox_count,
        count(m.id) FILTER (WHERE m.folder = 'inbox' AND m.type = 'outgoing')::int AS sent_count,
        count(m.id) FILTER (WHERE m.folder = 'trash')::int AS trash_count,
        count(m.id) FILTER (WHERE m.folder = 'archived')::int AS archived_count,
        max(m.activity_at) FILTER (WHERE ${folder} IN ('inbox','sent') OR CASE WHEN ${folder} = 'starred' THEN m.is_starred ELSE m.folder = ${folder} END) AS activity_at
      FROM public.conversations c JOIN members m ON m.conversation_id = c.id
      WHERE c.user_id = ${user}::uuid GROUP BY c.id,c.is_pinned,c.is_priority
    ), eligible AS (
      SELECT * FROM grouped WHERE CASE ${folder}
        WHEN 'inbox' THEN inbox_count > 0 WHEN 'sent' THEN sent_count > 0
        WHEN 'trash' THEN trash_count > 0 WHEN 'archived' THEN archived_count > 0 ELSE EXISTS (
                  SELECT 1 FROM members starred WHERE starred.conversation_id = grouped.id AND starred.is_starred
                ) END
    ), paged AS (
      SELECT * FROM eligible ORDER BY is_pinned DESC,activity_at DESC,id DESC LIMIT ${limit} OFFSET ${offset}
    ) SELECT p.*,subject.subject,preview.email AS preview FROM paged p
      CROSS JOIN LATERAL (SELECT coalesce(nullif(m.subject,''),'(No Subject)') AS subject
        FROM members m WHERE m.conversation_id = p.id ORDER BY m.display_at,m.activity_at,m.id LIMIT 1) subject
      CROSS JOIN LATERAL (SELECT to_jsonb(m) - 'metadata' AS email FROM members m
        WHERE m.conversation_id = p.id AND CASE ${folder}
          WHEN 'inbox' THEN m.folder = 'inbox' AND m.type = 'incoming'
          WHEN 'sent' THEN m.folder = 'inbox' AND m.type = 'outgoing'
          WHEN 'starred' THEN m.is_starred
          ELSE m.folder = ${folder} END
        ORDER BY m.activity_at DESC,m.id DESC LIMIT 1) preview
      ORDER BY p.is_pinned DESC,p.activity_at DESC,p.id DESC`;
    const counts = await sql`SELECT count(*)::int AS total FROM public.conversations c WHERE c.user_id = ${user}::uuid
      AND EXISTS (SELECT 1 FROM public.emails e WHERE e.user_id = c.user_id AND e.conversation_id = c.id
        AND CASE ${folder} WHEN 'inbox' THEN e.folder = 'inbox' AND e.type = 'incoming'
          WHEN 'sent' THEN e.folder = 'inbox' AND e.type = 'outgoing' WHEN 'starred' THEN e.is_starred ELSE e.folder = ${folder} END)`;
    return Response.json({ success: true, conversations: rows.map(row => ({ ...row, preview: publicEmail(row.preview) })), total: counts[0].total, limit, offset }, { headers });
  } catch (error) { return mailErrorResponse(error); }
}
