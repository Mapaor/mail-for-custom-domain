import { auth } from '@/lib/auth/server';
import { sql } from '@/lib/neon/server';
import { handleIncomingWebhook } from '@/lib/mail/incoming-webhook';
import { mailErrorResponse } from '@/lib/mail/service';
import { webhookUrl } from '@/lib/mail/webhook-endpoints';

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
    const rows = await sql`SELECT e.id,e.from_email,e.to_email,e.envelope_recipients,e.subject,e.received_at,
        p.email AS owner_email, endpoint.token AS webhook_token
      FROM public.emails e LEFT JOIN public.profiles p ON p.id = e.user_id
      LEFT JOIN public.mail_webhook_endpoints endpoint ON endpoint.user_id = e.user_id
      WHERE e.type = 'incoming' ORDER BY e.created_at DESC LIMIT ${limit}`;
    return Response.json({ success: true, count: rows.length, webhooks: rows.map(e => ({ id: e.id, from: e.from_email,
      to: e.to_email, envelope_recipients: e.envelope_recipients, subject: e.subject, owner_email: e.owner_email,
      webhook_endpoint: e.webhook_token ? webhookUrl(String(e.webhook_token)) : null,
      received_at: e.received_at, body_preview: '' })) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) { return mailErrorResponse(error); }
}

export async function POST(request: Request) {
  return handleIncomingWebhook(request, null);
}
