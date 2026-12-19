import { timingSafeEqual } from 'node:crypto';
import { attachmentErrorResponse, cleanupAttachments } from '@/lib/mail/attachments';
import { expirePreparedSends } from '@/lib/mail/service';

export const runtime = 'nodejs';
export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  const actual = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from(`Bearer ${secret || ''}`);
  if (!secret || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    await expirePreparedSends();
    const result = await cleanupAttachments();
    return Response.json(result, { status: result.failed ? 503 : 200, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return attachmentErrorResponse(error); }
}
export const GET = POST;
