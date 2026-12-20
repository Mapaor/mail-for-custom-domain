'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { authClient } from '@/lib/auth/client';
import Header from '@/components/Header';
import { MAX_FORWARD_EMAIL_RECIPIENTS } from '@/lib/forward-email-rules';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const isValidEmail = (email: string): boolean => EMAIL_REGEX.test(email);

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
          <div className="text-gray-500">{t('settings.loading')}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <Header title={t('settings.title')} />
      
      <div className="flex-1 overflow-auto p-4 sm:p-6 lg:p-8 bg-gray-50 dark:bg-gray-900">
        <div className="max-w-2xl mx-auto">
          {/* Profile Info */}
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6 mb-6">
        <h2 className="text-xl font-semibold mb-4 text-gray-900 dark:text-white">{t('settings.emailAccount')}</h2>
        <div className="space-y-3">
          <div>
            <label className="text-sm font-medium text-gray-600 dark:text-gray-400">{t('settings.alias')}</label>
            <p className="text-lg text-gray-900 dark:text-white">{profile?.alias}</p>
          </div>
          <div>
            <label className="text-sm font-medium text-gray-600 dark:text-gray-400">{t('settings.emailAddress')}</label>
            <p className="text-lg font-mono text-gray-900 dark:text-white">{profile?.email}</p>
          </div>
        </div>
        <form onSubmit={handleSaveDisplayName} className="mt-5 space-y-3">
          <div>
            <label htmlFor="display-name" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">{t('settings.displayName')}</label>
            <input id="display-name" type="text" maxLength={200} value={displayName} onChange={event => setDisplayName(event.target.value)} className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white" />
            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">{t('settings.displayNameDescription')}</p>
          </div>
          {displayNameMessage && <p role="status" className={`text-sm ${displayNameMessage.type === 'success' ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'}`}>{displayNameMessage.text}</p>}
          <button type="submit" disabled={savingDisplayName} className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed">{savingDisplayName ? t('settings.saving') : t('settings.saveDisplayName')}</button>
        </form>
      </div>


      {/* Forwarding Settings */}
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6">
        <h2 className="text-xl font-semibold mb-4 text-gray-900 dark:text-white">{t('settings.emailForwarding')}</h2>
        <p className="text-gray-600 dark:text-gray-400 mb-4">
          {t('settings.forwardingDescription')}
        </p>

        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label htmlFor="forward_to" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
              {t('settings.forwardTo')}
            </label>
            <textarea
              id="forward_to"
              value={forwardTo}
              onChange={(event) => setForwardTo(event.target.value)}
              placeholder={t('settings.emailPlaceholder')}
              rows={3}
              className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400"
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

          <div className="flex flex-col sm:flex-row gap-3">
            <button
              type="submit"
              disabled={saving}
              className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? t('settings.saving') : t('settings.saveChanges')}
            </button>
          </div>
        </form>

        {profile && profile.forward_to_recipients.length > 0 && (
          <div className="mt-6 p-4 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg">
            <p className="text-sm text-blue-800 dark:text-blue-400">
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

      {/* Info Box */}
      <div className="mt-6 p-4 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg">
        <h3 className="font-semibold mb-2 text-gray-900 dark:text-white">{t('settings.howItWorks')}</h3>
        <ul className="list-disc list-inside space-y-1 text-sm text-gray-600 dark:text-gray-400">
          <li>{t('settings.inboxStored')}</li>
          <li>{t('settings.copySent')}</li>
          <li>{t('settings.dnsPropagation')}</li>
        </ul>
      </div>

      {/* Password Settings */}
      <div className="mt-6 bg-white dark:bg-gray-800 rounded-lg shadow p-6">
        <h2 className="text-xl font-semibold mb-4 text-gray-900 dark:text-white">{t('settings.security')}</h2>
        <form onSubmit={handleChangePassword} className="space-y-4">
          {passwordMessage && (
            <p role="status" className={`text-sm ${passwordMessage.type === 'success' ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'}`}>
              {passwordMessage.text}
            </p>
          )}
          <div>
            <label htmlFor="current-password" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">{t('settings.currentPassword')}</label>
            <input id="current-password" type="password" autoComplete="current-password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white" />
          </div>
          <div>
            <label htmlFor="new-password" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">{t('settings.newPassword')}</label>
            <input id="new-password" type="password" minLength={8} autoComplete="new-password" required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white" />
          </div>
          <div>
            <label htmlFor="confirm-new-password" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">{t('settings.confirmNewPassword')}</label>
            <input id="confirm-new-password" type="password" minLength={8} autoComplete="new-password" required value={confirmNewPassword} onChange={(event) => setConfirmNewPassword(event.target.value)} className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white" />
          </div>
          <button type="submit" disabled={changingPassword} className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed">
            {changingPassword ? t('settings.changingPassword') : t('settings.changePassword')}
          </button>
        </form>
      </div>

      {/* Danger Zone */}
      <div className="mt-8 bg-white dark:bg-gray-800 rounded-lg shadow p-6 border border-red-600 dark:border-red-800">
        <h2 className="text-xl font-semibold text-red-600 dark:text-red-500 mb-4">{t('settings.dangerZone')}</h2>
        <p className="text-gray-600 dark:text-gray-400 mb-4">
          {t('settings.dangerDescription')}
        </p>

        {!showDeleteConfirm ? (
          <button
            onClick={() => setShowDeleteConfirm(true)}
            disabled={deleting}
            className="px-6 py-2 bg-red-600 dark:bg-red-800 text-white rounded-lg hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {t('settings.deleteAccount')}
          </button>
        ) : (
          <div className="space-y-4">
            <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-300 dark:border-red-800 rounded-lg">
              <p className="text-sm text-red-800 dark:text-red-400 font-semibold mb-2">
                ⚠️ {t('settings.confirmQuestion')}
              </p>
              <p className="text-sm text-red-700 dark:text-red-400">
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
                className="px-6 py-2 bg-red-600 dark:bg-red-800 text-white rounded-lg hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed font-semibold"
              >
                {deleting ? t('settings.deleting') : t('settings.confirmDelete')}
              </button>
              <button
                onClick={() => setShowDeleteConfirm(false)}
                disabled={deleting}
                className="px-6 py-2 bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 disabled:opacity-50"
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
