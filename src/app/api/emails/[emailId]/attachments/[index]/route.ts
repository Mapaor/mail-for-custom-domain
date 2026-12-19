import { auth } from '@/lib/auth/server';
import { AttachmentError, attachmentErrorResponse, downloadEmailAttachment } from '@/lib/mail/attachments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ emailId: string; index: string }> }) {
  try {
    const { data: session, error } = await auth.getSession();
    if (error || !session?.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const { emailId, index } = await params;
    if (!/^(0|[1-9]\d*)$/.test(index) || !Number.isSafeInteger(Number(index))) {
      throw new AttachmentError('Attachment not found', 404);
    }
    return await downloadEmailAttachment(session.user.id, emailId, { index: Number(index) },
      new URL(request.url).searchParams.get('inline') === '1');
  } catch (error) { return attachmentErrorResponse(error); }
}
