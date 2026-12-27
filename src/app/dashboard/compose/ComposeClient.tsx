'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { upload } from '@vercel/blob/client';
import { useTranslations } from 'next-intl';
import Header from '@/components/Header';
import { Send, AlertCircle, CheckCircle, Paperclip, Plus, X } from 'lucide-react';
import type { CoreSendRequest, SendAttempt } from '@/lib/types';
import { MAX_EMAIL_ATTACHMENT_COUNT, validateEmailAttachments } from '@/lib/email-attachments';

const ComposeRichTextEditor = dynamic(() => import('@/components/ComposeRichTextEditor'), { ssr: false });

type ComposeSendRequest = Omit<CoreSendRequest, 'action'> & {
  action: CoreSendRequest['action'] | 'forward' | 'forward-all';
};

const ACTIVE_ATTEMPT = 'mail.active-send-attempt';

const blocked = (status: string) => !['rejected', 'failed'].includes(status);

function ComposeForm({ maxAttachmentBytes }: { maxAttachmentBytes: number }) {
  const maxAttachmentMiB = maxAttachmentBytes / (1024 * 1024);
  const router = useRouter();
  const t = useTranslations('Mail');
  const params = useSearchParams();
  const actionParam = params.get('action');
  const action = actionParam === 'reply-all' || actionParam === 'forward' || actionParam === 'forward-all' || actionParam === 'reply'
    ? actionParam : params.has('replyTo') ? 'reply' : 'new';
  const source = params.get('source_id') || params.get('replyTo');

  const isForward = action === 'forward' || action === 'forward-all';
  const [to, setTo] = useState(params.get('to') || '');
  const [cc, setCc] = useState(params.get('cc') || '');
  const [bcc, setBcc] = useState('');
  const [showCc, setShowCc] = useState(Boolean(params.get('cc')));
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState(params.get('subject') || '');
  const [body, setBody] = useState('');
  const [htmlBody, setHtmlBody] = useState('');
  const [editorBody, setEditorBody] = useState('');
  const [messageFormat, setMessageFormat] = useState<'text' | 'editor' | 'html'>('text');
  const [files, setFiles] = useState<File[]>([]);
  const [isAttachmentPickerOpen, setIsAttachmentPickerOpen] = useState(false);
  const [ownEmail, setOwnEmail] = useState('');
  const fileSizeFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  const [attempt, setAttempt] = useState<SendAttempt | null>(null);
  const [checking, setChecking] = useState(true);
  const [statusRefresh, setStatusRefresh] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const busy = useRef(false);
  const frozen = useRef<{ signature: string; id: string; resendOf?: string; confirmDuplicateRisk?: true } | null>(null);
  const uploads = useRef(new Map<File, { id: string; pathname: string; uploaded: boolean; ready: boolean }>());
  const isSendingToSelf = Boolean(ownEmail) && [to, cc, bcc].some(value =>
    value.split(/[;,]/).some(address => address.trim().toLowerCase() === ownEmail.toLowerCase()),
  );

  useEffect(() => {
    let active = true;
    void fetch('/api/forwarding').then(response => response.ok ? response.json() : null)
      .then(data => { if (active && typeof data?.email === 'string') setOwnEmail(data.email.trim()); })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    async function recover() {
      try {
        const id = sessionStorage.getItem(ACTIVE_ATTEMPT);
        if (!id) return;
        if (active) setAttempt(current => current?.id === id ? current : { id, status: 'submission-unknown' });
        const response = await fetch(`/api/send?attempt_id=${encodeURIComponent(id)}`, { cache: 'no-store' });
        const data = await response.json();
        if (response.status === 404 && data && typeof data.error === 'string' && !data.attempt) {
          // An earlier POST could still commit after this lookup. Keep its ID reserved.
          if (active) {
            setAttempt({ id, status: 'not-found' });
            setError(t('compose.attemptNotFound'));
          }
          return;
        }
        if (!response.ok || data?.attempt?.id !== id || typeof data.attempt.status !== 'string') throw new Error();
        if (data.attempt.status === 'accepted') {
          sessionStorage.removeItem(ACTIVE_ATTEMPT);
          if (active) {
            frozen.current = null;
            uploads.current.clear();
            router.push('/dashboard/sent');
          }
        } else if (active) { setAttempt(data.attempt); setError(''); }
      } catch {
        if (active) setError(t('compose.statusError'));
      } finally {
        if (active) setChecking(false);
      }
    }
    void recover();
    return () => { active = false; };
  }, [router, t, statusRefresh]);

  async function send(resend = false) {
    if (busy.current || checking || (attempt && blocked(attempt.status) && !resend)) return;
    if (resend && (!attempt || ['conflict', 'not-found'].includes(attempt.status))) return;
    if (resend && !window.confirm(t('compose.resendWarning'))) return;
    const currentBody = messageFormat === 'html' ? htmlBody : messageFormat === 'editor' ? editorBody : body;
    if (!to.trim() || !subject.trim() || (!isForward && !currentBody.trim())) return setError(t('compose.requiredFields'));
    if (isForward && !source) return setError('Forward source is missing.');
    if (new TextEncoder().encode(currentBody).byteLength > 128 * 1024) return setError(t('compose.bodyTooLarge'));
    if (validateEmailAttachments(files, maxAttachmentBytes) === 'too-many') return setError(t('compose.tooManyAttachments', { max: MAX_EMAIL_ATTACHMENT_COUNT }));
    if (validateEmailAttachments(files, maxAttachmentBytes) === 'too-large') return setError(t('compose.attachmentsTooLarge', { maxSize: maxAttachmentMiB }));
    busy.current = true;
    setSending(true); setError(''); setSuccess(false);
    let submittedId: string | null = null;
    try {
      const rejectedRetry = attempt?.status === 'rejected';
      if (rejectedRetry) {
        // Rejections are immutable and release their attachment objects server-side.
        frozen.current = null;
        uploads.current.clear();
      }
      const ids: string[] = [];
      for (const file of files) {
        let entry = uploads.current.get(file);
        if (!entry) {
          const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
          const checksum = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
          const response = await fetch('/api/mail/attachments', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: file.name, contentType: file.type || 'application/octet-stream', size: file.size, checksum }),
          });
          const data = await response.json();
          if (!response.ok || !data.attachment?.id || !data.attachment?.pathname) throw new Error();
          entry = { id: data.attachment.id, pathname: data.attachment.pathname, uploaded: false, ready: false };
          uploads.current.set(file, entry);
        }
        if (!entry.ready) {
          // Recover a completed upload even if its browser response was lost.
          let completion = await fetch(`/api/mail/attachments/${entry.id}/complete`, { method: 'POST' });
          if (!completion.ok && !entry.uploaded) {
            await upload(entry.pathname, file, {
              access: 'private', handleUploadUrl: '/api/mail/attachments/upload',
              clientPayload: JSON.stringify({ id: entry.id }), contentType: file.type || 'application/octet-stream', multipart: true,
            });
            entry.uploaded = true;
            completion = await fetch(`/api/mail/attachments/${entry.id}/complete`, { method: 'POST' });
          }
          if (!completion.ok) throw new Error();
          entry.ready = true;
        }
        ids.push(entry.id);
      }
      const composition: Pick<ComposeSendRequest, 'action' | 'source_id' | 'to' | 'cc' | 'bcc' | 'subject' | 'body' | 'html_body' | 'attachment_ids'> = {
        action,
        ...(source ? { source_id: source } : {}), to, cc, bcc, subject,
        ...(messageFormat === 'text' ? { body } : { html_body: messageFormat === 'editor' ? editorBody : htmlBody }), attachment_ids: ids,
      };
      const signature = JSON.stringify(composition);
      if (resend || frozen.current?.signature !== signature) {
        frozen.current = {
          signature, id: crypto.randomUUID(),
          ...((resend || rejectedRetry) && attempt ? { resendOf: attempt.id } : {}),
          ...(resend ? { confirmDuplicateRisk: true as const } : {}),
        };
      }
      const snapshot = frozen.current!;
      const payload: ComposeSendRequest = {
        ...composition, attempt_id: snapshot.id,
        ...(snapshot.resendOf ? { resend_of: snapshot.resendOf } : {}),
        ...(snapshot.confirmDuplicateRisk ? { confirm_duplicate_risk: true } : {}),
      };
      // Do not send if we cannot remember an unresolved submission across reload.
      sessionStorage.setItem(ACTIVE_ATTEMPT, payload.attempt_id);
      submittedId = payload.attempt_id;
      setAttempt({ id: submittedId, status: 'submitting' });
      const response = await fetch('/api/send', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (data && typeof data === 'object' && !data.attempt && typeof data.error === 'string') {
        if (data.code === 'ATTEMPT_CONFLICT') {
          setAttempt({ id: submittedId, status: 'conflict' });
          setError(t('compose.attemptConflict'));
          return;
        }
        const noAttempt = [400, 401, 403, 404, 409, 413, 415, 422].includes(response.status) ||
          (response.status === 503 && data.prepared === false);
        if (noAttempt) {
          // A rejected explicit resend must not erase the original unresolved submission.
          if (resend && attempt && blocked(attempt.status)) {
            sessionStorage.setItem(ACTIVE_ATTEMPT, attempt.id);
            setAttempt(attempt);
          } else {
            sessionStorage.removeItem(ACTIVE_ATTEMPT);
            setAttempt(null);
          }
          frozen.current = null;
          submittedId = null;
          if (data.code === 'MESSAGE_TOO_LARGE') setError(t('compose.bodyTooLarge'));
          else if (data.code === 'TOO_MANY_ATTACHMENTS') setError(t('compose.tooManyAttachments', { max: MAX_EMAIL_ATTACHMENT_COUNT }));
          else if (data.code === 'ATTACHMENTS_TOO_LARGE') setError(t('compose.attachmentsTooLarge', { maxSize: maxAttachmentMiB }));
          else if (response.status === 401) setError(t('compose.authError'));
          else if (response.status === 403) setError(t('compose.forbiddenError'));
          else if (data.error === 'Invalid email address(es)') setError(t('compose.invalidRecipients', { addresses: [to, cc, bcc].filter(Boolean).join(', ') }));
          else if (data.error === 'Managed sender profile not found') setError(t('compose.profileError'));
          else if (data.error === 'Source message not found') setError(t('compose.sourceError'));
          else if (response.status === 503) setError(t('compose.configError'));
          else setError(t('compose.requestRejected', { code: data.code || String(response.status) }));
          return;
        }
        if (response.status === 503) {
          setAttempt({ id: submittedId, status: 'submission-unknown' });
          setError(t('compose.unavailableWarning'));
          return;
        }
      }
      if (data?.attempt?.id !== submittedId || typeof data.attempt.status !== 'string') throw new Error();
      setAttempt(data.attempt);
      if (response.ok && data.success === true && data.attempt.status === 'accepted') {
        sessionStorage.removeItem(ACTIVE_ATTEMPT);
        setTo(''); setCc(''); setBcc(''); setShowCc(false); setShowBcc(false);
        setSubject(''); setBody(''); setHtmlBody(''); setFiles([]); setIsAttachmentPickerOpen(false);
        uploads.current.clear(); frozen.current = null; setAttempt(null);
        router.push('/dashboard/sent');
      } else {
        setError(t(['partial', 'partially-accepted'].includes(data.attempt.status) ? 'compose.partialWarning' : blocked(data.attempt.status) ? 'compose.unresolvedWarning' : 'compose.sendError'));
      }
    } catch {
      if (submittedId) setAttempt({ id: submittedId, status: 'submission-unknown' });
      setError(t(submittedId ? 'compose.unresolvedWarning' : 'compose.sendUnexpectedError'));
    } finally {
      busy.current = false; setSending(false);
    }
  }

  const inputClass = 'appearance-focus-border w-full rounded-lg bg-surface px-4 py-2 text-foreground transition-all placeholder-subtle dark:bg-surface-raised dark:placeholder-subtle';
  const labelClass = 'mb-2 block text-sm font-medium text-muted';
  function indentTextarea(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Tab') return;
    event.preventDefault();
    const textarea = event.currentTarget;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const value = textarea.value;
    if (start === end) {
      const nextValue = `${value.slice(0, start)}  ${value.slice(end)}`;
      if (textarea.id === 'body') setBody(nextValue);
      else setHtmlBody(nextValue);
      requestAnimationFrame(() => textarea.setSelectionRange(start + 2, start + 2));
      return;
    }
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    const selected = value.slice(lineStart, end);
    const indented = selected.replace(/(^|\n)/g, '$1  ');
    const nextValue = `${value.slice(0, lineStart)}${indented}${value.slice(end)}`;
    if (textarea.id === 'body') setBody(nextValue);
    else setHtmlBody(nextValue);
    requestAnimationFrame(() => textarea.setSelectionRange(lineStart, lineStart + indented.length));
  }
  return <div className="flex h-full flex-col">
    <Header title={isForward ? (action === 'forward-all' ? 'Forward all' : 'Forward') : t(source ? 'compose.replyTitle' : 'compose.title')} />
    <div className="flex-1 overflow-auto bg-canvas p-4 sm:p-6 lg:p-8">
      <form className="appearance-form-panel mx-auto max-w-3xl space-y-4 appearance-panel border border-border bg-surface shadow-sm [html:not([data-appearance=default])_&]:shadow-none sm:space-y-6 sm:p-6" onSubmit={e => { e.preventDefault(); void send(); }}>
        <fieldset disabled={sending || checking} className="space-y-4 sm:space-y-6 disabled:opacity-60">
          {source && !isForward && <div className="rounded-lg border border-[color-mix(in_srgb,var(--appearance-accent-soft),var(--appearance-accent)_25%)] bg-accent-soft px-4 py-3 text-sm text-accent-hover dark:border-accent-soft dark:bg-[var(--appearance-accent-soft)]/20 dark:text-[color-mix(in_srgb,var(--appearance-accent-soft-foreground),var(--appearance-accent-strong)_30%)]">{t('compose.replyNotice')}</div>}
          {isForward && <div className="rounded-lg border border-[color-mix(in_srgb,var(--appearance-accent-soft),var(--appearance-accent)_25%)] bg-accent-soft px-4 py-3 text-sm text-accent-hover dark:border-accent-soft dark:bg-[var(--appearance-accent-soft)]/20 dark:text-[color-mix(in_srgb,var(--appearance-accent-soft-foreground),var(--appearance-accent-strong)_30%)]">{action === 'forward-all' ? 'Forward all messages in this conversation. Add recipients and an optional introduction.' : 'Forward this message. Add recipients and an optional introduction.'}</div>}
          <div className="appearance-form-field">
            <div className="mb-2 flex items-center justify-between">
              <label htmlFor="to" className="text-sm font-medium text-muted">{t('to')}</label>
              <div className="flex gap-3 text-sm">
                {!showCc && <button type="button" onClick={() => setShowCc(true)} className="text-accent hover:underline">{t('compose.ccButton')}</button>}
                {!showBcc && <button type="button" onClick={() => setShowBcc(true)} className="text-accent hover:underline">{t('compose.bccButton')}</button>}
              </div>
            </div>
            <input id="to" className={inputClass} value={to} onChange={e => setTo(e.target.value)} placeholder={t('compose.recipientPlaceholder')} />
            {isSendingToSelf && <p role="status" className="mt-2 text-sm text-amber-700 dark:text-amber-300">{t('compose.selfRecipientWarning')}</p>}
            {showCc && <div className="appearance-form-field mt-3"><label htmlFor="cc" className={labelClass}>{t('cc')}</label><input id="cc" className={inputClass} value={cc} onChange={e => setCc(e.target.value)} placeholder={t('compose.recipientPlaceholder')} /></div>}
            {showBcc && <div className="appearance-form-field mt-3"><label htmlFor="bcc" className={labelClass}>{t('bcc')}</label><input id="bcc" className={inputClass} value={bcc} onChange={e => setBcc(e.target.value)} placeholder={t('compose.recipientPlaceholder')} /></div>}
          </div>
          <div className="appearance-form-field">
            <label htmlFor="subject" className={labelClass}>{t('compose.subject')}</label>
            <input id="subject" className={inputClass} value={subject} onChange={e => setSubject(e.target.value)} placeholder={t('compose.subjectPlaceholder')} />
          </div>
          <div className="appearance-form-field">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <label htmlFor={messageFormat === 'html' ? 'html-body' : messageFormat === 'editor' ? 'editor-body' : 'body'} className="text-sm font-medium text-muted">{t('compose.message')}</label>
              <div className="flex gap-1 rounded-lg bg-surface-raised p-1 dark:bg-surface-raised">
                {(['text', 'editor', 'html'] as const).map(format => <button
                  key={format} type="button" onClick={() => setMessageFormat(format)} aria-pressed={messageFormat === format}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${messageFormat === format ? 'bg-surface text-accent shadow-sm [html:not([data-appearance=default])_&]:shadow-none dark:bg-border-strong' : 'text-muted hover:text-foreground dark:hover:text-control'}`}
                >{t(format === 'text' ? 'compose.plainText' : format === 'editor' ? 'compose.editor' : 'compose.html')}</button>)}
              </div>
            </div>
            {messageFormat === 'text' ? <textarea id="body" className={`${inputClass} h-64 resize-none sm:h-80`} rows={12} value={body} onChange={e => setBody(e.target.value)} onKeyDown={indentTextarea} placeholder={t('compose.messagePlaceholder')} />
              : messageFormat === 'editor' ? <div id="editor-body"><ComposeRichTextEditor value={editorBody} onChangeAction={setEditorBody} disabled={sending || checking} label={t('compose.message')} /></div>
                : <textarea id="html-body" className={`${inputClass} h-64 resize-none font-mono text-sm sm:h-80`} rows={12} value={htmlBody} onChange={e => setHtmlBody(e.target.value)} onKeyDown={indentTextarea} placeholder={t('compose.htmlPlaceholder')} />}
          </div>
          <div className="appearance-form-field space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {files.length > 0 && <p className="text-xs text-subtle">{t('compose.attachmentSummary', {
                count: files.length,
                size: fileSizeFormatter.format(files.reduce((total, file) => total + file.size, 0) / (1024 * 1024)),
                maxSize: maxAttachmentMiB,
              })}</p>}
              <button type="button" onClick={() => setIsAttachmentPickerOpen(open => !open)} aria-expanded={isAttachmentPickerOpen} aria-controls="attachment-picker" className="inline-flex items-center gap-2 rounded-lg border border-dashed border-control-border px-4 py-2 text-sm font-medium text-accent-soft-foreground transition-colors hover:border-[var(--appearance-search-focus)] hover:bg-accent-soft dark:border-border-strong dark:text-[color-mix(in_srgb,var(--appearance-accent-soft-foreground),var(--appearance-accent-strong)_30%)] dark:hover:border-search-focus dark:hover:bg-[var(--appearance-accent-soft)]/20">
                <Plus className="h-4 w-4" aria-hidden="true" />
                {t(isAttachmentPickerOpen ? 'compose.chooseAttachments' : files.length ? 'compose.addMoreAttachments' : 'compose.addAttachments')}
              </button>
            </div>
            {isAttachmentPickerOpen && <div id="attachment-picker" className="rounded-lg border border-border p-3">
              <label htmlFor="attachments" className={labelClass}>{t('compose.attachments')}</label>
              <input id="attachments" type="file" multiple className="block w-full text-sm text-muted file:mr-4 file:rounded-lg file:border-0 file:bg-accent-soft file:px-4 file:py-2 file:font-medium file:text-accent-soft-foreground hover:file:bg-[color-mix(in_srgb,var(--appearance-accent-soft),var(--appearance-accent)_20%)] dark:file:bg-[var(--appearance-accent-soft)]/30 dark:file:text-[color-mix(in_srgb,var(--appearance-accent-soft-foreground),var(--appearance-accent-strong)_30%)]" onChange={e => {
                const next = [...files, ...Array.from(e.target.files || [])];
                e.target.value = '';
                if (validateEmailAttachments(next, maxAttachmentBytes) === 'too-many') return setError(t('compose.tooManyAttachments', { max: MAX_EMAIL_ATTACHMENT_COUNT }));
                if (validateEmailAttachments(next, maxAttachmentBytes) === 'too-large') return setError(t('compose.attachmentsTooLarge', { maxSize: maxAttachmentMiB }));
                setFiles(next); setIsAttachmentPickerOpen(false); setError('');
              }} />
              <p className="mt-1 text-xs text-subtle">{t('compose.attachmentLimits', { maxFiles: MAX_EMAIL_ATTACHMENT_COUNT, maxSize: maxAttachmentMiB })}</p>
            </div>}
            {files.length > 0 && <ul className="space-y-2" aria-label={t('compose.attachments')}>{files.map((file, index) => <li key={`${file.name}-${file.lastModified}-${index}`} className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm">
              <span className="flex min-w-0 items-center gap-2 break-all text-muted"><Paperclip className="h-4 w-4 shrink-0" aria-hidden="true" />{file.name}<span className="shrink-0 text-xs text-subtle">({fileSizeFormatter.format(file.size / 1024)} {t('detail.kilobytes')})</span></span>
              <button type="button" onClick={() => setFiles(current => current.filter((_, i) => i !== index))} className="shrink-0 rounded-md p-1 text-subtle hover:bg-surface-raised hover:text-foreground dark:hover:bg-surface-raised dark:hover:text-control" aria-label={t('compose.removeAttachment', { filename: file.name })} title={t('compose.removeAttachment', { filename: file.name })}><X className="h-4 w-4" aria-hidden="true" /></button>
            </li>)}</ul>}
          </div>
        </fieldset>
        {error && <div role="alert" className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-400"><AlertCircle className="h-5 w-5 shrink-0" aria-hidden="true" /><p className="text-sm">{error}</p></div>}
        {success && <div role="status" className="flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 p-4 text-green-700 dark:border-green-800 dark:bg-green-900/20 dark:text-green-400"><CheckCircle className="h-5 w-5 shrink-0" aria-hidden="true" /><p className="text-sm">{t('compose.acceptedSuccess')}</p></div>}
        {attempt && attempt.status !== 'submitting' && blocked(attempt.status) && <div role="alert" className="space-y-2 rounded-lg border border-amber-500 bg-amber-50 p-4 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
          <p>{t(attempt.status === 'conflict' ? 'compose.attemptConflict' : attempt.status === 'not-found' ? 'compose.attemptNotFound' : 'compose.unresolvedWarning')}</p>
          <button type="button" disabled={sending || checking} onClick={() => { setChecking(true); setStatusRefresh(value => value + 1); }} className="mr-4 underline disabled:opacity-50">{t('sendStatus.refresh')}</button>
          {!['conflict', 'not-found'].includes(attempt.status) && <button type="button" disabled={sending || checking} onClick={() => void send(true)} className="underline disabled:opacity-50">{t('compose.resendExplicit')}</button>}
        </div>}
        <div className="appearance-form-action flex flex-col items-stretch justify-end gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:gap-4">
          <Link href="/dashboard/inbox" className="inline-flex items-center justify-center rounded-lg border border-control-border bg-surface px-6 py-2 text-center text-sm font-medium text-muted transition-colors hover:bg-control-hover dark:border-border-strong dark:bg-surface-raised dark:hover:bg-border-strong">{t('compose.cancel')}</Link>
          <button type="submit" disabled={sending || checking || Boolean(attempt && blocked(attempt.status))} className="flex items-center justify-center gap-2 rounded-lg bg-action px-6 py-2 text-sm font-medium text-accent-foreground transition-colors hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-50"><Send className="h-4 w-4" aria-hidden="true" />{t(sending ? 'compose.sending' : 'compose.send')}</button>
        </div>
      </form>
    </div>
  </div>;
}

export default function ComposeClient({ maxAttachmentBytes }: { maxAttachmentBytes: number }) {
  const t = useTranslations('Mail');
  return <Suspense fallback={<div className="flex h-full flex-col">
    <Header title={t('compose.title')} />
    <div className="flex flex-1 items-center justify-center bg-canvas"><div className="text-subtle">{t('loading')}</div></div>
  </div>}><ComposeForm maxAttachmentBytes={maxAttachmentBytes} /></Suspense>;
}
