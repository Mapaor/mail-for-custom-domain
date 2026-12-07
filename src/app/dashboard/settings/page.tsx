'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { authClient } from '@/lib/auth/client';
import Header from '@/components/Header';


const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const isValidEmail = (email: string): boolean => {
  return EMAIL_REGEX.test(email);
};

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
  const [profile, setProfile] = useState<{ alias: string; email: string; forward_to: string | null } | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [forwardTo, setForwardTo] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);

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
      }>(response);

      if (response.ok && data?.success) {
        setProfile({
          alias: data.alias ?? '',
          email: data.email ?? '',
          forward_to: data.forward_to ?? null,
        });
        setForwardTo(data.forward_to || '');
      } else {
        setMessage({ type: 'error', text: data?.error || 'Failed to load profile' });
      }
    } catch (error) {
      console.error('Failed to load profile:', error);
      setMessage({ type: 'error', text: 'Failed to load profile' });
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    
    const normalizedForwardTo = forwardTo.trim();

    if (normalizedForwardTo && !isValidEmail(normalizedForwardTo)) {
      setMessage({ type: 'error', text: 'Please enter a valid email address' });
      return;
    }

    setSaving(true);
    setMessage(null);

    try {
      const response = await fetch('/api/forwarding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forward_to: normalizedForwardTo }),
      });

      const data = await parseJsonResponse<{
        success?: boolean;
        error?: string;
        warning?: string;
        message?: string;
      }>(response);

      if (response.ok && data?.success) {
        setMessage({ 
          type: 'success', 
          text: data.warning || data.message || 'Forwarding updated successfully' 
        });
        setForwardTo(normalizedForwardTo);
        setProfile(prev => prev ? { ...prev, forward_to: normalizedForwardTo || null } : null);
      } else {
        setMessage({ type: 'error', text: data?.error || 'Failed to update forwarding' });
      }
    } catch (error) {
      console.error('Failed to update forwarding:', error);
      setMessage({ type: 'error', text: 'Failed to update forwarding' });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (!userId) {
      setMessage({ type: 'error', text: 'User ID not found' });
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
        setMessage({ type: 'error', text: data?.error || 'Failed to delete account' });
        setDeleting(false);
        setShowDeleteConfirm(false);
      }
    } catch (error) {
      console.error('Failed to delete account:', error);
      setMessage({ type: 'error', text: 'Failed to delete account' });
      setDeleting(false);
      setShowDeleteConfirm(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col h-full">
        <Header title="Settings" />
        <div className="flex-1 flex items-center justify-center">
          <div className="text-gray-500">Loading settings...</div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <Header title="Settings" />
      
      <div className="flex-1 overflow-auto p-4 sm:p-6 lg:p-8 bg-gray-50 dark:bg-gray-900">
        <div className="max-w-2xl mx-auto">
          {/* Profile Info */}
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6 mb-6">
        <h2 className="text-xl font-semibold mb-4 text-gray-900 dark:text-white">Email Account</h2>
        <div className="space-y-3">
          <div>
            <label className="text-sm font-medium text-gray-600 dark:text-gray-400">Alias</label>
            <p className="text-lg text-gray-900 dark:text-white">{profile?.alias}</p>
          </div>
          <div>
            <label className="text-sm font-medium text-gray-600 dark:text-gray-400">Email Address</label>
            <p className="text-lg font-mono text-gray-900 dark:text-white">{profile?.email}</p>
          </div>
        </div>
      </div>

      {/* Forwarding Settings */}
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6">
        <h2 className="text-xl font-semibold mb-4 text-gray-900 dark:text-white">Email Forwarding</h2>
        <p className="text-gray-600 dark:text-gray-400 mb-4">
          Optionally send a copy of incoming emails to a personal inbox. Emails will still appear in this app when forwarding is off.
        </p>

        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label htmlFor="forward_to" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
              Forward To (optional)
            </label>
            <input
              type="email"
              id="forward_to"
              value={forwardTo}
              onChange={(e) => setForwardTo(e.target.value)}
              placeholder="your-email@example.com"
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
              disabled={saving || (!!forwardTo.trim() && !isValidEmail(forwardTo.trim()))}
              className="px-6 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>

        {profile?.forward_to && (
          <div className="mt-6 p-4 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg">
            <p className="text-sm text-blue-800 dark:text-blue-400">
              <strong>Active:</strong> Emails sent to <span className="font-mono">{profile.email}</span> will also be forwarded to{' '}
              <span className="font-mono">{profile.forward_to}</span>
            </p>
          </div>
        )}
      </div>

      {/* Info Box */}
      <div className="mt-6 p-4 bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg">
        <h3 className="font-semibold mb-2 text-gray-900 dark:text-white">How it works</h3>
        <ul className="list-disc list-inside space-y-1 text-sm text-gray-600 dark:text-gray-400">
          <li>Incoming emails are stored in your app inbox whether or not personal forwarding is enabled</li>
          <li>When enabled, a copy is also sent to your personal inbox</li>
          <li>Forwarding changes use DNS configuration and may take a few minutes to propagate</li>
        </ul>
      </div>

      {/* Danger Zone */}
      <div className="mt-8 bg-white dark:bg-gray-800 rounded-lg shadow p-6 border border-red-600 dark:border-red-800">
        <h2 className="text-xl font-semibold text-red-600 dark:text-red-500 mb-4">Danger Zone</h2>
        <p className="text-gray-600 dark:text-gray-400 mb-4">
          Permanently delete your account and all associated data. This action cannot be undone.
        </p>

        {!showDeleteConfirm ? (
          <button
            onClick={() => setShowDeleteConfirm(true)}
            disabled={deleting}
            className="px-6 py-2 bg-red-600 dark:bg-red-800 text-white rounded-lg hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Delete Account
          </button>
        ) : (
          <div className="space-y-4">
            <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-300 dark:border-red-800 rounded-lg">
              <p className="text-sm text-red-800 dark:text-red-400 font-semibold mb-2">
                ⚠️ Are you absolutely sure?
              </p>
              <p className="text-sm text-red-700 dark:text-red-400">
                This will permanently delete your account <span className="font-mono">{profile?.email}</span>, 
                all your emails, and remove your DNS records. This action cannot be undone.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-3">
              <button
                onClick={handleDeleteAccount}
                disabled={deleting}
                className="px-6 py-2 bg-red-600 dark:bg-red-800 text-white rounded-lg hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed font-semibold"
              >
                {deleting ? 'Deleting...' : 'Yes, Delete My Account'}
              </button>
              <button
                onClick={() => setShowDeleteConfirm(false)}
                disabled={deleting}
                className="px-6 py-2 bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 disabled:opacity-50"
              >
                Cancel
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
