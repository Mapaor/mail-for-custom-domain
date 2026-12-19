import { auth } from '@/lib/auth/server';
import { attachmentErrorResponse, completeAttachment } from '@/lib/mail/attachments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Allows immediate completion/retry without waiting for the signed Blob callback.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { data: session, error } = await auth.getSession();
    if (error || !session?.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const { id } = await params;
    return Response.json({ attachment: await completeAttachment(session.user.id, id) }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) { return attachmentErrorResponse(error); }
}
