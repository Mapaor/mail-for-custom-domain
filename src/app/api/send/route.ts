import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { sendEmailViaSMTP2GO } from '@/lib/smtp2go';
import { auth, getAuthToken } from '@/lib/auth/server';
import { createAuthedClient } from '@/lib/neon/client';
import {
  MAX_MESSAGE_BODY_WITH_ATTACHMENTS_BYTES,
  validateEmailAttachments,
} from '@/lib/email-attachments';

export const runtime = 'nodejs';

function safeAttachmentFilename(filename: string, index: number): string {
  return filename
    .replace(/[\u0000-\u001f\u007f/\\]/g, '_')
    .slice(0, 255) || `attachment-${index + 1}`;
}

function safeMimeType(mimeType: string): string {
  const normalized = mimeType.split(';', 1)[0].trim();
  return /^[a-z\d!#$&^_.+-]+\/[a-z\d!#$&^_.+-]+$/i.test(normalized)
    ? normalized
    : 'application/octet-stream';
}

export async function POST(request: NextRequest) {
  try {
    // Check environment variables
    const neonAuthUrl = process.env.NEON_AUTH_BASE_URL;
    const neonDataApiUrl = process.env.NEON_DATA_API_URL;

    if (!neonAuthUrl || !neonDataApiUrl) {
      console.error('Missing Neon environment variables');
      return NextResponse.json(
        { 
          error: 'Server configuration error',
          details: 'Neon credentials not configured',
          has_auth_url: !!neonAuthUrl,
          has_data_api_url: !!neonDataApiUrl
        },
        { status: 500 }
      );
    }

    // Get authenticated user
    const { data: session, error: authError } = await auth.getSession();

    if (authError) {
      console.error('Auth error:', authError);
      return NextResponse.json(
        { error: 'Authentication error', details: authError.message },
        { status: 401 }
      );
    }

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { data: tokenData, error: tokenError } = await getAuthToken();

    if (typeof tokenData?.token !== 'string' || tokenError) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const dbClient = createAuthedClient(tokenData.token);

    console.log('User authenticated:', session.user.id, session.user.email);

    // Get user's profile to determine sender email
    const { data: profile, error: profileError } = await dbClient
      .from('profiles')
      .select('email')
      .eq('id', session.user.id)
      .single();

    if (profileError) {
      console.error('Profile query error:', {
        code: profileError.code,
        message: profileError.message,
        details: profileError.details,
        hint: profileError.hint,
        user_id: session.user.id
      });
      return NextResponse.json(
        { 
          error: 'Failed to load user profile',
          details: profileError.message,
          code: profileError.code,
          user_id: session.user.id
        },
        { status: 500 }
      );
    }

    if (!profile) {
      console.error('Profile not found for user:', session.user.id);
      return NextResponse.json(
        { 
          error: 'User profile not found',
          details: 'No profile exists for this user in the database',
          user_id: session.user.id
        },
        { status: 404 }
      );
    }

    console.log('Profile found:', profile.email);

    let requestBody: Record<string, unknown>;
    let uploadedFiles: File[] = [];

    if (request.headers.get('content-type')?.includes('multipart/form-data')) {
      const formData = await request.formData();
      const getString = (key: string) => {
        const value = formData.get(key);
        return typeof value === 'string' ? value : undefined;
      };
      const fileParts = formData.getAll('attachments');

      if (fileParts.some((part) => typeof part === 'string')) {
        return NextResponse.json({ error: 'Invalid attachment upload' }, { status: 400 });
      }

      uploadedFiles = fileParts as File[];
      requestBody = {
        to: getString('to'),
        cc: getString('cc'),
        bcc: getString('bcc'),
        subject: getString('subject'),
        body: getString('body'),
        html_body: getString('html_body'),
        in_reply_to: getString('in_reply_to'),
        references: getString('references'),
      };
    } else {
      const parsedBody: unknown = await request.json();
      if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
        return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
      }
      requestBody = parsedBody as Record<string, unknown>;
    }

    const to = requestBody.to;
    const cc = requestBody.cc;
    const bcc = requestBody.bcc;
    const subject = typeof requestBody.subject === 'string' ? requestBody.subject : '';
    const emailBody = typeof requestBody.body === 'string' ? requestBody.body : '';
    const html_body = typeof requestBody.html_body === 'string' ? requestBody.html_body : '';
    const in_reply_to = typeof requestBody.in_reply_to === 'string' ? requestBody.in_reply_to : undefined;
    const references = typeof requestBody.references === 'string' ? requestBody.references : undefined;
    const isRecipientInput = (value: unknown) => value === undefined || typeof value === 'string' ||
      (Array.isArray(value) && value.every((recipient) => typeof recipient === 'string'));
    const validTo = typeof to === 'string' ||
      (Array.isArray(to) && to.every((recipient) => typeof recipient === 'string'));

    // Validate required fields - need either body or html_body
    if (!validTo || !isRecipientInput(cc) || !isRecipientInput(bcc) || !subject || (!emailBody && !html_body)) {
      return NextResponse.json(
        { error: 'Missing required fields: to, subject, and (body or html_body)' },
        { status: 400 }
      );
    }

    const attachmentError = validateEmailAttachments(uploadedFiles);
    if (attachmentError === 'too-many') {
      return NextResponse.json(
        { error: 'Too many attachments', code: 'TOO_MANY_ATTACHMENTS' },
        { status: 400 }
      );
    }
    if (attachmentError === 'too-large') {
      return NextResponse.json(
        { error: 'Attachments exceed the combined size limit', code: 'ATTACHMENTS_TOO_LARGE' },
        { status: 413 }
      );
    }
    const messageBody = html_body || emailBody;
    if (
      uploadedFiles.length > 0 &&
      new TextEncoder().encode(messageBody).byteLength > MAX_MESSAGE_BODY_WITH_ATTACHMENTS_BYTES
    ) {
      return NextResponse.json(
        { error: 'Message body is too large when sending attachments', code: 'MESSAGE_TOO_LARGE' },
        { status: 413 }
      );
    }

    // Parse recipients from compose fields or JSON arrays.
    const parseRecipients = (value: string | string[] | undefined) =>
      (Array.isArray(value) ? value : value?.split(/[,;]/) ?? [])
        .map((email) => email.trim())
        .filter((email) => email.length > 0);
    const parsedRecipients = parseRecipients(to as string | string[]);
    const parsedCc = parseRecipients(cc as string | string[] | undefined);
    const parsedBcc = parseRecipients(bcc as string | string[] | undefined);
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const invalidEmails = [...parsedRecipients, ...parsedCc, ...parsedBcc]
      .filter((email) => !emailRegex.test(email));

    if (parsedRecipients.length === 0 || invalidEmails.length > 0) {
      return NextResponse.json(
        { error: 'Invalid email address(es)', details: invalidEmails.join(', ') },
        { status: 400 }
      );
    }

    const recipients: string | string[] =
      parsedRecipients.length > 1 ? parsedRecipients : parsedRecipients[0];

    const attachmentMetadata = uploadedFiles.map((file, index) => ({
      filename: safeAttachmentFilename(file.name, index),
      content_type: safeMimeType(file.type),
      size: file.size,
    }));
    const smtpAttachments = await Promise.all(uploadedFiles.map(async (file, index) => ({
      filename: attachmentMetadata[index].filename,
      mimetype: attachmentMetadata[index].content_type,
      fileblob: Buffer.from(await file.arrayBuffer()).toString('base64'),
    })));

    const senderDomain = profile.email.split('@').at(-1)?.toLowerCase();
    const messageIdDomain = senderDomain && /^[a-z0-9.-]+$/.test(senderDomain)
      ? senderDomain
      : (process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com').toLowerCase();
    const messageId = `<${randomUUID()}@${messageIdDomain}>`;

    // Send email via SMTP2GO using user's email as sender
    const emailPayload: {
      to: string | string[];
      cc?: string[];
      bcc?: string[];
      subject: string;
      body?: string;
      html_body?: string;
      from: string;
      message_id: string;
      in_reply_to?: string;
      references?: string;
      attachments?: Array<{ filename: string; mimetype: string; fileblob: string }>;
    } = {
      to: recipients,
      subject,
      from: profile.email,
      message_id: messageId,
    };

    if (parsedCc.length > 0) {
      emailPayload.cc = parsedCc;
    }
    if (parsedBcc.length > 0) {
      emailPayload.bcc = parsedBcc;
    }

    // Include either body or html_body based on what was provided
    if (html_body) {
      emailPayload.html_body = html_body;
    } else if (emailBody) {
      emailPayload.body = emailBody;
    }

    // Include reply headers if this is a reply
    if (in_reply_to) {
      emailPayload.in_reply_to = in_reply_to;
    }
    if (references) {
      emailPayload.references = references;
    }
    if (smtpAttachments.length > 0) {
      emailPayload.attachments = smtpAttachments;
    }

    const smtp2goResponse = await sendEmailViaSMTP2GO(emailPayload);

    // Store the sent email in Supabase
    const emailRecord: {
      user_id: string;
      from_email: string;
      to_email: string;
      cc_email?: string;
      bcc_email?: string;
      subject: string;
      body: string;
      html_body: string;
      sent_at: string;
      type: string;
      is_read: boolean;
      message_id: string;
      in_reply_to?: string;
      references?: string;
      attachments: Array<{ filename: string; content_type: string; size: number }>;
    } = {
      user_id: session.user.id,
      from_email: profile.email,
      to_email: Array.isArray(recipients) ? recipients.join(', ') : recipients,
      ...(parsedCc.length > 0 ? { cc_email: parsedCc.join(', ') } : {}),
      ...(parsedBcc.length > 0 ? { bcc_email: parsedBcc.join(', ') } : {}),
      subject: subject,
      body: emailBody || html_body || '', // Store whichever was provided
      html_body: html_body,
      sent_at: new Date().toISOString(),
      type: 'outgoing',
      message_id: messageId,
      is_read: true, // Sent emails are considered "read"
      attachments: attachmentMetadata,
    };

    // Include reply headers in the stored email if present
    if (in_reply_to) {
      emailRecord.in_reply_to = in_reply_to;
    }
    if (references) {
      emailRecord.references = references;
    }

    const { data, error } = await dbClient
      .from('emails')
      .insert(emailRecord)
      .select()
      .single();

    if (error) {
      console.error('Neon error:', error);
      // Email was sent but not stored - log this
      return NextResponse.json(
        { 
          success: true, 
          warning: 'Email sent but not stored in database',
          smtp2go_response: smtp2goResponse 
        },
        { status: 200 }
      );
    }

    return NextResponse.json(
      { 
        success: true, 
        email_id: data.id,
        smtp2go_response: smtp2goResponse 
      },
      { status: 200 }
    );
  } catch (error) {
    console.error('Send email error:', error);
    return NextResponse.json(
      { error: 'Failed to send email', details: (error as Error).message },
      { status: 500 }
    );
  }
}
