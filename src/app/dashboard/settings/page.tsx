'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { authClient } from '@/lib/auth/client';
import Header from '@/components/Header';
import dynamic from 'next/dynamic';
import { MAX_FORWARD_EMAIL_RECIPIENTS } from '@/lib/forward-email-rules';

const ComposeRichTextEditor = dynamic(() => import('@/components/ComposeRichTextEditor'), { ssr: false });

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const isValidEmail = (email: string): boolean => EMAIL_REGEX.test(email);
const VOID_HTML_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function isValidHtmlFragment(value: string): boolean {
  const tagPattern = /<!--[\s\S]*?-->|<!doctype\b[^>]*>|<\/?[a-z][a-z\d:-]*(?:\s[^<>]*?)?\s*\/?>/gi;
  const stack: string[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = tagPattern.exec(value)) !== null) {
    if (/[<>]/.test(value.slice(cursor, match.index))) return false;
    cursor = tagPattern.lastIndex;
    const token = match[0];
    if (token.startsWith('<!--') || /^<!doctype/i.test(token)) continue;
    const parsed = /^<\s*(\/?)\s*([a-z][a-z\d:-]*)\b([^>]*)>$/i.exec(token);
    if (!parsed) return false;
    const [, closing, rawName, attributes] = parsed;
    const name = rawName.toLowerCase();
    if ((attributes.match(/["']/g) ?? []).length % 2 !== 0) return false;
    if (closing) {
      if (attributes.trim() || stack.pop() !== name) return false;
    } else if (!VOID_HTML_TAGS.has(name) && !/\/\s*$/.test(attributes)) {
      stack.push(name);
    }
  }
  return !/[<>]/.test(value.slice(cursor)) && stack.length === 0;
}

type SignaturePreferences = { enabled: boolean; format: 'editor' | 'html'; editor: string; html: string };

const parseForwardRecipients = (value: string): string[] => [...new Set(
  value.split(/[\n,]+/).map((recipient) => recipient.trim().toLowerCase()).filter(Boolean),
)];

const parseJsonResponse = async <T,>(response: Response): Promise<T | null> => {
  const responseText = await response.text();

  if (!responseText) {
    return null;
  }

  try {
    return JSON.parse(responseText) as T;
  } catch {
    return null;
  }
};

export default function SettingsPage() {
  const router = useRouter();
  const t = useTranslations('Dashboard');
  const [profile, setProfile] = useState<{ alias: string; email: string; forward_to: string | null; forward_to_recipients: string[]; display_name: string } | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [forwardTo, setForwardTo] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [savingDisplayName, setSavingDisplayName] = useState(false);
  const [displayNameMessage, setDisplayNameMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordMessage, setPasswordMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [signatureEnabled, setSignatureEnabled] = useState(false);
  const [signatureFormat, setSignatureFormat] = useState<'editor' | 'html'>('editor');
  const [signatureEditor, setSignatureEditor] = useState('');
  const [signatureHtml, setSignatureHtml] = useState('');
  const [savingSignature, setSavingSignature] = useState(false);
  const [signatureDirty, setSignatureDirty] = useState(false);
  const [signatureMessage, setSignatureMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const savedSignature = useRef<SignaturePreferences>({ enabled: false, format: 'editor', editor: '', html: '' });

  const updateSignatureDirty = (changes: Partial<SignaturePreferences>) => {
    const current: SignaturePreferences = {
      enabled: changes.enabled ?? signatureEnabled,
      format: changes.format ?? signatureFormat,
      editor: changes.editor ?? signatureEditor,
      html: changes.html ?? signatureHtml,
    };
    const saved = savedSignature.current;
    setSignatureDirty(current.enabled !== saved.enabled || current.format !== saved.format ||
      current.editor !== saved.editor || current.html !== saved.html);
  };

  const forwardingError = (error: string | undefined, fallback: string) => {
    switch (error) {
      case 'Unauthorized': return t('settings.unauthorized');
      case 'Profile not found': return t('settings.profileMissing');
      case 'Authenticated user email is missing': return t('settings.missingEmail');
      case 'Invalid email address': return t('settings.invalidEmail');
      default: return fallback;
    }
  };

  useEffect(() => {
    loadProfile();
  }, []);

  const loadProfile = async () => {
    try {
      setLoading(true);
      
      // Get user ID
      const { data: session } = await authClient.getSession();
      if (session?.user) {
        setUserId(session.user.id);
      }
      
      const response = await fetch('/api/forwarding');
      const data = await parseJsonResponse<{
        success?: boolean;
        error?: string;
        alias?: string;
        email?: string;
        forward_to?: string | null;
        forward_to_recipients?: string[];
        display_name?: string;
      }>(response);

      if (response.ok && data?.success) {
        setProfile({
          alias: data.alias ?? '',
          email: data.email ?? '',
          forward_to: data.forward_to ?? null,
          forward_to_recipients: data.forward_to_recipients ?? (data.forward_to ? [data.forward_to] : []),
          display_name: data.display_name ?? '',
        });
        setDisplayName(data.display_name ?? '');
        setForwardTo((data.forward_to_recipients ?? (data.forward_to ? [data.forward_to] : [])).join('\n'));
        const signatureResponse = await fetch('/api/profile/signature', { cache: 'no-store' });
        if (signatureResponse.ok) {
          const signature = await signatureResponse.json();
          setSignatureEnabled(signature.signature_enabled === true);
          setSignatureFormat(signature.signature_format === 'html' ? 'html' : 'editor');
          setSignatureEditor(typeof signature.signature_editor === 'string' ? signature.signature_editor : '');
          setSignatureHtml(typeof signature.signature_html === 'string' ? signature.signature_html : '');
          savedSignature.current = {
            enabled: signature.signature_enabled === true,
            format: signature.signature_format === 'html' ? 'html' : 'editor',
            editor: typeof signature.signature_editor === 'string' ? signature.signature_editor : '',
            html: typeof signature.signature_html === 'string' ? signature.signature_html : '',
          };
          setSignatureDirty(false);
        }
      } else {
        console.error('Failed to load profile:', data?.error);
        setMessage({ type: 'error', text: forwardingError(data?.error, t('settings.loadError')) });
      }
    } catch (error) {
      console.error('Failed to load profile:', error);
      setMessage({ type: 'error', text: t('settings.loadError') });
    } finally {
      setLoading(false);
    }
  };

  const handleSaveDisplayName = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = displayName.trim();
    if (value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) {
      setDisplayNameMessage({ type: 'error', text: t('settings.displayNameInvalid') });
      return;
    }
    setSavingDisplayName(true);
    setDisplayNameMessage(null);
    try {
      const response = await fetch('/api/profile/display-name', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_name: value }),
      });
      const data = await parseJsonResponse<{ success?: boolean; error?: string }>(response);
      if (response.ok && data?.success) {
        setDisplayName(value);
        setProfile(prev => prev ? { ...prev, display_name: value } : null);
        setDisplayNameMessage({ type: 'success', text: t('settings.displayNameSaved') });
      } else {
        setDisplayNameMessage({ type: 'error', text: data?.error === 'Unauthorized' ? t('settings.unauthorized') : t('settings.displayNameSaveError') });
      }
    } catch {
      setDisplayNameMessage({ type: 'error', text: t('settings.displayNameSaveError') });
    } finally { setSavingDisplayName(false); }
  };

  const handleSaveSignature = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (signatureEditor.length > 32 * 1024 || signatureHtml.length > 32 * 1024 || /[\x00]/.test(signatureEditor + signatureHtml)) {
      setSignatureMessage({ type: 'error', text: t('settings.signatureInvalid') });
      return;
    }
    if (signatureFormat === 'html' && !isValidHtmlFragment(signatureHtml)) {
      setSignatureMessage({ type: 'error', text: t('settings.signatureHtmlInvalid') });
      return;
    }
    setSavingSignature(true);
    setSignatureMessage(null);
    try {
      const response = await fetch('/api/profile/signature', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signature_enabled: signatureEnabled, signature_format: signatureFormat, signature_editor: signatureEditor, signature_html: signatureHtml }),
      });
      const data = await parseJsonResponse<{ success?: boolean }>(response);
      if (response.ok && data?.success) {
        savedSignature.current = { enabled: signatureEnabled, format: signatureFormat, editor: signatureEditor, html: signatureHtml };
        setSignatureDirty(false);
        setSignatureMessage({ type: 'success', text: t('settings.signatureSaved') });
      } else {
        setSignatureMessage({ type: 'error', text: t('settings.signatureSaveError') });
      }
    } catch {
      setSignatureMessage({ type: 'error', text: t('settings.signatureSaveError') });
    } finally { setSavingSignature(false); }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    
    const recipients = parseForwardRecipients(forwardTo);

    if (recipients.some((recipient) => !isValidEmail(recipient))) {
      setMessage({ type: 'error', text: t('settings.invalidEmail') });
      return;
    }
    if (recipients.length > MAX_FORWARD_EMAIL_RECIPIENTS) {
      setMessage({ type: 'error', text: t('settings.tooManyRecipients', { count: MAX_FORWARD_EMAIL_RECIPIENTS }) });
      return;
    }

    setSaving(true);
    setMessage(null);

    try {
      const response = await fetch('/api/forwarding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipients }),
      });

      const data = await parseJsonResponse<{
        success?: boolean;
        error?: string;
        warning?: string;
        details?: string;
      }>(response);

      if (response.ok && data?.success) {
        if (data.warning) console.warn('Forwarding DNS update warning:', data.warning, data.details);
        setMessage({
          type: 'success',
          text: data.warning
            ? t('settings.dnsUpdateWarning')
            : recipients.length
              ? t('settings.forwardingEnabled', { address: profile?.email ?? '', forwardTo: recipients.join(', ') })
              : t('settings.forwardingDisabled'),
        });
        setForwardTo(recipients.join('\n'));
        setProfile(prev => prev ? { ...prev, forward_to: recipients[0] ?? null, forward_to_recipients: recipients } : null);
      } else {
        console.error('Failed to update forwarding:', data?.error);
        setMessage({ type: 'error', text: forwardingError(data?.error, t('settings.updateError')) });
      }
    } catch (error) {
      console.error('Failed to update forwarding:', error);
      setMessage({ type: 'error', text: t('settings.updateError') });
    } finally {
      setSaving(false);
    }
  };

  const handleChangePassword = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (newPassword.length < 8) {
      setPasswordMessage({ type: 'error', text: t('settings.passwordTooShort') });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordMessage({ type: 'error', text: t('settings.passwordsDoNotMatch') });
      return;
    }

    setChangingPassword(true);
    setPasswordMessage(null);
    try {
      const { error } = await authClient.changePassword({
        currentPassword,
        newPassword,
        revokeOtherSessions: true,
      });
      if (error) throw error;
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setPasswordMessage({ type: 'success', text: t('settings.passwordChanged') });
    } catch (error) {
      console.error('Failed to change password:', error);
      setPasswordMessage({ type: 'error', text: t('settings.passwordChangeFailed') });
    } finally {
      setChangingPassword(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (!userId) {
      setMessage({ type: 'error', text: t('settings.userIdError') });
      return;
    }

    setDeleting(true);
    setMessage(null);

    try {
      const response = await fetch('/api/users', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      });

      const data = await parseJsonResponse<{ success?: boolean; error?: string }>(response);

      if (response.ok && data?.success) {
        // Sign out and redirect
        await authClient.signOut();
        router.push('/sign-in');
      } else {
        console.error('Failed to delete account:', data?.error);
        setMessage({
          type: 'error',
          text: data?.error === 'User not found'
            ? t('settings.accountMissing')
            : data?.error === 'Forbidden: You can only delete your own account'
              ? t('settings.deleteForbidden')
              : forwardingError(data?.error, t('settings.deleteError')),
        });
        setDeleting(false);
        setShowDeleteConfirm(false);
      }
    } catch (error) {
      console.error('Failed to delete account:', error);
      setMessage({ type: 'error', text: t('settings.deleteError') });
      setDeleting(false);
      setShowDeleteConfirm(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col h-full">
        <Header title={t('settings.title')} />
        <div className="flex-1 flex items-center justify-center">
          <div className="text-subtle">{t('settings.loading')}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <Header title={t('settings.title')} />
      
      <div className="flex-1 overflow-auto p-4 sm:p-6 lg:p-8 bg-canvas">
        <div className="max-w-2xl mx-auto">
          {/* Profile Info */}
          <div className="appearance-form-panel bg-surface rounded-[var(--appearance-panel-radius)] shadow [html:not([data-appearance=default])_&]:shadow-none p-6 mb-6">
        <h2 className="text-xl appearance-heading mb-4 text-foreground">{t('settings.emailAccount')}</h2>
        <div className="space-y-3">
          <div>
            <label className="text-sm font-medium text-muted dark:text-subtle">{t('settings.alias')}</label>
            <p className="text-lg text-foreground">{profile?.alias}</p>
          </div>
          <div>
            <label className="text-sm font-medium text-muted dark:text-subtle">{t('settings.emailAddress')}</label>
            <p className="text-base text-foreground break-all">{profile?.email}</p>
          </div>
        </div>
        <form onSubmit={handleSaveDisplayName} className="mt-5 space-y-3">
          <div className="appearance-form-field">
            <label htmlFor="display-name" className="block text-sm font-medium text-control dark:text-muted mb-2">{t('settings.displayName')}</label>
            <input id="display-name" type="text" maxLength={200} value={displayName} onChange={event => setDisplayName(event.target.value)} className="w-full border border-border-strong dark:border-control-border appearance-control !px-4 bg-surface dark:bg-surface-raised text-foreground" />
            <p className="mt-1 text-sm text-subtle">{t('settings.displayNameDescription')}</p>
          </div>
          {displayNameMessage && <p role="status" className={`text-sm ${displayNameMessage.type === 'success' ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'}`}>{displayNameMessage.text}</p>}
          <button type="submit" disabled={savingDisplayName} className="appearance-form-action appearance-control !px-6 bg-action text-accent-foreground hover:bg-action-hover disabled:opacity-50 disabled:cursor-not-allowed">{savingDisplayName ? t('settings.saving') : t('settings.saveDisplayName')}</button>
        </form>
      </div>


      <div className="appearance-form-panel bg-surface rounded-[var(--appearance-panel-radius)] shadow [html:not([data-appearance=default])_&]:shadow-none p-6 mb-6">
        <h2 className="text-xl appearance-heading mb-2 text-foreground">{t('settings.signature')}</h2>
        <form onSubmit={handleSaveSignature} className="space-y-4">
          <div className="space-y-2">
            <span id="signature-toggle-label" className="block text-sm font-medium text-foreground">{t('settings.signatureToggle')}</span>
            <button
              type="button"
              role="switch"
              aria-checked={signatureEnabled}
              aria-labelledby="signature-toggle-label"
              onClick={() => { const enabled = !signatureEnabled; setSignatureEnabled(enabled); updateSignatureDirty({ enabled }); }}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-search-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${signatureEnabled ? 'bg-action' : 'bg-border-strong'}`}
            >
              <span className={`inline-block h-4 w-4 rounded-full bg-surface shadow-sm transition-transform ${signatureEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
            <p className="text-sm text-subtle">{t('settings.signatureHtmlNotice')}</p>
          </div>
          <fieldset disabled={!signatureEnabled || savingSignature} className="space-y-3 pt-2 disabled:opacity-50">
            <p className="text-sm font-medium text-foreground">{t('settings.signatureEditLabel')}</p>
            <div className="flex gap-1 rounded-lg bg-surface-raised p-1 w-fit">
              {(['editor', 'html'] as const).map(format => <button key={format} type="button" onClick={() => { setSignatureFormat(format); updateSignatureDirty({ format }); }} aria-pressed={signatureFormat === format} className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${signatureFormat === format ? 'bg-surface text-accent shadow-sm dark:bg-border-strong' : 'text-muted hover:text-foreground'}`}>
                {t(format === 'editor' ? 'settings.signatureEditor' : 'settings.signatureHtml')}
              </button>)}
            </div>
            {signatureFormat === 'editor'
              ? <ComposeRichTextEditor value={signatureEditor} onChangeAction={value => { setSignatureEditor(value); updateSignatureDirty({ editor: value }); }} disabled={!signatureEnabled || savingSignature} label={t('settings.signature')} />
              : <textarea aria-label={t('settings.signature')} rows={8} value={signatureHtml} onChange={event => { const html = event.target.value; setSignatureHtml(html); updateSignatureDirty({ html }); }} className="w-full rounded-lg border border-control-border bg-surface px-4 py-2 font-mono text-sm text-foreground" />}
          </fieldset>
          {signatureMessage && <p role="status" className={`text-sm ${signatureMessage.type === 'success' ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'}`}>{signatureMessage.text}</p>}
          <button type="submit" disabled={savingSignature || !signatureEnabled || !signatureDirty} className={`appearance-form-action appearance-control !px-6 transition-colors disabled:opacity-60 ${signatureDirty && signatureEnabled && !savingSignature ? 'bg-action text-accent-foreground hover:bg-action-hover' : 'bg-control-hover text-subtle'}`}>{savingSignature ? t('settings.saving') : t('settings.saveSignature')}</button>
        </form>
      </div>

      {/* Forwarding Settings */}
      <div className="appearance-form-panel bg-surface rounded-[var(--appearance-panel-radius)] shadow [html:not([data-appearance=default])_&]:shadow-none p-6">
        <h2 className="text-xl appearance-heading mb-4 text-foreground">{t('settings.emailForwarding')}</h2>
        <p className="text-muted dark:text-subtle mb-4">
          {t('settings.forwardingDescription')}
        </p>

        <form onSubmit={handleSave} className="space-y-4">
          <div className="appearance-form-field">
            <label htmlFor="forward_to" className="block text-sm font-medium text-control dark:text-muted mb-2">
              {t('settings.forwardTo')}
            </label>
            <textarea
              id="forward_to"
              value={forwardTo}
              onChange={(event) => setForwardTo(event.target.value)}
              placeholder={t('settings.emailPlaceholder')}
              rows={3}
              className="w-full border border-border-strong dark:border-control-border appearance-control !px-4 focus:ring-2 focus:ring-[var(--appearance-search-focus)] focus:border-[var(--appearance-search-focus)] bg-surface dark:bg-surface-raised text-foreground placeholder:text-subtle dark:placeholder:text-subtle"
            />
          </div>

          {message && (
            <div
              className={`p-4 rounded-lg ${
                message.type === 'success'
                  ? 'bg-green-50 dark:bg-green-900/20 text-green-800 dark:text-green-400 border border-green-200 dark:border-green-800'
                  : 'bg-red-50 dark:bg-red-900/20 text-red-800 dark:text-red-400 border border-red-200 dark:border-red-800'
              }`}
            >
              {message.text}
            </div>
          )}

          <div className="appearance-form-action flex flex-col sm:flex-row gap-3">
            <button
              type="submit"
              disabled={saving}
              className="appearance-control !px-6 bg-action text-accent-foreground hover:bg-action-hover disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? t('settings.saving') : t('settings.saveChanges')}
            </button>
          </div>
        </form>

        {profile && profile.forward_to_recipients.length > 0 && (
          <div className="mt-6 p-4 bg-accent-soft dark:bg-accent-subtle border border-accent-soft dark:border-accent-soft rounded-lg">
            <p className="text-sm text-accent-strong dark:text-accent-strong">
              {t.rich('settings.activeForwarding', {
                strong: (chunks) => <strong>{chunks}</strong>,
                email: (chunks) => <span className="font-mono">{chunks}</span>,
                destination: (chunks) => <span className="font-mono">{chunks}</span>,
                address: profile.email,
                forwardTo: profile.forward_to_recipients.join(', '),
              })}
            </p>
          </div>
        )}
      </div>


      {/* Password Settings */}
      <div className="appearance-form-panel mt-6 bg-surface rounded-[var(--appearance-panel-radius)] shadow [html:not([data-appearance=default])_&]:shadow-none p-6">
        <h2 className="text-xl appearance-heading mb-4 text-foreground">{t('settings.security')}</h2>
        <form onSubmit={handleChangePassword} className="space-y-4">
          {passwordMessage && (
            <p role="status" className={`text-sm ${passwordMessage.type === 'success' ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'}`}>
              {passwordMessage.text}
            </p>
          )}
          <div className="appearance-form-field">
            <label htmlFor="current-password" className="block text-sm font-medium text-control dark:text-muted mb-2">{t('settings.currentPassword')}</label>
            <input id="current-password" type="password" autoComplete="current-password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} className="w-full border border-border-strong dark:border-control-border appearance-control !px-4 bg-surface dark:bg-surface-raised text-foreground" />
          </div>
          <div className="appearance-form-field">
            <label htmlFor="new-password" className="block text-sm font-medium text-control dark:text-muted mb-2">{t('settings.newPassword')}</label>
            <input id="new-password" type="password" minLength={8} autoComplete="new-password" required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} className="w-full border border-border-strong dark:border-control-border appearance-control !px-4 bg-surface dark:bg-surface-raised text-foreground" />
          </div>
          <div className="appearance-form-field">
            <label htmlFor="confirm-new-password" className="block text-sm font-medium text-control dark:text-muted mb-2">{t('settings.confirmNewPassword')}</label>
            <input id="confirm-new-password" type="password" minLength={8} autoComplete="new-password" required value={confirmNewPassword} onChange={(event) => setConfirmNewPassword(event.target.value)} className="w-full border border-border-strong dark:border-control-border appearance-control !px-4 bg-surface dark:bg-surface-raised text-foreground" />
          </div>
          <button type="submit" disabled={changingPassword} className="appearance-form-action appearance-control !px-6 bg-action text-accent-foreground hover:bg-action-hover disabled:opacity-50 disabled:cursor-not-allowed">
            {changingPassword ? t('settings.changingPassword') : t('settings.changePassword')}
          </button>
        </form>
      </div>

      {/* Danger Zone */}
      <div className="appearance-danger-zone mt-8 bg-surface rounded-[var(--appearance-panel-radius)] shadow [html:not([data-appearance=default])_&]:shadow-none p-6 border border-red-600 dark:border-red-800">
        <h2 className="appearance-danger-heading text-xl appearance-heading text-red-600 dark:text-red-500 mb-4">{t('settings.dangerZone')}</h2>
        <p className="text-muted dark:text-subtle mb-4">
          {t('settings.dangerDescription')}
        </p>

        {!showDeleteConfirm ? (
          <button
            onClick={() => setShowDeleteConfirm(true)}
            disabled={deleting}
            className="appearance-danger-action appearance-control !px-6 bg-red-600 dark:bg-red-800 text-white dark:text-foreground hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {t('settings.deleteAccount')}
          </button>
        ) : (
          <div className="space-y-4">
            <div className="appearance-danger-warning p-4 bg-red-50 dark:bg-red-900/20 border border-red-300 dark:border-red-800 rounded-lg">
              <p className="appearance-danger-warning-title text-sm text-red-800 dark:text-red-400 font-semibold mb-2">
                ⚠️ {t('settings.confirmQuestion')}
              </p>
              <p className="appearance-danger-warning-text text-sm text-red-700 dark:text-red-400">
                {t.rich('settings.confirmDescription', {
                  email: (chunks) => <span className="font-mono">{chunks}</span>,
                  address: profile?.email ?? '',
                })}
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-3">
              <button
                onClick={handleDeleteAccount}
                disabled={deleting}
                className="appearance-danger-action appearance-control !px-6 bg-red-600 dark:bg-red-800 text-white dark:text-foreground hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed font-semibold"
              >
                {deleting ? t('settings.deleting') : t('settings.confirmDelete')}
              </button>
              <button
                onClick={() => setShowDeleteConfirm(false)}
                disabled={deleting}
                className="appearance-control !px-6 bg-border dark:bg-surface-raised text-control dark:text-muted hover:bg-border-strong dark:hover:bg-border-strong disabled:opacity-50"
              >
                {t('settings.cancel')}
              </button>
            </div>
          </div>
        )}
        </div>
        </div>
      </div>
    </div>
  );
}
