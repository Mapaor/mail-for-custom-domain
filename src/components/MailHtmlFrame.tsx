'use client';

import { useEffect, useRef, useState } from 'react';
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
  return [...document.head.querySelectorAll('style')].map(style => style.outerHTML).join('') + document.body.innerHTML;
}

export default function MailHtmlFrame({ email, title, className }: {
  email: Pick<Email, 'id' | 'html_body' | 'html_display_mode' | 'attachments'>;
  title: string;
  className?: string;
}) {
  const [html, setHtml] = useState('');
  const [isDark, setIsDark] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const stopObserving = useRef<() => void>(() => {});
  useEffect(() => () => stopObserving.current(), []);
  useEffect(() => { setHtml(renderMailHtmlWithInlineImages(email)); }, [email]);
  useEffect(() => {
    const root = document.documentElement;
    const syncTheme = () => setIsDark(root.classList.contains('dark'));
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  const normal = email.html_display_mode === 'normal';
  const palette = normal && isDark
    ? { foreground: '#e5e7eb', muted: '#9ca3af', border: '#4b5563', link: '#93c5fd' }
    : { foreground: '#1f2937', muted: '#4b5563', border: '#d1d5db', link: '#2563eb' };
  const background = normal && isDark ? '#1f2937' : '#fff';
  const srcDoc = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src http: https:; font-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer"><style>html,body{background-color:${background}!important;background-image:none!important}body{margin:0;color:${palette.foreground};font:14px/1.6 system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{white-space:pre-wrap}a{color:${palette.link}}font[size="1"]{font-size:11px;color:${palette.muted}}blockquote{border-left:3px solid ${palette.border};margin:.5rem 0;padding:.25rem 0 .25rem 1rem;color:${palette.muted}}blockquote blockquote{margin:.5rem 0}</style></head><body>${html}</body></html>`;
  const onFrameLoad = () => {
    stopObserving.current();
    stopObserving.current = () => {};
    const frame = frameRef.current;
    const doc = frame?.contentDocument;
    if (!frame || !doc?.documentElement || !doc.body) return;

    const resize = () => {
      const contentHeight = Math.ceil(Math.max(doc.body.scrollHeight, doc.body.getBoundingClientRect().height));
      frame.style.height = `${Math.min(Math.max(contentHeight, 48), 1200)}px`;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(doc.documentElement);
    observer.observe(doc.body);
    doc.addEventListener('load', resize, true);
    stopObserving.current = () => {
      observer.disconnect();
      doc.removeEventListener('load', resize, true);
    };
    resize();
  };
  return <iframe ref={frameRef} title={title} className={className} style={{ height: 48, backgroundColor: background }} onLoad={onFrameLoad} sandbox="allow-same-origin" referrerPolicy="no-referrer" srcDoc={srcDoc} />;
}
