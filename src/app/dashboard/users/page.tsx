'use client';

import { useState, useEffect } from 'react';
import Header from '@/components/Header';
import { useLocale, useTranslations } from 'next-intl';
import { Users, Trash2, Shield, User as UserIcon, Mail, Calendar, AlertTriangle } from 'lucide-react';

interface UserProfile {
  id: string;
  alias: string;
  email: string;
  forward_to: string | null;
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
          <div className="text-gray-500">{t('users.loading')}</div>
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
      
      <div className="flex-1 overflow-auto p-4 sm:p-6 lg:p-8 bg-gray-50 dark:bg-gray-900">
        <div className="max-w-6xl mx-auto">
          {/* Info Card */}
          <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4 mb-6">
            <div className="flex items-start gap-3">
              {/* <Users className="w-5 h-5 text-blue-600 dark:text-blue-400 mt-0.5 shrink-0" /> */}
              <div>
                {/* <h3 className="font-semibold text-blue-900 dark:text-blue-300 mb-1">User Management</h3> */}
                <p className="text-sm text-blue-800 dark:text-blue-400">
                  {t('users.description')}
                </p>
              </div>
            </div>
          </div>

          {/* Error Message */}
          {error && (
            <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4 mb-6">
              <div className="flex items-start gap-2 text-red-700 dark:text-red-400">
                <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                <p className="text-sm">{error}</p>
              </div>
            </div>
          )}

          {/* Statistics */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
            <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-blue-100 dark:bg-blue-900/30 rounded-lg">
                  <Users className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                </div>
                <div>
                  <p className="text-sm text-gray-600 dark:text-gray-400">{t('users.totalUsers')}</p>
                  <p className="text-2xl font-bold text-gray-900 dark:text-white">{users.length}</p>
                </div>
              </div>
            </div>

            <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-purple-100 dark:bg-purple-900/30 rounded-lg">
                  <Shield className="w-5 h-5 text-purple-600 dark:text-purple-400" />
                </div>
                <div>
                  <p className="text-sm text-gray-600 dark:text-gray-400">{t('users.admins')}</p>
                  <p className="text-2xl font-bold text-gray-900 dark:text-white">{adminUsers.length}</p>
                </div>
              </div>
            </div>

            <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-green-100 dark:bg-green-900/30 rounded-lg">
                  <UserIcon className="w-5 h-5 text-green-600 dark:text-green-400" />
                </div>
                <div>
                  <p className="text-sm text-gray-600 dark:text-gray-400">{t('users.regularUsers')}</p>
                  <p className="text-2xl font-bold text-gray-900 dark:text-white">{regularUsers.length}</p>
                </div>
              </div>
            </div>
          </div>

          {/* Users Table */}
          <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-gray-50 dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700">
                  <tr>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      {t('users.user')}
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      {t('users.email')}
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      {t('users.forwardTo')}
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      {t('users.role')}
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      {t('users.created')}
                    </th>
                    <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      {t('users.actions')}
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-white dark:bg-gray-800 divide-y divide-gray-200 dark:divide-gray-700">
                  {users.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-6 py-8 text-center text-gray-500 dark:text-gray-400">
                        {t('users.noUsers')}
                      </td>
                    </tr>
                  ) : (
                    users.map((user) => (
                      <tr key={user.id} className="hover:bg-gray-50 dark:hover:bg-gray-700">
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            {user.role === 'admin' ? (
                              <Shield className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                            ) : (
                              <UserIcon className="w-4 h-4 text-gray-400 dark:text-gray-500" />
                            )}
                            <span className="text-sm font-medium text-gray-900 dark:text-white">
                              {user.alias}
                            </span>
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
                            <Mail className="w-4 h-4" />
                            {user.email}
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-600 dark:text-gray-400">
                          {user.forward_to || (
                            <span className="text-gray-400 dark:text-gray-500 italic">{t('users.none')}</span>
                          )}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          {user.role === 'admin' ? (
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-purple-100 dark:bg-purple-900/30 text-purple-800 dark:text-purple-400">
                              {t('users.admin')}
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-300">
                              {t('users.user')}
                            </span>
                          )}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-600 dark:text-gray-400">
                          <div className="flex items-center gap-2">
                            <Calendar className="w-4 h-4" />
                            {new Date(user.created_at).toLocaleDateString(locale)}
                          </div>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                          {user.role === 'user' && (
                            <>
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
                            </>
                          )}
                          {user.role === 'admin' && (
                            <span className="text-xs text-gray-400 dark:text-gray-500 italic">{t('users.protected')}</span>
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
          <div className="mt-6 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-4">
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
