export interface MailAddress { address: string; name?: string }

export interface SendAttempt {
  id: string;
  status: string;
  email_id?: string | null;
  source_id?: string | null;
  created_at?: string;
  updated_at?: string;
  subject?: string;
}

export interface CoreSendRequest {
  attempt_id: string;
  action: 'new' | 'reply' | 'reply-all';
  source_id?: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body?: string;
  html_body?: string;
  attachment_ids: string[];
  resend_of?: string;
  confirm_duplicate_risk?: true;
}

export interface Email {
  id: string;
  conversation_id?: string | null;
  original_date?: string | null;
  recipients?: { from: MailAddress[]; to: MailAddress[]; cc: MailAddress[]; bcc: MailAddress[] };
  from_email: string;
  to_email: string;
  cc_email?: string | null;
  bcc_email?: string | null;
  subject: string;
  body: string;
  html_body?: string;
  html_display_mode?: 'normal' | 'designed';
  received_at?: string;
  sent_at?: string;
  created_at: string;
  is_read: boolean;
  is_starred: boolean;
  is_pinned: boolean;
  folder?: 'inbox' | 'trash' | 'archived';
  type: 'incoming' | 'outgoing';
  message_id?: string;
  in_reply_to?: string;
  references?: string;
  attachments?: Array<{
    id?: string;
    filename: string;
    content_type: string;
    size: number;
  }>;
  metadata?: {
    raw_webhook?: unknown;
    received_timestamp?: string;
  };
}

export interface SendEmailRequest {
  to: string | string[]; // Support single email or array of emails
  cc?: string[];
  bcc?: string[];
  subject: string;
  body?: string; // Optional - required if html_body is not provided
  html_body?: string; // Optional - required if body is not provided
  from?: string; // Optional sender email
  message_id?: string; // RFC Message-ID to use for the sent message
  in_reply_to?: string; // Message-ID of the email being replied to
  references?: string; // Space-separated list of message IDs in the thread
  attachments?: Array<{
    filename: string;
    fileblob: string;
    mimetype: string;
  }>;
}
