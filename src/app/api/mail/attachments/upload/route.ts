import { auth } from '@/lib/auth/server';
import { AttachmentError, attachmentErrorResponse, authorizeClientUpload, completeAttachment, readAttachmentRequest } from '@/lib/mail/attachments';
import type { HandleUploadBody } from '@vercel/blob/client';
import { getEmailAttachmentPolicy } from '@/lib/mail/attachment-policy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = await readAttachmentRequest(request);
    if (!['blob.generate-client-token', 'blob.upload-completed'].includes(body.type as string)) {
      throw new AttachmentError('Invalid upload request');
    }
    const { handleUpload } = await import('@vercel/blob/client');
    const result = await handleUpload({
      request, body: body as unknown as HandleUploadBody,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        getEmailAttachmentPolicy(); // No new client tokens while the selected pipeline is incomplete.
        const { data: session, error } = await auth.getSession();
        if (error || !session?.user) throw new AttachmentError('Unauthorized', 401);

        let id: string;
        try { id = JSON.parse(clientPayload || '{}').id; }
        catch { throw new AttachmentError('Invalid upload payload'); }
        const row = await authorizeClientUpload(session.user.id, id, pathname);
        if (row.storage_method !== 'vercel-blob') throw new AttachmentError('Unsupported upload provider', 409);
        return {
          addRandomSuffix: false, allowOverwrite: false,
          allowedContentTypes: [row.content_type], maximumSizeInBytes: Number(row.size),
          validUntil: Date.now() + 5 * 60 * 1000,
          tokenPayload: JSON.stringify({ owner: session.user.id, id: row.id, pathname: row.path }),
        };
      },
      // The SDK authenticates this callback; it does not carry a browser session.
      onUploadCompleted: async ({ blob, tokenPayload }) => {
        if (!tokenPayload) throw new AttachmentError('Missing upload payload');
        const { owner, id, pathname } = JSON.parse(tokenPayload);
        if (blob.pathname !== pathname) throw new AttachmentError('Upload path mismatch');
        // Use the reserved path, never a callback/client-supplied fetch URL.
        await completeAttachment(owner, id);
      },
    });
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return attachmentErrorResponse(error); }
}
