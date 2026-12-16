import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth/server';
import { sql } from '@/lib/neon/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      return asRecord(JSON.parse(value));
    } catch {
      return {};
    }
  }

  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function encodeFilename(filename: string): string {
  return encodeURIComponent(filename).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ emailId: string; index: string }> }
) {
  try {
    const { data: session, error: authError } = await auth.getSession();

    if (authError || !session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { emailId, index: indexParam } = await params;
    if (
      !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(emailId) ||
      !/^(0|[1-9]\d*)$/.test(indexParam)
    ) {
      return NextResponse.json({ error: 'Attachment not found' }, { status: 404 });
    }

    const attachmentIndex = Number(indexParam);
    if (!Number.isSafeInteger(attachmentIndex)) {
      return NextResponse.json({ error: 'Attachment not found' }, { status: 404 });
    }

    // Include the owner check in the lookup so an email ID cannot be used to
    // download another user's attachment.
    const rows = await sql`
      SELECT metadata
      FROM public.emails
      WHERE id = ${emailId}
        AND user_id = ${session.user.id}
      LIMIT 1
    `;

    if (!rows[0]) {
      return NextResponse.json({ error: 'Attachment not found' }, { status: 404 });
    }

    const metadata = asRecord(rows[0].metadata);
    const webhook = asRecord(metadata.raw_webhook);
    const attachments = webhook.attachments;
    const attachment = Array.isArray(attachments)
      ? asRecord(attachments[attachmentIndex])
      : {};
    const content = asRecord(attachment.content);
    const data = content.data;

    if (
      !Array.isArray(data) ||
      !data.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)
    ) {
      return NextResponse.json({ error: 'Attachment not found' }, { status: 404 });
    }

    const bytes = Uint8Array.from(data as number[]);
    const originalFilename =
      typeof attachment.filename === 'string' && attachment.filename.trim()
        ? attachment.filename.trim()
        : `attachment-${attachmentIndex + 1}`;
    const filename = originalFilename
      .replace(/[\u0000-\u001f\u007f"\\/]/g, '_')
      .slice(0, 255) || `attachment-${attachmentIndex + 1}`;
    const fallbackFilename = filename.replace(/[^\x20-\x7e]/g, '_');
    const suppliedContentType =
      typeof attachment.contentType === 'string'
        ? attachment.contentType.split(';', 1)[0].trim()
        : '';
    const contentType = /^[a-z\d!#$&^_.+-]+\/[a-z\d!#$&^_.+-]+$/i.test(suppliedContentType)
      ? suppliedContentType
      : 'application/octet-stream';

    return new NextResponse(bytes, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(bytes.byteLength),
        'Content-Disposition': `attachment; filename="${fallbackFilename}"; filename*=UTF-8''${encodeFilename(filename)}`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    console.error('Download attachment error:', error);
    return NextResponse.json({ error: 'Failed to download attachment' }, { status: 500 });
  }
}
