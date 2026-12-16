import { SendEmailRequest } from './types';

const SMTP2GO_API_URL = 'https://api.smtp2go.com/v3/email/send';
const APEX_DOMAIN = process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com';

export async function sendEmailViaSMTP2GO(email: SendEmailRequest) {
  const apiKey = process.env.SMTP2GO_API_KEY;
  const defaultSenderEmail = `default@${APEX_DOMAIN}`;
  const senderEmail = email.from || defaultSenderEmail; // Use provided sender or default

  if (!apiKey) {
    throw new Error('SMTP2GO_API_KEY is not configured');
  }

  // Ensure 'to' is always an array
  const recipients = Array.isArray(email.to) ? email.to : [email.to];

  const payload: {
    to: string[];
    cc?: string[];
    bcc?: string[];
    sender: string;
    subject: string;
    text_body: string;
    html_body: string;
    custom_headers?: Array<{ header: string; value: string }>;
    attachments?: SendEmailRequest['attachments'];
  } = {
    to: recipients,
    sender: senderEmail,
    subject: email.subject,
    text_body: '',
    html_body: '',
  };

  if (email.cc?.length) {
    payload.cc = email.cc;
  }
  if (email.bcc?.length) {
    payload.bcc = email.bcc;
  }

  if (email.attachments?.length) {
    payload.attachments = email.attachments;
  }

  // Add reply headers if provided
  if (email.in_reply_to || email.references) {
    payload.custom_headers = [];
    
    if (email.in_reply_to) {
      payload.custom_headers.push({
        header: 'In-Reply-To',
        value: email.in_reply_to
      });
    }
    
    if (email.references) {
      payload.custom_headers.push({
        header: 'References',
        value: email.references
      });
    }
  }

  // Handle different scenarios:
  // 1. If both body and html_body provided, use both
  // 2. If only body provided, use it for text and convert to HTML
  // 3. If only html_body provided, use it for HTML and strip tags for text
  
  if (email.body) {
    payload.text_body = email.body;
    payload.html_body = email.html_body || email.body.replace(/\n/g, '<br>');
  } else if (email.html_body) {
    payload.html_body = email.html_body;
    // Strip HTML tags for plain text version
    payload.text_body = email.html_body.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ');
  }

  const response = await fetch(SMTP2GO_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Smtp2go-Api-Key': apiKey,
      accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const data = await response.json().catch(() => null) as {
    message?: string;
    data?: {
      error?: string;
      failed?: number;
      failures?: unknown[];
    };
  } | null;

  if (!response.ok) {
    throw new Error(
      `SMTP2GO API error: ${data?.data?.error || data?.message || response.statusText}`
    );
  }

  const failures = Array.isArray(data?.data?.failures) ? data.data.failures : [];
  const failedCount = Number(data?.data?.failed) || 0;
  if (!data?.data || failedCount > 0 || failures.length > 0) {
    const failureDetails = failures
      .map((failure) => {
        if (typeof failure === 'string') return failure;
        if (failure && typeof failure === 'object') {
          const record = failure as { error?: unknown; message?: unknown };
          if (typeof record.error === 'string') return record.error;
          if (typeof record.message === 'string') return record.message;
        }
        return null;
      })
      .filter((failure): failure is string => Boolean(failure));

    throw new Error(
      failureDetails.join('; ') ||
        `SMTP2GO did not accept the email (${failedCount || failures.length} failed)`
    );
  }

  return data;
}
