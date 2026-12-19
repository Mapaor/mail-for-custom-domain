'use client';

import { useEffect, useState } from 'react';
import type { Email } from '@/lib/types';

type InlineAttachment = NonNullable<Email['attachments']>[number] & {
  content_id?: string | null;
  disposition?: string | null;
};

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);

function normalizeCid(value: string): string {
  const trimmed = value.trim().replace(/^<|>$/g, '');
  try { return decodeURIComponent(trimmed); } catch { return ''; }
}

/** Expects HTML already sanitized by the mail API; never pass untrusted raw HTML. */
export function renderMailHtmlWithInlineImages(email: Pick<Email, 'id' | 'html_body' | 'attachments'>): string {
  const document = new DOMParser().parseFromString(email.html_body ?? '', 'text/html');
  const attachments = (email.attachments ?? []) as InlineAttachment[];
  const byCid = new Map<string, InlineAttachment>();
  for (const attachment of attachments) {
    const cid = typeof attachment.content_id === 'string' ? normalizeCid(attachment.content_id) : '';
    if (cid && imageTypes.has(attachment.content_type?.toLowerCase()) &&
        typeof attachment.id === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(attachment.id)) {
      byCid.set(cid, attachment);
    }
  }
  for (const img of document.querySelectorAll('img')) {
    const src = img.getAttribute('src') ?? '';
    if (!/^cid:/i.test(src)) continue;
    const attachment = byCid.get(normalizeCid(src.slice(4)));
    if (attachment) {
      img.setAttribute('src', `/api/mail/attachments/${encodeURIComponent(attachment.id!)}` +
        `?emailId=${encodeURIComponent(email.id)}&inline=1`);
    } else {
      img.removeAttribute('src');
    }
  }
  return document.body.innerHTML;
}

export default function MailHtmlFrame({ email, title, className }: {
  email: Pick<Email, 'id' | 'html_body' | 'attachments'>;
  title: string;
  className?: string;
}) {
  const [html, setHtml] = useState('');
  useEffect(() => { setHtml(renderMailHtmlWithInlineImages(email)); }, [email]);
  const srcDoc = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src http: https:; font-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer"><style>body{margin:0;color:#1f2937;font:14px/1.6 system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{white-space:pre-wrap}a{color:#2563eb}blockquote{border-left:3px solid #d1d5db;margin-left:0;padding-left:1rem;color:#4b5563}</style></head><body>${html}</body></html>`;
  return <iframe title={title} className={className} sandbox="" referrerPolicy="no-referrer" srcDoc={srcDoc} />;
}
