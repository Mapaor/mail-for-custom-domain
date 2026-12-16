'use client';

import { FormEvent, useState } from 'react';

type CheckStatus = 'valid' | 'invalid' | 'unverified' | 'missing' | 'not_applicable';
type EnvCheck = { status: CheckStatus; message?: string };
type HealthReport = { status: string; checks: Record<string, EnvCheck> };

const statusStyles: Record<CheckStatus, string> = {
  valid: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  invalid: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
  missing: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
  unverified: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300',
  not_applicable: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
};

export default function EnvironmentHealthPage() {
  const [token, setToken] = useState('');
  const [report, setReport] = useState<HealthReport | null>(null);
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  async function checkEnvironment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setReport(null);
    setIsLoading(true);

    try {
      const response = await fetch('/api/health/env', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const data = await response.json();

      if (!response.ok) {
        setError(response.status === 401
          ? 'The bearer token was not accepted.'
          : typeof data.error === 'string'
            ? data.error
            : 'Could not check the environment.');
        return;
      }

      setReport(data as HealthReport);
    } catch {
      setError('Could not connect to the health check endpoint.');
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-gray-50 px-4 py-12 text-gray-900 dark:bg-gray-950 dark:text-gray-100">
      <section className="mx-auto w-full max-w-2xl rounded-xl border border-gray-200 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900 sm:p-8">
        <h1 className="text-2xl font-semibold">Environment health</h1>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
          Enter the diagnostics bearer token to check configured environment variables.
          The token is sent to the server for this request and is not saved in browser storage.
        </p>

        <form onSubmit={checkEnvironment} className="mt-6 space-y-4">
          <div>
            <label htmlFor="health-token" className="mb-2 block text-sm font-medium">
              Bearer token
            </label>
            <input
              id="health-token"
              type="password"
              autoComplete="off"
              required
              value={token}
              onChange={(event) => setToken(event.target.value)}
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-gray-700 dark:bg-gray-950"
              placeholder="Enter HEALTH_ADMIN_PASSWORD"
            />
          </div>
          <button
            type="submit"
            disabled={isLoading || !token}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isLoading ? 'Checking…' : 'Check environment'}
          </button>
        </form>

        {error && (
          <p role="alert" className="mt-5 rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
            {error}
          </p>
        )}

        {report && (
          <section aria-live="polite" className="mt-8">
            <h2 className="text-lg font-semibold">
              Overall status: <span className="capitalize">{report.status}</span>
            </h2>
            <ul className="mt-4 divide-y divide-gray-200 dark:divide-gray-800">
              {Object.entries(report.checks).map(([name, check]) => (
                <li key={name} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                  <span className="font-mono">{name}</span>
                  <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${statusStyles[check.status] ?? statusStyles.unverified}`}>
                    {check.status.replace('_', ' ')}
                  </span>
                  {check.message && (
                    <span className="w-full text-gray-600 dark:text-gray-400">{check.message}</span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </section>
    </main>
  );
}
