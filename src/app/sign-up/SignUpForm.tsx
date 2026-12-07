'use client';

import { useEffect, useState } from 'react';
import { authClient } from '@/lib/auth/client';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Lock, User, AlertCircle, Forward, Eye, EyeOff } from 'lucide-react';

const APEX_DOMAIN = process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com';
const PASSPHRASE_HINT = process.env.NEXT_PUBLIC_PASSPHRASE_HINT || 'No hint provided. You need to know the passphrase.';

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/**
 * Sign Up Form Component - Client Component
 * Handles all interactive form logic including alias checking and user creation
 */
export default function SignUpForm() {
  const [alias, setAlias] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [forwardTo, setForwardTo] = useState('');
  const [orgPassphrase, setOrgPassphrase] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dnsWarning, setDnsWarning] = useState<string | null>(null);
  const [aliasStatus, setAliasStatus] = useState<'idle' | 'checking' | 'available' | 'taken' | 'error'>('idle');
  const [aliasMessage, setAliasMessage] = useState<string | null>(null);
  const router = useRouter();

  const checkAliasAvailability = async (value: string, signal?: AbortSignal) => {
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
        message: data.error || 'Unable to check alias availability',
      };
    }

    return {
      status: data.available ? ('available' as const) : ('taken' as const),
      message: data.message || (data.available ? 'Alias is available' : 'Alias is already taken'),
    };
  };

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
    if (alias.length < 2) {
      setAliasStatus('idle');
      setAliasMessage(null);
      return;
    }

    const controller = new AbortController();

    const timeoutId = window.setTimeout(async () => {
      setAliasStatus('checking');
      setAliasMessage('Checking availability...');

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
        setAliasMessage('Unable to check alias availability');
      }
    }, 350);

    return () => {
      controller.abort();
      window.clearTimeout(timeoutId);
    };
  }, [alias]);

  /**
   * Handle form submission - create user and DNS record
   */
  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setDnsWarning(null);

    // Step 0: Verify organization passphrase (if enabled)
    try {
      const passphraseResponse = await fetch('/api/verify-passphrase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: orgPassphrase }),
      });

      // Check if response is ok before parsing JSON
      if (!passphraseResponse.ok) {
        let errorMessage = 'Invalid organization passphrase';
        try {
          const passphraseResult = await passphraseResponse.json();
          errorMessage = passphraseResult.error || errorMessage;
        } catch {
          // If JSON parsing fails, use default error message
          errorMessage = `Server error (${passphraseResponse.status})`;
        }
        setError(errorMessage);
        setLoading(false);
        return;
      }

      const passphraseResult = await passphraseResponse.json();

      if (!passphraseResult.ok) {
        setError(passphraseResult.error || 'Invalid organization passphrase');
        setLoading(false);
        return;
      }
    } catch (err) {
      console.error('Error verifying passphrase:', err);
      setError('Unable to verify passphrase. Please try again.');
      setLoading(false);
      return;
    }

    // Validation
    if (alias.length < 2) {
      setError('Alias must be at least 2 characters');
      setLoading(false);
      return;
    }

    try {
      const aliasCheck = await checkAliasAvailability(alias);

      if (aliasCheck.status === 'taken') {
        setError('That alias is already taken');
        setAliasStatus('taken');
        setAliasMessage(aliasCheck.message);
        setLoading(false);
        return;
      }

      if (aliasCheck.status === 'error') {
        setError(aliasCheck.message || 'Unable to check alias availability');
        setAliasStatus('error');
        setAliasMessage(aliasCheck.message);
        setLoading(false);
        return;
      }
    } catch (aliasCheckError) {
      console.error('Final alias availability check failed:', aliasCheckError);
      setError('Unable to check alias availability');
      setAliasStatus('error');
      setAliasMessage('Unable to check alias availability');
      setLoading(false);
      return;
    }

    if (password.length < 8) {
      setError('Password must be at least 8 characters');
      setLoading(false);
      return;
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match');
      setLoading(false);
      return;
    }

    const trimmedForwardTo = forwardTo.trim();

    if (!trimmedForwardTo) {
      setError('Forward to email is required');
      setLoading(false);
      return;
    }

    if (!isValidEmail(trimmedForwardTo)) {
      setError('Enter a valid forward to email address');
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
        setError(signUpError.message || 'Sign up failed');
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
            forwardTo: trimmedForwardTo,
          }),
        });

        if (!dnsResponse.ok) {
          const dnsError = await dnsResponse.json();
          console.error('DNS creation failed:', dnsError);
          setDnsWarning(
            'Account created successfully, but DNS setup failed. Please contact the administrator to complete email setup.'
          );
          // Don't block sign-up, continue to dashboard
        }
      } catch (dnsError) {
        console.error('DNS request failed:', dnsError);
        setDnsWarning(
          'Account created successfully, but DNS setup failed. Please contact the administrator to complete email setup.'
        );
        // Don't block sign-up, continue to dashboard
      }

      // Success! Redirect to dashboard (even if DNS failed)
      router.push('/dashboard/inbox');
      router.refresh();
    } catch (err) {
      console.error('Unexpected error during sign-up:', err);
      setError('An unexpected error occurred');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-white dark:bg-gray-800 rounded-xl shadow-lg p-6 sm:p-8">
      <form onSubmit={handleSignUp} className="space-y-5 sm:space-y-6">
        {/* Alias Field */}
        <div>
          <label htmlFor="alias" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
            Choose your alias *
          </label>
          <div className="relative">
            <User className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400 dark:text-gray-500" />
            <input
              id="alias"
              type="text"
              value={alias}
              onChange={(e) => handleAliasChange(e.target.value)}
              placeholder="alias"
              required
              className="w-full pl-10 pr-4 py-3 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400"
              disabled={loading}
            />
          </div>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            Your email will be: <strong>{alias || 'alias'}@{APEX_DOMAIN}</strong>
          </p>
          {aliasMessage && alias.length >= 2 && (
            <p
              className={`text-sm mt-1 ${
                aliasStatus === 'available'
                  ? 'text-green-600 dark:text-green-400'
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
            Password *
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
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300"
            >
              {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
            </button>
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Minimum 8 characters</p>
        </div>

        {/* Confirm Password Field */}
        <div>
          <label htmlFor="confirmPassword" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
            Confirm Password *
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
              aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showConfirmPassword}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300"
            >
              {showConfirmPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Forward To Field (Optional) */}
        <div>
          <label htmlFor="forwardTo" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
            Forward to *
          </label>
          <div className="relative">
            <Forward className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400 dark:text-gray-500" />
            <input
              id="forwardTo"
              type="email"
              value={forwardTo}
              onChange={(e) => setForwardTo(e.target.value)}
              placeholder="your.email@gmail.com"
              required
              className="w-full pl-10 pr-4 py-3 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400"
              disabled={loading}
            />
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            Incoming emails will be forwarded to this address.
          </p>
        </div>

        {/* Organization Passphrase Field */}
        <div>
          <label htmlFor="orgPassphrase" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
            Organization Passphrase *
          </label>
          <div className="relative">
            <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400 dark:text-gray-500" />
            <input
              id="orgPassphrase"
              type="password"
              value={orgPassphrase}
              onChange={(e) => setOrgPassphrase(e.target.value)}
              placeholder="Enter organization passphrase"
              required
              className="w-full pl-10 pr-4 py-3 border border-gray-300 dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none transition-all bg-white dark:bg-gray-700 text-gray-900 dark:text-white placeholder-gray-500 dark:placeholder-gray-400"
              disabled={loading}
            />
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            Hint: {PASSPHRASE_HINT}
          </p>
        </div>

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
          {loading ? 'Creating account...' : 'Sign Up'}
        </button>
      </form>

      {/* Sign In Link */}
      <div className="mt-6 text-center">
        <p className="text-gray-600 dark:text-gray-400">
          Already have an account?{' '}
          <Link href="/sign-in" className="text-blue-600 dark:text-blue-400 font-medium hover:text-blue-700 dark:hover:text-blue-300">
            Sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
