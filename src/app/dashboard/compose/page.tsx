'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { upload } from '@vercel/blob/client';
import { useTranslations } from 'next-intl';
import Header from '@/components/Header';
import type { CoreSendRequest, SendAttempt } from '@/lib/types';

type ComposeSendRequest = Omit<CoreSendRequest, 'action'> & {
  action: CoreSendRequest['action'] | 'forward' | 'forward-all';
};

const ACTIVE_ATTEMPT = 'mail.active-send-attempt';
const blocked = (status: string) => !['rejected', 'failed'].includes(status);

function ComposeForm() {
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
  const [subject, setSubject] = useState(params.get('subject') || '');
  const [body, setBody] = useState('');
  const [html, setHtml] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [attempt, setAttempt] = useState<SendAttempt | null>(null);
  const [checking, setChecking] = useState(true);
  const [statusRefresh, setStatusRefresh] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const busy = useRef(false);
  const frozen = useRef<{ signature: string; id: string; resendOf?: string; confirmDuplicateRisk?: true } | null>(null);
  const uploads = useRef(new Map<File, { id: string; pathname: string; uploaded: boolean; ready: boolean }>());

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
            setAttempt(null); setError(''); setSuccess(true);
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
  }, [t, statusRefresh]);

  async function send(resend = false) {
    if (busy.current || checking || (attempt && blocked(attempt.status) && !resend)) return;
    if (resend && (!attempt || ['conflict', 'not-found'].includes(attempt.status))) return;
    if (resend && !window.confirm(t('compose.resendWarning'))) return;
    if (!to.trim() || !subject.trim() || (!isForward && !body.trim())) return setError(t('compose.requiredFields'));
    if (isForward && !source) return setError('Forward source is missing.');
    if (new TextEncoder().encode(body).byteLength > 128 * 1024) return setError(t('compose.bodyTooLarge'));
    if (files.length > 10) return setError(t('compose.tooManyAttachments', { max: 10 }));
    if (files.reduce((n, f) => n + f.size, 0) > 4 * 1024 * 1024) return setError(t('compose.attachmentsTooLarge', { maxSize: 4 }));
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
              clientPayload: JSON.stringify({ id: entry.id }), contentType: file.type || 'application/octet-stream',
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
        ...(html ? { html_body: body } : { body }), attachment_ids: ids,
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
          else if (data.code === 'TOO_MANY_ATTACHMENTS') setError(t('compose.tooManyAttachments', { max: 10 }));
          else if (data.code === 'ATTACHMENTS_TOO_LARGE') setError(t('compose.attachmentsTooLarge', { maxSize: 4 }));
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
        setTo(''); setCc(''); setBcc(''); setSubject(''); setBody(''); setFiles([]);
        uploads.current.clear(); frozen.current = null; setAttempt(null); setSuccess(true);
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

  const inputClass = 'w-full rounded border border-gray-300 p-2 dark:border-gray-600 dark:bg-gray-700';
  return <div className="flex h-full flex-col">
    <Header title={isForward ? (action === 'forward-all' ? 'Forward all' : 'Forward') : t(source ? 'compose.replyTitle' : 'compose.title')} />
    <div className="overflow-auto p-4 sm:p-6">
      <form className="mx-auto max-w-3xl space-y-4" onSubmit={e => { e.preventDefault(); void send(); }}>
        <fieldset disabled={sending || checking} className="space-y-4 disabled:opacity-60">
          {source && !isForward && <p>{t('compose.replyNotice')}</p>}
          {isForward && <p>{action === 'forward-all' ? 'Forward all messages in this conversation. Add recipients and an optional introduction.' : 'Forward this message. Add recipients and an optional introduction.'}</p>}
          <label className="block">{t('to')}<input className={inputClass} value={to} onChange={e => setTo(e.target.value)} /></label>
          <label className="block">{t('cc')}<input className={inputClass} value={cc} onChange={e => setCc(e.target.value)} /></label>
          <label className="block">{t('bcc')}<input className={inputClass} value={bcc} onChange={e => setBcc(e.target.value)} /></label>
          <label className="block">{t('compose.subject')}<input className={inputClass} value={subject} onChange={e => setSubject(e.target.value)} /></label>
          <label className="block"><input type="checkbox" checked={html} onChange={e => setHtml(e.target.checked)} /> {t('compose.html')}</label>
          <label className="block">{t('compose.message')}<textarea className={inputClass} rows={12} value={body} onChange={e => setBody(e.target.value)} /></label>
          <label className="block">{t('compose.attachments')}<input className="block" type="file" multiple onChange={e => {
            const next = [...files, ...Array.from(e.target.files || [])];
            e.target.value = '';
            if (next.length > 10) return setError(t('compose.tooManyAttachments', { max: 10 }));
            if (next.reduce((n, f) => n + f.size, 0) > 4 * 1024 * 1024) return setError(t('compose.attachmentsTooLarge', { maxSize: 4 }));
            setFiles(next); setError('');
          }} /></label>
          <p>{t('compose.attachmentLimits', { maxFiles: 10, maxSize: 4 })}</p>
          <ul>{files.map((file, index) => <li key={index}>
            {file.name} <button type="button" onClick={() => setFiles(files.filter((_, i) => i !== index))}>{t('compose.removeAttachment', { filename: file.name })}</button>
          </li>)}</ul>
        </fieldset>
        {error && <p role="alert" className="text-amber-700 dark:text-amber-400">{error}</p>}
        {success && <p role="status">{t('compose.acceptedSuccess')}</p>}
        <Link href="/dashboard/send-status" className="block text-blue-600 underline">{t('sendStatus.title')}</Link>
        {attempt && blocked(attempt.status) && <div role="alert" className="space-y-2 rounded border border-amber-500 p-3">
          <p>{t(attempt.status === 'conflict' ? 'compose.attemptConflict' : attempt.status === 'not-found' ? 'compose.attemptNotFound' : 'compose.unresolvedWarning')}</p>
          <button type="button" disabled={sending || checking} onClick={() => { setChecking(true); setStatusRefresh(value => value + 1); }} className="mr-4 underline disabled:opacity-50">{t('sendStatus.refresh')}</button>
          {!['conflict', 'not-found'].includes(attempt.status) && <button type="button" disabled={sending || checking} onClick={() => void send(true)} className="underline disabled:opacity-50">{t('compose.resendExplicit')}</button>}
        </div>}
        <div className="flex gap-4">
          <Link href="/dashboard/inbox">{t('compose.cancel')}</Link>
          <button type="submit" disabled={sending || checking || Boolean(attempt && blocked(attempt.status))} className="rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50">{t(sending ? 'compose.sending' : 'compose.send')}</button>
        </div>
      </form>
    </div>
  </div>;
}

export default function ComposePage() {
  return <Suspense><ComposeForm /></Suspense>;
}
