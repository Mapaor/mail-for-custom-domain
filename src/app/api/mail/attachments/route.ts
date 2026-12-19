import { auth } from '@/lib/auth/server';
import { attachmentErrorResponse, readAttachmentRequest, reserveAttachment } from '@/lib/mail/attachments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Reserve a path, then use upload(pathname, file, { access: 'private',
// handleUploadUrl: '/api/mail/attachments/upload', clientPayload: JSON.stringify({ id }) }).
export async function POST(request: Request) {
  try {
    const { data: session, error } = await auth.getSession();
    if (error || !session?.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const body = await readAttachmentRequest(request);
    const attachment = await reserveAttachment(session.user.id, {
      filename: body.filename as string, contentType: body.contentType as string,
      size: body.size as number, checksum: body.checksum as string,
    });
    return Response.json({ attachment }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return attachmentErrorResponse(error); }
}
