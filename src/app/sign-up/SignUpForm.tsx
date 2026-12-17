'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { authClient } from '@/lib/auth/client';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Lock, User, AlertCircle, Forward, Eye, EyeOff } from 'lucide-react';

const APEX_DOMAIN = process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com';
const PASSPHRASE_HINT = process.env.NEXT_PUBLIC_PASSPHRASE_HINT;

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/**
 * Sign Up Form Component - Client Component
 * Handles all interactive form logic including alias checking and user creation
 */
interface SignUpFormProps {
  invitationMode?: boolean;
}

interface AliasInvitationData {
  alias: string;
  emailRecipients: string[];
}

export default function SignUpForm({ invitationMode = false }: SignUpFormProps) {
  const t = useTranslations('Auth');
  const [alias, setAlias] = useState('');
  const [invitation, setInvitation] = useState<AliasInvitationData | null>(null);
  const invitationTokenRef = useRef<string | null>(null);
  const [invitationLoading, setInvitationLoading] = useState(invitationMode);
  const [invitationSetupPending, setInvitationSetupPending] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [forwardTo, setForwardTo] = useState('');
  const [orgPassphrase, setOrgPassphrase] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dnsWarning, setDnsWarning] = useState<string | null>(null);
  const [aliasStatus, setAliasStatus] = useState<'idle' | 'checking' | 'available' | 'configured' | 'taken' | 'error'>('idle');
  const [aliasMessage, setAliasMessage] = useState<string | null>(null);
  const router = useRouter();

  const checkAliasAvailability = useCallback(async (value: string, signal?: AbortSignal) => {
    const sanitized = value.toLowerCase().replace(/[^a-z0-9.-]/g, '');

    if (sanitized.length < 2) {
      return { status: 'idle' as const, message: null };
    }

    const response = await fetch(`/api/alias-availability?alias=${encodeURIComponent(sanitized)}`, {
      signal,
    });

    const data = await response.json();

    if (!response.ok) {
      return {
        status: 'error' as const,
        message: data.error === 'Alias must be at least 2 characters'
          ? t('aliasTooShort')
          : t('aliasCheckFailed'),
      };
    }

    return {
      status: data.promotable
        ? ('configured' as const)
        : data.available
          ? ('available' as const)
          : ('taken' as const),
      message: data.promotable
        ? t('aliasConfigured')
        : data.available
          ? t('aliasAvailable')
          : t('aliasTaken'),
    };
  }, [t]);

  useEffect(() => {
    if (!invitationMode) return;

    let active = true;
    const token = invitationTokenRef.current ?? window.location.hash.slice(1);
    invitationTokenRef.current = token;
    window.history.replaceState(null, '', window.location.pathname);
    if (!token) {
      setError(t('invitationInvalid'));
      setInvitationLoading(false);
      return () => { active = false; };
    }

    void fetch('/api/alias-invitations/prepare', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    }).then(async (response) => {
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.error || t('invitationInvalid'));
      if (!active) return;
      setInvitation({ alias: data.alias, emailRecipients: data.emailRecipients ?? [] });
      setAlias(data.alias);
      setAliasStatus('configured');
      setAliasMessage(t('invitedAliasReady'));
    }).catch((inviteError) => {
      if (!active) return;
      console.error('Failed to validate alias invitation:', inviteError);
      setError(inviteError instanceof Error ? inviteError.message : t('invitationInvalid'));
    }).finally(() => {
      if (active) setInvitationLoading(false);
    });

    return () => { active = false; };
  }, [invitationMode, t]);

  /**
   * Handle alias input change with sanitization and debounced availability check
   */
  const handleAliasChange = (value: string) => {
    // Only allow lowercase letters, numbers, dots, and hyphens
    const sanitized = value.toLowerCase().replace(/[^a-z0-9.-]/g, '');
    setAlias(sanitized);
    setError(null);
  };

  useEffect(() => {
    if (invitationMode) return;
    if (alias.length < 2) {
      setAliasStatus('idle');
      setAliasMessage(null);
      return;
    }

    const controller = new AbortController();

    const timeoutId = window.setTimeout(async () => {
      setAliasStatus('checking');
      setAliasMessage(t('checkingAvailability'));

      try {
        const result = await checkAliasAvailability(alias, controller.signal);
        setAliasStatus(result.status);
        setAliasMessage(result.message);
      } catch (checkError) {
        if (controller.signal.aborted) {
          return;
        }

        console.error('Alias availability check failed:', checkError);
        setAliasStatus('error');
        setAliasMessage(t('aliasCheckFailed'));
      }
    }, 350);

    return () => {
      controller.abort();
      window.clearTimeout(timeoutId);
    };
  }, [alias, invitationMode, t, checkAliasAvailability]);

  /**
   * Handle form submission - create user and DNS record
   */
  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setDnsWarning(null);

    if (invitationMode && !invitation) {
      setError(t('invitationInvalid'));
      setLoading(false);
      return;
    }

    // Step 0: Verify organization passphrase (if enabled)
    if (!invitationMode) {
      try {
        const passphraseResponse = await fetch('/api/verify-passphrase', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passphrase: orgPassphrase }),
        });

        if (!passphraseResponse.ok) {
          let errorMessage = passphraseResponse.status >= 500
            ? t('serverError')
            : t('invalidOrganizationPassphrase');
          try {
            const passphraseResult = await passphraseResponse.json();
            switch (passphraseResult.error) {
              case 'Invalid request body':
                errorMessage = t('invalidRequestBody');
                break;
              case 'Server configuration error':
                errorMessage = t('serverConfigurationError');
                break;
              case 'Passphrase is required':
                errorMessage = t('passphraseRequired');
                break;
              case 'Invalid passphrase':
                errorMessage = t('invalidOrganizationPassphrase');
                break;
              case 'Server error':
                errorMessage = t('serverError');
                break;
            }
          } catch {
            errorMessage = t('serverErrorWithStatus', { status: passphraseResponse.status });
          }
          setError(errorMessage);
          setLoading(false);
          return;
        }

        const passphraseResult = await passphraseResponse.json();
        if (!passphraseResult.ok) {
          setError(passphraseResult.error === 'Passphrase is required'
            ? t('passphraseRequired')
            : t('invalidOrganizationPassphrase'));
          setLoading(false);
          return;
        }
      } catch (err) {
        console.error('Error verifying passphrase:', err);
        setError(t('passphraseVerificationFailed'));
        setLoading(false);
        return;
      }
    }

    // Validation
    if (alias.length < 2) {
      setError(t('aliasTooShort'));
      setLoading(false);
      return;
    }

    let isDnsPromotion = invitationMode;
    if (!invitationMode) {
      try {
        const aliasCheck = await checkAliasAvailability(alias);
        isDnsPromotion = aliasCheck.status === 'configured';

        if (aliasCheck.status === 'taken') {
          setError(t('aliasAlreadyTaken'));
          setAliasStatus('taken');
          setAliasMessage(aliasCheck.message);
          setLoading(false);
          return;
        }

        if (aliasCheck.status === 'error') {
          setError(aliasCheck.message || t('aliasCheckFailed'));
          setAliasStatus('error');
          setAliasMessage(aliasCheck.message);
          setLoading(false);
          return;
        }
      } catch (aliasCheckError) {
        console.error('Final alias availability check failed:', aliasCheckError);
        setError(t('aliasCheckFailed'));
        setAliasStatus('error');
        setAliasMessage(t('aliasCheckFailed'));
        setLoading(false);
        return;
      }
    }

    if (password.length < 8) {
      setError(t('passwordTooShort'));
      setLoading(false);
      return;
    }

    if (password !== confirmPassword) {
      setError(t('passwordsDoNotMatch'));
      setLoading(false);
      return;
    }

    const trimmedForwardTo = forwardTo.trim();

    if (!invitationMode && trimmedForwardTo && !isValidEmail(trimmedForwardTo)) {
      setError(t('invalidForwardTo'));
      setLoading(false);
      return;
    }

    const email = `${alias}@${APEX_DOMAIN}`;

    try {
      // Step 1: Create Neon Auth user
      const { error: signUpError } = await authClient.signUp.email({
        email,
        password,
        name: alias,
      });

      if (signUpError) {
        const code = signUpError.code?.toUpperCase();
        setError(
          code === 'USER_ALREADY_EXISTS' ||
          ['User already exists', 'Email already in use'].includes(signUpError.message || '')
            ? t('accountAlreadyExists')
            : t('signUpFailed')
        );
        setLoading(false);
        return;
      }

      // Step 2: Create DNS record via Cloudflare API
      try {
        const dnsResponse = await fetch('/api/dns', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            alias,
            forwardTo: invitationMode ? null : trimmedForwardTo,
            invitation: invitationMode,
          }),
        });

        if (!dnsResponse.ok) {
          const dnsError = await dnsResponse.json();
          console.error('DNS creation failed:', dnsError);
          if (dnsError.verificationRequired || (isDnsPromotion && dnsResponse.status === 401)) {
            if (invitationMode) setInvitationSetupPending(true);
            else setError(t('aliasVerificationPending'));
            return;
          }
          if (dnsError.profileCreated !== true) {
            setError(t('signUpFailed'));
            return;
          }
          setDnsWarning(t('dnsSetupFailed'));
          // The profile exists; continue even if DNS provisioning failed.
        }
      } catch (dnsError) {
        console.error('DNS request failed:', dnsError);
        setDnsWarning(t('dnsSetupFailed'));
        // Don't block sign-up, continue to dashboard
      }

      // Success! Redirect to dashboard (even if DNS failed)
      router.push('/dashboard/inbox');
      router.refresh();
    } catch (err) {
      console.error('Unexpected error during sign-up:', err);
      const errorCode = typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code).toUpperCase()
        : '';
      const errorMessage = err instanceof Error ? err.message : '';
      setError(
        errorCode === 'USER_ALREADY_EXISTS'
          || ['User already exists', 'Email already in use'].includes(errorMessage)
          ? t('accountAlreadyExists')
          : t('unexpectedError'),
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-white dark:bg-gray-800 rounded-xl shadow-lg p-6 sm:p-8">
      {invitationMode && !invitation ? (
        <div role="status" className="text-center text-sm text-gray-600 dark:text-gray-300">
          {invitationLoading ? t('validatingInvitation') : error || t('invitationInvalid')}
        </div>
      ) : invitationSetupPending ? (
        <div role="status" className="space-y-4 text-center">
          <p className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-blue-800 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200">
            {t('invitationSetupPending')}
          </p>
          <Link href="/sign-in" className="inline-flex w-full items-center justify-center rounded-lg bg-blue-600 px-4 py-3 font-medium text-white hover:bg-blue-700">
            {t('signIn')}
          </Link>
        </div>
      ) : (
      <form onSubmit={handleSignUp} className="space-y-5 sm:space-y-6">
        {/* Alias Field */}
        <div>
          <label htmlFor="alias" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
            {t('chooseAlias')} *
          </label>
          <div className="relative">
            <User className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400 dark:text-gray-500" />
            <input
              id="alias"
              type="text"
              value={alias}
              onChange={(e) => handleAliasChange(e.target.value)}
              placeholder={t('aliasExample')}
              required
              className="w-full pl-10 pr-4 py-3 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400"
              disabled={loading || invitationMode}
            />
          </div>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            {t.rich('yourEmailWillBe', {
              address: `${alias || t('aliasExample')}@${APEX_DOMAIN}`,
              email: (chunks) => <strong>{chunks}</strong>,
            })}
          </p>
          {aliasMessage && alias.length >= 2 && (
            <p
              className={`text-sm mt-1 ${
                aliasStatus === 'available'
                  ? 'text-green-600 dark:text-green-400'
                  : aliasStatus === 'configured'
                    ? 'text-blue-600 dark:text-blue-400'
                    : aliasStatus === 'taken' || aliasStatus === 'error'
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-gray-500 dark:text-gray-400'
              }`}
            >
              {aliasMessage}
            </p>
          )}
        </div>

        {/* Password Field */}
        <div>
          <label htmlFor="password" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
            {t('password')} *
          </label>
          <div className="relative">
            <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400 dark:text-gray-500" />
            <input
              id="password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              required
              className="w-full pl-10 pr-12 py-3 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400"
              disabled={loading}
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              aria-label={showPassword ? t('hidePassword') : t('showPassword')}
              aria-pressed={showPassword}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300"
            >
              {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
            </button>
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{t('minimumCharacters')}</p>
        </div>

        {/* Confirm Password Field */}
        <div>
          <label htmlFor="confirmPassword" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
            {t('confirmPassword')} *
          </label>
          <div className="relative">
            <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400 dark:text-gray-500" />
            <input
              id="confirmPassword"
              type={showConfirmPassword ? 'text' : 'password'}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="••••••••"
              required
              className="w-full pl-10 pr-12 py-3 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400"
              disabled={loading}
            />
            <button
              type="button"
              onClick={() => setShowConfirmPassword(!showConfirmPassword)}
              aria-label={showConfirmPassword ? t('hidePassword') : t('showPassword')}
              aria-pressed={showConfirmPassword}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300"
            >
              {showConfirmPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {invitationMode ? (
          <div>
            <p className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">{t('existingForwarding')}</p>
            {invitation?.emailRecipients.length ? (
              <ul className="flex flex-wrap gap-2">
                {invitation.emailRecipients.map((recipient) => (
                  <li key={recipient} className="rounded-md bg-blue-50 px-2.5 py-1 font-mono text-sm text-blue-800 dark:bg-blue-900/30 dark:text-blue-200">{recipient}</li>
                ))}
              </ul>
            ) : <p className="text-sm text-gray-500 dark:text-gray-400">{t('noExistingForwarding')}</p>}
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">{t('forwardingWillBePreserved')}</p>
          </div>
        ) : (
          <div>
            <label htmlFor="forwardTo" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
              {t('forwardTo')}
            </label>
            <div className="relative">
              <Forward className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400 dark:text-gray-500" />
              <input
                id="forwardTo"
                type="email"
                value={forwardTo}
                onChange={(e) => setForwardTo(e.target.value)}
                placeholder={t('forwardToExample')}
                className="w-full pl-10 pr-4 py-3 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400"
                disabled={loading}
              />
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
              {t('forwardToDescription')}
            </p>
          </div>
        )}

        {!invitationMode && (
          <div>
            <label htmlFor="orgPassphrase" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
              {t('organizationPassphrase')} *
            </label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400 dark:text-gray-500" />
              <input
                id="orgPassphrase"
                type="password"
                value={orgPassphrase}
                onChange={(e) => setOrgPassphrase(e.target.value)}
                placeholder={t('passphrasePlaceholder')}
                required
                className="w-full pl-10 pr-4 py-3 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400"
                disabled={loading}
              />
            </div>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
              {t('hintWithValue', { hint: PASSPHRASE_HINT || t('defaultPassphraseHint') })}
            </p>
          </div>
        )}

        {/* Error Message */}
        {error && (
          <div className="flex items-center gap-2 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-700 dark:text-red-400">
            <AlertCircle className="w-5 h-5 shrink-0" />
            <p className="text-sm">{error}</p>
          </div>
        )}

        {/* DNS Warning Message */}
        {dnsWarning && (
          <div className="flex items-center gap-2 p-4 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg text-yellow-700 dark:text-yellow-400">
            <AlertCircle className="w-5 h-5 shrink-0" />
            <p className="text-sm">{dnsWarning}</p>
          </div>
        )}

        {/* Submit Button */}
        <button
          type="submit"
          disabled={loading}
          className="w-full py-3 bg-blue-600 text-white font-medium rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {loading ? t('creatingAccount') : invitationMode ? t('completeInvitationSignUp') : t('signUp')}
        </button>
      </form>
      )}

      {/* Sign In Link */}
      {!invitationSetupPending && <div className="mt-6 text-center">
        <p className="text-gray-600 dark:text-gray-400">
          {t('alreadyHaveAccount')}{' '}
          <Link href="/sign-in" className="text-blue-600 dark:text-blue-400 font-medium hover:text-blue-700 dark:hover:text-blue-300">
            {t('signIn')}
          </Link>
        </p>
      </div>}
    </div>
  );
}
