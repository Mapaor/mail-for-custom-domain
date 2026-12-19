import type { SendEmailRequest } from './types';

const SMTP2GO_API_URL = 'https://api.smtp2go.com/v3/email/send';
const MAX_PAYLOAD_BYTES = 35_000_000;

export interface SMTP2GOResult {
  status: 'accepted' | 'partially-accepted' | 'rejected' | 'submission-unknown';
  providerId?: string;
  /** Provider email counts, not recipient counts; one email may have many recipients. */
  accepted: number;
  failed: number;
  failures: unknown[];
  reason?: string;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

/** One submission only. Neither Message-ID nor request_id is an idempotency key. */
export async function sendEmailViaSMTP2GO(email: SendEmailRequest): Promise<SMTP2GOResult> {
  const reject = (reason: string): SMTP2GOResult => ({ status: 'rejected', accepted: 0, failed: 0, failures: [], reason });
  const unknown = (reason: string): SMTP2GOResult => ({ status: 'submission-unknown', accepted: 0, failed: 0, failures: [], reason });
  const apiKey = process.env.SMTP2GO_API_KEY;
  if (!apiKey) return reject('provider-not-configured');
  const to = Array.isArray(email.to) ? email.to : [email.to];
  const sender = email.from || `default@${process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com'}`;
  const lists = [to, email.cc ?? [], email.bcc ?? []];
  if (!to.length || lists.some(list => !Array.isArray(list) || list.length > 100 ||
      list.some(v => typeof v !== 'string' || !v.trim() || /[\r\n\x00]/.test(v))) ||
      typeof email.subject !== 'string' || /[\r\n\x00]/.test(email.subject) || /[\r\n\x00]/.test(sender) ||
      (email.body !== undefined && typeof email.body !== 'string') ||
      (email.html_body !== undefined && typeof email.html_body !== 'string') ||
      (!email.body && !email.html_body)) return reject('invalid-message');
  const customHeaders: Array<{ header: string; value: string }> = [];
  for (const [header, value] of [['Message-ID', email.message_id], ['In-Reply-To', email.in_reply_to], ['References', email.references]]) {
    if (value === undefined) continue;
    if (typeof value !== 'string' || /[\r\n\x00]/.test(value)) return reject('invalid-thread-header');
    customHeaders.push({ header: header!, value });
  }
  if (email.attachments !== undefined && (!Array.isArray(email.attachments) || email.attachments.some(a =>
    !a || typeof a.filename !== 'string' || typeof a.mimetype !== 'string' || typeof a.fileblob !== 'string' ||
    a.fileblob.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(a.fileblob) ||
        Buffer.from(a.fileblob, 'base64').toString('base64') !== a.fileblob))) return reject('invalid-attachments');

  // Bound the entire UTF-8 JSON, not just raw attachment bytes. The hard ceiling
  // leaves headroom below the provider's 50 MB MIME/message limit.
  const body = JSON.stringify({
    sender, to, cc: email.cc, bcc: email.bcc, subject: email.subject,
    fastaccept: false,
    text_body: email.body, html_body: email.html_body,
    ...(customHeaders.length ? { custom_headers: customHeaders } : {}),
    attachments: email.attachments,
  });
  if (Buffer.byteLength(body, 'utf8') > MAX_PAYLOAD_BYTES) return reject('payload-too-large');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const response = await fetch(SMTP2GO_API_URL, {
      method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'X-Smtp2go-Api-Key': apiKey, accept: 'application/json' },
      body, signal: controller.signal,
    });
    const parsed: unknown = await response.json();
    const data = object(object(parsed)?.data);
    if (!data) return unknown('invalid-provider-response');
    const accepted = data.succeeded;
    const failed = data.failed;
    const failures = Array.isArray(data.failures) ? data.failures : [];
    const providerId = typeof data.email_id === 'string' && data.email_id ? data.email_id : undefined;
    const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
    // /email/send counts emails, not recipients. A positive count proves
    // acceptance even if optional diagnostics are absent or HTTP status conflicts.
    if (count(accepted) && accepted > 0) {
      const failedCount = count(failed) ? failed : 0;
      return {
        status: failedCount > 0 ? 'partially-accepted' : 'accepted',
        accepted, failed: failedCount, failures, providerId,
        ...(failed !== undefined && !count(failed) ? { reason: 'invalid-provider-failure-count' } : {}),
      };
    }
    // SMTP2GO documents HTTP 400 with data.error/error_code as a failed request.
    // Other HTTP failures can be gateways failing after upstream acceptance.
    if (response.status === 400 && typeof data.error === 'string' && typeof data.error_code === 'string' &&
        (accepted === undefined || accepted === 0) && !providerId) {
      return { ...reject('provider-rejected-request'), failures };
    }
    if (response.ok && accepted === 0 && count(failed) && failed > 0) {
      return { status: 'rejected', accepted: 0, failed, failures, providerId, reason: 'provider-rejected-email' };
    }
    return { ...unknown('unconfirmed-provider-result'), failures, providerId };
  } catch {
    // Never expose provider errors, credentials, recipient lists, or message content.
    return unknown(controller.signal.aborted ? 'provider-timeout' : 'provider-network-or-response-error');
  } finally {
    clearTimeout(timer);
  }
}
