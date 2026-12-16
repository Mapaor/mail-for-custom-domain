'use client';

import { useState, useEffect, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Header from '@/components/Header';
import { Send, AlertCircle, CheckCircle, Paperclip, Plus, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  MAX_EMAIL_ATTACHMENT_BYTES,
  MAX_EMAIL_ATTACHMENT_COUNT,
  MAX_MESSAGE_BODY_WITH_ATTACHMENTS_BYTES,
  validateEmailAttachments,
} from '@/lib/email-attachments';

type MessageFormat = 'text' | 'html';

function ComposeForm() {
  const t = useTranslations('Mail');
  const router = useRouter();
  const searchParams = useSearchParams();
  const fileSizeFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [bcc, setBcc] = useState('');
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [htmlBody, setHtmlBody] = useState('');
  const [attachments, setAttachments] = useState<File[]>([]);
  const [isAttachmentPickerOpen, setIsAttachmentPickerOpen] = useState(false);
  const [messageFormat, setMessageFormat] = useState<MessageFormat>('text');
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  
  // Reply-related state
  const [isReply, setIsReply] = useState(false);
  const [inReplyTo, setInReplyTo] = useState<string | null>(null);
  const [references, setReferences] = useState<string | null>(null);

  // Initialize form with reply data if present
  useEffect(() => {
    const replyTo = searchParams.get('replyTo');
    const toParam = searchParams.get('to');
    const subjectParam = searchParams.get('subject');
    const inReplyToParam = searchParams.get('inReplyTo');
    const referencesParam = searchParams.get('references');
    
    if (replyTo) {
      setIsReply(true);
      if (toParam) setTo(toParam);
      if (subjectParam) setSubject(subjectParam);
      if (inReplyToParam) setInReplyTo(inReplyToParam);
      if (referencesParam) {
        // Append the message we're replying to to the references
        setReferences(inReplyToParam ? `${referencesParam} ${inReplyToParam}` : referencesParam);
      } else if (inReplyToParam) {
        // If no existing references, start the thread with the message we're replying to
        setReferences(inReplyToParam);
      }
    }
  }, [searchParams]);

  const handleAttachmentsChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.currentTarget.files || []);
    event.currentTarget.value = '';

    const nextAttachments = [...attachments, ...selected];
    const validationError = validateEmailAttachments(nextAttachments);
    if (validationError === 'too-many') {
      setError(t('compose.tooManyAttachments', { max: MAX_EMAIL_ATTACHMENT_COUNT }));
      return;
    }
    if (validationError === 'too-large') {
      setError(t('compose.attachmentsTooLarge', {
        maxSize: MAX_EMAIL_ATTACHMENT_BYTES / (1024 * 1024),
      }));
      return;
    }

    setAttachments(nextAttachments);
    setIsAttachmentPickerOpen(false);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    const currentBody = messageFormat === 'html' ? htmlBody : body;
    
    if (!to || !subject || !currentBody) {
      setError(t('compose.requiredFields'));
      return;
    }

    if (
      attachments.length > 0 &&
      new TextEncoder().encode(currentBody).byteLength > MAX_MESSAGE_BODY_WITH_ATTACHMENTS_BYTES
    ) {
      setError(t('compose.messageTooLargeWithAttachments'));
      return;
    }

    setIsSending(true);
    setError(null);
    setSuccess(false);

    try {
      const payload = new FormData();
      payload.set('to', to);
      if (cc.trim()) payload.set('cc', cc);
      if (bcc.trim()) payload.set('bcc', bcc);
      payload.set('subject', subject);

      if (messageFormat === 'html') {
        payload.set('html_body', htmlBody);
      } else {
        payload.set('body', body);
      }

      // Add reply headers if this is a reply
      if (isReply && inReplyTo) {
        payload.set('in_reply_to', inReplyTo);
        if (references) {
          payload.set('references', references);
        }
      }

      attachments.forEach((attachment) => {
        payload.append('attachments', attachment, attachment.name);
      });

      const response = await fetch('/api/send', {
        method: 'POST',
        body: payload,
      });

      const responseText = await response.text();
      let data: { success?: boolean; error?: string; warning?: string; code?: string } | null = null;

      try {
        data = responseText ? JSON.parse(responseText) : null;
      } catch {
        data = null;
      }

      if (response.ok && data?.success) {
        setSuccess(true);
        // Reset form
        setTo('');
        setCc('');
        setBcc('');
        setShowCc(false);
        setShowBcc(false);
        setSubject('');
        setBody('');
        setHtmlBody('');
        setAttachments([]);
        setIsAttachmentPickerOpen(false);
        setIsReply(false);
        setInReplyTo(null);
        setReferences(null);
        
        // Redirect to sent folder after a brief delay
        setTimeout(() => {
          router.push('/dashboard/sent');
        }, 1500);
      } else {
        switch (data?.code) {
          case 'TOO_MANY_ATTACHMENTS':
            setError(t('compose.tooManyAttachments', { max: MAX_EMAIL_ATTACHMENT_COUNT }));
            break;
          case 'ATTACHMENTS_TOO_LARGE':
            setError(t('compose.attachmentsTooLarge', {
              maxSize: MAX_EMAIL_ATTACHMENT_BYTES / (1024 * 1024),
            }));
            break;
          case 'MESSAGE_TOO_LARGE':
            setError(t('compose.messageTooLargeWithAttachments'));
            break;
          default:
            switch (data?.error) {
              case 'Unauthorized':
              case 'Authentication error':
                setError(t('compose.authError'));
                break;
              case 'Server configuration error':
                setError(t('compose.configError'));
                break;
              case 'Failed to load user profile':
              case 'User profile not found':
                setError(t('compose.profileError'));
                break;
              case 'Missing required fields: to, subject, and (body or html_body)':
                setError(t('compose.requiredFields'));
                break;
              case 'Invalid email address(es)':
                setError(t('compose.invalidRecipients', { addresses: [to, cc, bcc].filter(Boolean).join(', ') }));
                break;
              default:
                setError(t('compose.sendError'));
            }
        }
      }
    } catch (err) {
      setError(t('compose.sendUnexpectedError'));
      console.error('Send email error:', err);
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="flex flex-col h-full">
      <Header title={isReply ? t('compose.replyTitle') : t('compose.title')} />
      
      <div className="flex-1 overflow-auto p-4 sm:p-6 lg:p-8 bg-gray-50 dark:bg-gray-900">
        <div className="max-w-3xl mx-auto">
          <form onSubmit={handleSubmit} className="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 p-4 sm:p-6 space-y-4 sm:space-y-6">
            {isReply && (
              <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg px-4 py-3">
                <p className="text-sm text-blue-700 dark:text-blue-300">
                  {t('compose.replyNotice')}
                </p>
              </div>
            )}

            {/* To Field */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <label htmlFor="to" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                  {t('to')}
                </label>
                <div className="flex gap-3 text-sm">
                  {!showCc && (
                    <button type="button" onClick={() => setShowCc(true)} disabled={isSending} className="text-blue-600 hover:underline dark:text-blue-400">
                      {t('compose.ccButton')}
                    </button>
                  )}
                  {!showBcc && (
                    <button type="button" onClick={() => setShowBcc(true)} disabled={isSending} className="text-blue-600 hover:underline dark:text-blue-400">
                      {t('compose.bccButton')}
                    </button>
                  )}
                </div>
              </div>
              <input
                id="to"
                type="text"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                placeholder={t('compose.recipientPlaceholder')}
                className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400"
                disabled={isSending}
              />

              {showCc && (
                <div className="mt-3">
                  <label htmlFor="cc" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">{t('cc')}</label>
                  <input id="cc" type="text" value={cc} onChange={(e) => setCc(e.target.value)} placeholder={t('compose.recipientPlaceholder')} className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400" disabled={isSending} />
                </div>
              )}
              {showBcc && (
                <div className="mt-3">
                  <label htmlFor="bcc" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">{t('bcc')}</label>
                  <input id="bcc" type="text" value={bcc} onChange={(e) => setBcc(e.target.value)} placeholder={t('compose.recipientPlaceholder')} className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400" disabled={isSending} />
                </div>
              )}
            </div>

            {/* Subject Field */}
            <div>
              <label htmlFor="subject" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                {t('compose.subject')}
              </label>
              <input
                id="subject"
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder={t('compose.subjectPlaceholder')}
                className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400"
                disabled={isSending}
              />
            </div>

            {/* Body Field with Tabs */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label htmlFor="body" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                  {t('compose.message')}
                </label>
                <div className="flex gap-1 bg-gray-100 dark:bg-gray-700 rounded-lg p-1">
                  <button
                    type="button"
                    onClick={() => setMessageFormat('text')}
                    disabled={isSending}
                    className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                      messageFormat === 'text'
                        ? 'bg-white dark:bg-gray-600 text-blue-600 dark:text-blue-400 shadow-sm'
                        : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                    }`}
                  >
                    {t('compose.plainText')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setMessageFormat('html')}
                    disabled={isSending}
                    className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                      messageFormat === 'html'
                        ? 'bg-white dark:bg-gray-600 text-blue-600 dark:text-blue-400 shadow-sm'
                        : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                    }`}
                  >
                    {t('compose.html')}
                  </button>
                </div>
              </div>
              
              {messageFormat === 'text' ? (
                <textarea
                  id="body"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder={t('compose.messagePlaceholder')}
                  rows={12}
                  className="w-full h-64 sm:h-80 px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none resize-none transition-all bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400"
                  disabled={isSending}
                />
              ) : (
                <textarea
                  id="html-body"
                  value={htmlBody}
                  onChange={(e) => setHtmlBody(e.target.value)}
                  placeholder={t('compose.htmlPlaceholder')}
                  rows={12}
                  className="w-full h-64 sm:h-80 px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none resize-none transition-all bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400 font-mono text-sm"
                  disabled={isSending}
                />
              )}
            </div>

            {/* Attachments */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                {attachments.length > 0 && (
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {t('compose.attachmentSummary', {
                      count: attachments.length,
                      size: fileSizeFormatter.format(
                        attachments.reduce((total, attachment) => total + attachment.size, 0) / (1024 * 1024)
                      ),
                      maxSize: MAX_EMAIL_ATTACHMENT_BYTES / (1024 * 1024),
                    })}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => setIsAttachmentPickerOpen((open) => !open)}
                  disabled={isSending}
                  aria-expanded={isAttachmentPickerOpen}
                  aria-controls="attachment-picker"
                  className="inline-flex items-center gap-2 rounded-lg border border-dashed border-gray-300 px-4 py-2 text-sm font-medium text-blue-700 transition-colors hover:border-blue-400 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:text-blue-300 dark:hover:border-blue-500 dark:hover:bg-blue-900/20"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {isAttachmentPickerOpen
                      ? t('compose.chooseAttachments')
                      : attachments.length > 0
                        ? t('compose.addMoreAttachments')
                        : t('compose.addAttachments')}
                  </span>
                </button>
              </div>

              {isAttachmentPickerOpen && (
                <div id="attachment-picker" className="rounded-lg border border-gray-200 p-3 dark:border-gray-700">
                  <label htmlFor="attachments" className="mb-2 block text-sm font-medium text-gray-700 dark:text-gray-300">
                    {t('compose.attachments')}
                  </label>
                  <input
                    id="attachments"
                    type="file"
                    multiple
                    onChange={handleAttachmentsChange}
                    disabled={isSending}
                    className="block w-full text-sm text-gray-700 file:mr-4 file:rounded-lg file:border-0 file:bg-blue-50 file:px-4 file:py-2 file:font-medium file:text-blue-700 hover:file:bg-blue-100 dark:text-gray-300 dark:file:bg-blue-900/30 dark:file:text-blue-300"
                  />
                  <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                    {t('compose.attachmentLimits', {
                      maxFiles: MAX_EMAIL_ATTACHMENT_COUNT,
                      maxSize: MAX_EMAIL_ATTACHMENT_BYTES / (1024 * 1024),
                    })}
                  </p>
                </div>
              )}

              {attachments.length > 0 && (
                <ul className="space-y-2" aria-label={t('compose.attachments')}>
                  {attachments.map((attachment, index) => (
                    <li
                      key={`${attachment.name}-${attachment.lastModified}-${index}`}
                      className="flex items-center justify-between gap-3 rounded-lg border border-gray-200 px-3 py-2 text-sm dark:border-gray-700"
                    >
                      <span className="flex min-w-0 items-center gap-2 break-all text-gray-700 dark:text-gray-300">
                        <Paperclip className="h-4 w-4 shrink-0" aria-hidden="true" />
                        {attachment.name}
                        <span className="shrink-0 text-xs text-gray-500 dark:text-gray-400">
                          ({fileSizeFormatter.format(attachment.size / 1024)} {t('detail.kilobytes')})
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setAttachments((current) => current.filter((_, i) => i !== index))}
                        disabled={isSending}
                        className="shrink-0 rounded-md p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-800 disabled:opacity-50 dark:hover:bg-gray-700 dark:hover:text-gray-200"
                        aria-label={t('compose.removeAttachment', { filename: attachment.name })}
                        title={t('compose.removeAttachment', { filename: attachment.name })}
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Error Message */}
            {error && (
              <div className="flex items-center gap-2 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-700 dark:text-red-400">
                <AlertCircle className="w-5 h-5 shrink-0" />
                <p className="text-sm">{error}</p>
              </div>
            )}

            {/* Success Message */}
            {success && (
              <div className="flex items-center gap-2 p-4 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg text-green-700 dark:text-green-400">
                <CheckCircle className="w-5 h-5 shrink-0" />
                <p className="text-sm">{t('compose.sentSuccess')}</p>
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-3 sm:gap-4 pt-4 border-t border-gray-200 dark:border-gray-700">
              <button
                type="button"
                onClick={() => router.push('/dashboard/inbox')}
                className="px-6 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-600 transition-colors"
                disabled={isSending}
              >
                {t('compose.cancel')}
              </button>
              <button
                type="submit"
                disabled={isSending}
                className="flex items-center justify-center gap-2 px-6 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                <Send className="w-4 h-4" />
                {isSending ? t('compose.sending') : t('compose.send')}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

// Wrap in Suspense to handle useSearchParams
export default function ComposePage() {
  const t = useTranslations('Mail');
  return (
    <Suspense fallback={
      <div className="flex flex-col h-full">
        <Header title={t('compose.title')} />
        <div className="flex-1 flex items-center justify-center">
          <div className="text-gray-500 dark:text-gray-400">{t('loading')}</div>
        </div>
      </div>
    }>
      <ComposeForm />
    </Suspense>
  );
}
