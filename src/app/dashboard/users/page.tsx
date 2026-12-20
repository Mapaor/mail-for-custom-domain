'use client';

import { useState, useEffect } from 'react';
import Header from '@/components/Header';
import { useLocale, useTranslations } from 'next-intl';
import { Users, Trash2, Shield, User as UserIcon, Mail, Calendar, AlertTriangle, KeyRound, Copy } from 'lucide-react';
import { authClient } from '@/lib/auth/client';

interface UserProfile {
  id: string;
  alias: string;
  email: string;
  forward_to: string | null;
  forward_to_recipients?: string[];
  role: 'admin' | 'user';
  created_at: string;
  updated_at: string;
}

export default function UserManagementPage() {
  const t = useTranslations('Dashboard');
  const locale = useLocale();
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<string | null>(null);
  const [resettingUserId, setResettingUserId] = useState<string | null>(null);
  const [temporaryPasswords, setTemporaryPasswords] = useState<Record<string, string>>({});
  const [copiedPasswordUserId, setCopiedPasswordUserId] = useState<string | null>(null);

  const fetchUsers = async (showRefreshing = false) => {
    if (showRefreshing) setIsRefreshing(true);
    else setIsLoading(true);
    setError(null);

    try {
      const response = await fetch('/api/users');
      const data = await response.json();
      
      if (data.success) {
        setUsers(data.users);
      } else {
        console.error('Failed to fetch users:', data.error);
        setError(data.error === 'Unauthorized'
          ? t('users.unauthorized')
          : data.error === 'Forbidden: Admin access required'
            ? t('users.adminRequired')
            : t('users.fetchError'));
      }
    } catch (err) {
      setError(t('users.connectionError'));
      console.error('Error fetching users:', err);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  };

  const handleResetPassword = async (user: UserProfile) => {
    if (!window.confirm(t('users.temporaryPasswordWarning'))) return;
    setResettingUserId(user.id);
    setError(null);
    try {
      const randomBytes = new Uint8Array(24);
      window.crypto.getRandomValues(randomBytes);
      const temporaryPassword = Array.from(randomBytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
      const { error: resetError } = await authClient.admin.setUserPassword({
        userId: user.id,
        newPassword: temporaryPassword,
      });
      if (resetError) throw resetError;
      setTemporaryPasswords((current) => ({ ...current, [user.id]: temporaryPassword }));
    } catch (resetError) {
      console.error('Failed to reset user password:', resetError);
      setError(t('users.passwordResetError'));
    } finally {
      setResettingUserId(null);
    }
  };

  const handleCopyTemporaryPassword = async (userId: string) => {
    const password = temporaryPasswords[userId];
    if (!password) return;
    try {
      await navigator.clipboard.writeText(password);
      setCopiedPasswordUserId(userId);
      window.setTimeout(() => setCopiedPasswordUserId(null), 2000);
    } catch (copyError) {
      console.error('Could not copy temporary password:', copyError);
      setError(t('users.passwordResetError'));
    }
  };

  const handleDeleteUser = async (userId: string) => {
    setDeletingUserId(userId);
    setError(null);

    try {
      const response = await fetch('/api/users', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ userId }),
      });

      const data = await response.json();

      if (data.success) {
        // Remove user from local state
        setUsers(users.filter(u => u.id !== userId));
        setShowDeleteConfirm(null);
        
        // Show warning if DNS deletion failed
        if (!data.dnsDeleted && data.dnsError) {
          console.error('User DNS cleanup failed:', data.dnsError);
          setError(t('users.dnsCleanupError'));
        }
      } else {
        console.error('Failed to delete user:', data.error);
        setError(data.error === 'Unauthorized'
          ? t('users.unauthorized')
          : data.error === 'User not found'
            ? t('users.userMissing')
            : data.error === 'Cannot delete other admin accounts'
              ? t('users.adminDeleteError')
              : data.error === 'Forbidden: You can only delete your own account'
                ? t('users.deleteForbidden')
                : data.error === 'User ID is required'
                  ? t('users.userIdError')
                  : t('users.deleteError'));
      }
    } catch (err) {
      setError(t('users.deletingError'));
      console.error('Error deleting user:', err);
    } finally {
      setDeletingUserId(null);
    }
  };

  useEffect(() => {
    fetchUsers();
  }, []);

  useEffect(() => {
    if (!showDeleteConfirm || deletingUserId === showDeleteConfirm) return;

    const timeout = window.setTimeout(() => setShowDeleteConfirm(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [showDeleteConfirm, deletingUserId]);

  if (isLoading) {
    return (
      <div className="flex flex-col h-full">
        <Header title={t('users.title')} />
        <div className="flex-1 flex items-center justify-center">
          <div className="text-subtle">{t('users.loading')}</div>
        </div>
      </div>
    );
  }

  const regularUsers = users.filter(u => u.role === 'user');
  const adminUsers = users.filter(u => u.role === 'admin');

  return (
    <div className="flex flex-col h-full">
      <Header 
        title={t('users.title')}
        onRefresh={() => fetchUsers(true)} 
        isRefreshing={isRefreshing}
      />
      
      <div className="flex-1 overflow-auto p-4 sm:p-6 lg:p-8 bg-canvas">
        <div className="max-w-6xl mx-auto">
          {/* Info Card */}
          <div className="bg-accent-soft dark:bg-accent-subtle border border-accent-soft dark:border-accent-soft rounded-[var(--appearance-panel-radius)] p-4 mb-6">
            <div className="flex items-start gap-3">
              {/* <Users className="w-5 h-5 text-action dark:text-accent-strong mt-0.5 shrink-0" /> */}
              <div>
                {/* <h3 className="font-semibold text-accent-strong mb-1">User Management</h3> */}
                <p className="text-sm text-accent-strong dark:text-accent-strong">
                  {t('users.description')}
                </p>
              </div>
            </div>
          </div>

          {/* Error Message */}
          {error && (
            <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-[var(--appearance-panel-radius)] p-4 mb-6">
              <div className="flex items-start gap-2 text-red-700 dark:text-red-400">
                <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                <p className="text-sm">{error}</p>
              </div>
            </div>
          )}

          {/* Statistics */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
            <div className="bg-surface border border-border rounded-[var(--appearance-panel-radius)] p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-accent-soft dark:bg-accent-subtle rounded-lg">
                  <Users className="w-5 h-5 text-action dark:text-accent-strong" />
                </div>
                <div>
                  <p className="text-sm text-muted dark:text-subtle">{t('users.totalUsers')}</p>
                  <p className="text-2xl font-bold text-foreground">{users.length}</p>
                </div>
              </div>
            </div>

            <div className="bg-surface border border-border rounded-[var(--appearance-panel-radius)] p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-purple-100 dark:bg-purple-900/30 rounded-lg">
                  <Shield className="w-5 h-5 text-purple-600 dark:text-purple-400" />
                </div>
                <div>
                  <p className="text-sm text-muted dark:text-subtle">{t('users.admins')}</p>
                  <p className="text-2xl font-bold text-foreground">{adminUsers.length}</p>
                </div>
              </div>
            </div>

            <div className="bg-surface border border-border rounded-[var(--appearance-panel-radius)] p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-green-100 dark:bg-green-900/30 rounded-lg">
                  <UserIcon className="w-5 h-5 text-green-600 dark:text-green-400" />
                </div>
                <div>
                  <p className="text-sm text-muted dark:text-subtle">{t('users.regularUsers')}</p>
                  <p className="text-2xl font-bold text-foreground">{regularUsers.length}</p>
                </div>
              </div>
            </div>
          </div>

          {/* Users Table */}
          <div className="bg-surface border border-border rounded-[var(--appearance-panel-radius)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="appearance-data-table w-full">
                <thead className="bg-canvas border-b border-border">
                  <tr>
                    <th className="px-6 py-3 text-left text-xs font-medium text-subtle uppercase tracking-wider">
                      {t('users.user')}
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-subtle uppercase tracking-wider">
                      {t('users.email')}
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-subtle uppercase tracking-wider">
                      {t('users.forwardTo')}
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-subtle uppercase tracking-wider">
                      {t('users.role')}
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-subtle uppercase tracking-wider">
                      {t('users.created')}
                    </th>
                    <th className="px-6 py-3 text-right text-xs font-medium text-subtle uppercase tracking-wider">
                      {t('users.actions')}
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-surface divide-y divide-border">
                  {users.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-6 py-8 text-center text-subtle">
                        {t('users.noUsers')}
                      </td>
                    </tr>
                  ) : (
                    users.map((user) => (
                      <tr key={user.id} className="hover:bg-control-hover dark:hover:bg-surface-raised">
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            {user.role === 'admin' ? (
                              <Shield className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                            ) : (
                              <UserIcon className="w-4 h-4 text-dim" />
                            )}
                            <span className="text-sm font-medium text-foreground">
                              {user.alias}
                            </span>
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="flex items-center gap-2 text-sm text-muted dark:text-subtle">
                            <Mail className="w-4 h-4" />
                            {user.email}
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-muted dark:text-subtle">
                          {(user.forward_to_recipients?.length ? user.forward_to_recipients.join(', ') : user.forward_to) || (
                            <span className="text-dim italic">{t('users.none')}</span>
                          )}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          {user.role === 'admin' ? (
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-purple-100 dark:bg-purple-900/30 text-purple-800 dark:text-purple-400">
                              {t('users.admin')}
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-surface-raised dark:bg-surface-raised text-[var(--appearance-control)] dark:text-muted">
                              {t('users.user')}
                            </span>
                          )}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-muted dark:text-subtle">
                          <div className="flex items-center gap-2">
                            <Calendar className="w-4 h-4" />
                            {new Date(user.created_at).toLocaleDateString(locale)}
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                          {user.role === 'user' && (
                            <>
                              <button
                                onClick={() => handleResetPassword(user)}
                                disabled={resettingUserId !== null || deletingUserId !== null}
                                className="inline-flex items-center gap-1 px-3 py-1 text-action dark:text-accent-strong hover:bg-accent-soft dark:hover:bg-accent-subtle rounded disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                <KeyRound className="w-4 h-4" />
                                {resettingUserId === user.id ? t('users.resettingPassword') : t('users.resetPassword')}
                              </button>
                              {showDeleteConfirm === user.id ? (
                                <button
                                  onClick={() => handleDeleteUser(user.id)}
                                  disabled={deletingUserId === user.id}
                                  className="inline-flex items-center gap-1 px-3 py-1 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 rounded disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                  <Trash2 className="w-4 h-4" />
                                  {deletingUserId === user.id ? t('users.deleting') : t('users.confirm')}
                                </button>
                              ) : (
                                <button
                                  onClick={() => setShowDeleteConfirm(user.id)}
                                  disabled={deletingUserId !== null}
                                  className="inline-flex items-center gap-1 px-3 py-1 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 rounded disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                  <Trash2 className="w-4 h-4" />
                                  {t('users.delete')}
                                </button>
                              )}
                              {temporaryPasswords[user.id] && (
                                <div className="mt-2 max-w-sm ml-auto text-left whitespace-normal rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-3">
                                  <p className="text-xs font-semibold text-amber-900 dark:text-amber-300">{t('users.temporaryPassword', { alias: user.alias })}</p>
                                  <p className="my-2 break-all font-mono text-xs text-foreground">{temporaryPasswords[user.id]}</p>
                                  <p className="mb-2 text-xs text-amber-800 dark:text-amber-400">{t('users.temporaryPasswordWarning')}</p>
                                  <button onClick={() => handleCopyTemporaryPassword(user.id)} className="inline-flex items-center gap-1 text-xs text-action dark:text-accent-strong hover:underline">
                                    <Copy className="w-3 h-3" />
                                    {copiedPasswordUserId === user.id ? t('users.passwordCopied') : t('users.copyPassword')}
                                  </button>
                                </div>
                              )}
                            </>
                          )}
                          {user.role === 'admin' && (
                            <span className="text-xs text-dim italic">{t('users.protected')}</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Warning Note */}
          <div className="mt-6 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-[var(--appearance-panel-radius)] p-4">
            <div className="flex items-start gap-3">
              {/* <AlertTriangle className="w-5 h-5 text-yellow-600 dark:text-yellow-500 mt-0.5 shrink-0" /> */}
              <div>
                <h4 className="font-semibold text-yellow-900 dark:text-yellow-500 mb-1">{t('users.warningNote')}</h4>
                <ul className="text-sm text-yellow-800 dark:text-yellow-600 space-y-1 list-disc list-inside">
                  <li>{t('users.warningAccount')}</li>
                  <li>{t('users.warningDns')}</li>
                  <li>{t('users.warningAdmin')}</li>
                  <li>{t('users.warningIrreversible')}</li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
