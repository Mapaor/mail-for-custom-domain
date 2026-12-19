import { auth } from '@/lib/auth/server';
import { AttachmentError, attachmentErrorResponse, downloadEmailAttachment } from '@/lib/mail/attachments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { data: session, error } = await auth.getSession();
    if (error || !session?.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const { id } = await params;
    const url = new URL(request.url);
    const emailId = url.searchParams.get('emailId');
    if (!emailId) throw new AttachmentError('emailId is required');
    return await downloadEmailAttachment(session.user.id, emailId, { id }, url.searchParams.get('inline') === '1');
  } catch (error) { return attachmentErrorResponse(error); }
}
