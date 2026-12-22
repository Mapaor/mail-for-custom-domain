'use client';

import { useEffect, useRef, useState } from 'react';
import type { Email } from '@/lib/types';

type InlineAttachment = NonNullable<Email['attachments']>[number] & {
  content_id?: string | null;
  disposition?: string | null;
};

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);

function normalizeCid(value: string): string {
  const trimmed = value.trim().replace(/^cid:/i, '').replace(/^<|>$/g, '');
  try { return decodeURIComponent(trimmed).trim().toLowerCase(); } catch { return ''; }
}

/** Expects HTML already sanitized by the mail API; never pass untrusted raw HTML. */
export function renderMailHtmlWithInlineImages(email: Pick<Email, 'id' | 'html_body' | 'attachments'>): string {
  const document = new DOMParser().parseFromString(email.html_body ?? '', 'text/html');
  const attachments = (email.attachments ?? []) as InlineAttachment[];
  const byCid = new Map<string, InlineAttachment>();
  for (const attachment of attachments) {
    const cid = typeof attachment.content_id === 'string' ? normalizeCid(attachment.content_id) : '';
    if (cid && imageTypes.has(attachment.content_type?.split(';', 1)[0].trim().toLowerCase()) &&
        typeof attachment.id === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(attachment.id)) {
      if (!byCid.has(cid) || attachment.disposition?.toLowerCase() === 'inline') byCid.set(cid, attachment);
    }
  }
  for (const img of document.querySelectorAll('img')) {
    const src = img.getAttribute('src') ?? '';
    if (!/^cid:/i.test(src)) continue;
    const attachment = byCid.get(normalizeCid(src));
    if (attachment) {
      img.setAttribute('src', `/api/mail/attachments/${encodeURIComponent(attachment.id!)}` +
        `?emailId=${encodeURIComponent(email.id)}&inline=1`);
    } else {
      img.removeAttribute('src');
    }
  }
  return [...document.head.querySelectorAll('style')].map(style => style.outerHTML).join('') + document.body.innerHTML;
}

export default function MailHtmlFrame({ email, title, className, appearance }: {
  email: Pick<Email, 'id' | 'html_body' | 'html_display_mode' | 'attachments'>;
  title: string;
  className?: string;
  appearance?: string;
}) {
  const [html, setHtml] = useState('');
  const [isDark, setIsDark] = useState(false);
  const [themeLinkColor, setThemeLinkColor] = useState('');
  const frameRef = useRef<HTMLIFrameElement>(null);
  const stopObserving = useRef<() => void>(() => {});
  useEffect(() => () => stopObserving.current(), []);
  useEffect(() => { setHtml(renderMailHtmlWithInlineImages(email)); }, [email]);
  useEffect(() => {
    const root = document.documentElement;
    const syncTheme = () => {
      setIsDark(root.classList.contains('dark'));
      setThemeLinkColor(getComputedStyle(root).getPropertyValue('--appearance-mail-link').trim());
    };
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  const normal = email.html_display_mode === 'normal';
  const palette = normal && isDark
    ? { foreground: '#e5e7eb', muted: '#9ca3af', border: '#4b5563', link: '#93c5fd' }
    : { foreground: '#1f2937', muted: '#4b5563', border: '#d1d5db', link: '#2563eb' };
  // CSS variables on the app root do not inherit into srcDoc; paint normal mail on the iframe itself.
  const background = normal ? 'var(--mail-message-background, var(--appearance-surface, #fff))' : '#fff';
  const documentBackground = normal ? 'transparent' : '#fff';
  const collapsibleHtml = html.replace(/<(blockquote|div|section)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi, (element, tag: string, attributes: string, contents: string) => {
    const classes = /\bclass\s*=\s*["']([^"']*)["']/i.exec(attributes)?.[1]?.toLowerCase().split(/\s+/) ?? [];
    const isReplyQuote = tag.toLowerCase() === 'blockquote' || classes.some(name =>
      /^(?:gmail_quote(?:_container)?|yahoo_quoted|moz-cite-prefix|divrplyfwdmsg|x-?apple-?quote|\w*quoted\w*)$/.test(name),
    ) || /(?:^-{2,}\s*(?:original|forwarded) message\s*-{2,}$|^_{5,}\s*original message\s*_{5,}$)/im.test(contents.replace(/<[^>]*>/g, ' '));
    if (!isReplyQuote || !contents.trim()) return element;
    return `<details class="quoted-message"><summary aria-label="Show quoted message">···</summary>${element}</details>`;
  });
  const harbor = appearance === 'harbor';
  const linkColor = themeLinkColor || palette.link;
  const quoteControl = harbor
    ? `color:${isDark ? '#c6e1fb' : '#214f82'};background:${isDark ? '#223d58' : '#e6f0fb'};border:1px solid ${isDark ? '#465b70' : '#c2cedb'};border-radius:999px;box-shadow:0 1px 2px rgb(24 42 60 / .12);`
    : `color:${palette.muted};`;
  const srcDoc = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'self' http: https:; font-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer"><style>html,body{background-color:${documentBackground}!important;background-image:none!important}body{margin:0;color:${palette.foreground};font:14px/1.6 system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{white-space:pre-wrap}a,a:link,a:visited{color:${linkColor}!important;text-decoration:underline!important;text-decoration-thickness:from-font;text-underline-offset:.12em;overflow-wrap:anywhere;word-break:break-word}font[size="1"]{font-size:11px;color:${palette.muted}}blockquote{border-left:3px solid ${palette.border};margin:.5rem 0;padding:.25rem 0 .25rem 1rem;color:${palette.muted}}blockquote blockquote{margin:.5rem 0}.quoted-message{margin:.5rem 0}.quoted-message summary{width:max-content;cursor:pointer;list-style:none;${quoteControl}font:600 ${harbor ? '12px' : '16px'}/1 system-ui,sans-serif;letter-spacing:${harbor ? '1px' : '2px'};padding:${harbor ? '2px 7px' : '2px 6px'};transition:background-color .15s ease,color .15s ease,box-shadow .15s ease}.quoted-message summary::-webkit-details-marker{display:none}.quoted-message summary:hover{${harbor ? `background:${isDark ? '#334456' : '#d5e7f8'};box-shadow:0 2px 5px rgb(24 42 60 / .16);` : ''}}.quoted-message summary:focus-visible{outline:2px solid ${harbor ? (isDark ? '#83b8ed' : '#3678bd') : palette.link};outline-offset:2px}.quoted-message[open]>summary{margin-bottom:.25rem}</style></head><body>${collapsibleHtml}</body></html>`;
  const onFrameLoad = () => {
    stopObserving.current();
    stopObserving.current = () => {};
    const frame = frameRef.current;
    const doc = frame?.contentDocument;
    if (!frame || !doc?.documentElement || !doc.body) return;

    const resize = () => {
      const contentHeight = Math.ceil(Math.max(doc.body.scrollHeight, doc.body.getBoundingClientRect().height));
      frame.style.height = `${Math.min(Math.max(contentHeight, 48), 2000)}px`;
      doc.documentElement.style.overflowY = contentHeight > 2000 ? 'auto' : 'hidden';
      doc.body.style.overflowY = contentHeight > 2000 ? 'auto' : 'hidden';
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
