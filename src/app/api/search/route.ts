import { MailError, mailErrorResponse } from '@/lib/mail/service';
import { headers, owner, page, sql } from '../conversations/_shared';

export const dynamic = 'force-dynamic';

type SearchRow = {
  id: string;
  preview: { id: string; folder: string; type: string };
  [key: string]: unknown;
};

export async function GET(request: Request) {
  try {
    const user = await owner();
    const params = new URL(request.url).searchParams;
    const q = (params.get('q') ?? '').trim();
    if (q.length > 200) throw new MailError('Search query too long');
    const { limit, offset } = page(params);
    if (!q) return Response.json({ success: true, conversations: [], total: 0, limit, offset }, { headers });

    // Treat LIKE metacharacters as literal characters, not as user-supplied wildcards.
    const pattern = `%${q.replace(/[!%_]/g, '!$&')}%`;
    const rows = await sql`WITH members AS (
      SELECT e.id,e.conversation_id,e.from_email,e.to_email,e.cc_email,e.bcc_email,
        e.subject,left(coalesce(e.body,''),240) AS body,e.recipients,e.folder,e.type,
        e.received_at,e.sent_at,e.original_date,e.is_read,e.is_starred,
        coalesce(e.received_at,e.sent_at) AS activity_at,
        coalesce(e.original_date,e.received_at,e.sent_at) AS display_at,
        (e.to_email ILIKE ${pattern} ESCAPE '!' OR e.cc_email ILIKE ${pattern} ESCAPE '!'
          OR e.bcc_email ILIKE ${pattern} ESCAPE '!'
          OR array_to_string(e.envelope_recipients, ',') ILIKE ${pattern} ESCAPE '!'
          OR e.subject ILIKE ${pattern} ESCAPE '!' OR e.body ILIKE ${pattern} ESCAPE '!') AS is_match
      FROM public.emails e WHERE e.user_id = ${user}::uuid
    ), grouped AS (
      SELECT c.id,c.is_pinned,c.is_priority,bool_or(m.is_starred) AS is_starred,
        count(m.id)::int AS message_count,
        count(m.id) FILTER (WHERE NOT m.is_read)::int AS unread_count,
        count(m.id) FILTER (WHERE m.folder = 'inbox' AND m.type = 'incoming')::int AS inbox_count,
        count(m.id) FILTER (WHERE m.folder = 'inbox' AND m.type = 'outgoing')::int AS sent_count,
        count(m.id) FILTER (WHERE m.folder = 'trash')::int AS trash_count,
        count(m.id) FILTER (WHERE m.folder = 'archived')::int AS archived_count,
        count(m.id) FILTER (WHERE m.is_match)::int AS match_count,
        max(m.activity_at) FILTER (WHERE m.is_match) AS activity_at
      FROM public.conversations c JOIN members m ON m.conversation_id = c.id
      WHERE c.user_id = ${user}::uuid GROUP BY c.id,c.is_pinned,c.is_priority
    ), paged AS (
      SELECT * FROM grouped WHERE match_count > 0
      ORDER BY activity_at DESC,id DESC LIMIT ${limit} OFFSET ${offset}
    ) SELECT p.*,subject.subject,preview.email AS preview FROM paged p
      CROSS JOIN LATERAL (SELECT coalesce(nullif(m.subject,''),'(No Subject)') AS subject
        FROM members m WHERE m.conversation_id = p.id
        ORDER BY m.display_at,m.activity_at,m.id LIMIT 1) subject
      CROSS JOIN LATERAL (SELECT to_jsonb(m) - 'is_match' - 'activity_at' - 'display_at' AS email
        FROM members m WHERE m.conversation_id = p.id AND m.is_match
        ORDER BY m.activity_at DESC,m.id DESC LIMIT 1) preview
      ORDER BY p.activity_at DESC,p.id DESC` as SearchRow[];
    const counts = await sql`SELECT count(DISTINCT e.conversation_id)::int AS total FROM public.emails e
      WHERE e.user_id = ${user}::uuid AND (
        e.to_email ILIKE ${pattern} ESCAPE '!' OR e.cc_email ILIKE ${pattern} ESCAPE '!'
        OR e.bcc_email ILIKE ${pattern} ESCAPE '!'
        OR array_to_string(e.envelope_recipients, ',') ILIKE ${pattern} ESCAPE '!'
        OR e.subject ILIKE ${pattern} ESCAPE '!' OR e.body ILIKE ${pattern} ESCAPE '!')`;
    const conversations = rows.map(row => {
      const folder = row.preview.folder === 'inbox'
        ? row.preview.type === 'outgoing' ? 'sent' : 'inbox'
        : row.preview.folder;
      const search = new URLSearchParams({ conversationId: row.id, emailId: row.preview.id });
      return { ...row, href: `/dashboard/${folder}?${search}` };
    });
    return Response.json({ success: true, conversations, total: counts[0].total, limit, offset }, { headers });
  } catch (error) { return mailErrorResponse(error); }
}
