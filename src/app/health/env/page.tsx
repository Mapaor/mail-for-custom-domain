'use client';

import { FormEvent, useState } from 'react';
import { useTranslations } from 'next-intl';

type CheckStatus = 'valid' | 'format_valid' | 'configured' | 'invalid' | 'unverified' | 'warning' | 'missing' | 'not_applicable';
type EnvCheck = { status: CheckStatus; message?: string; messageParams?: Record<string, string | number>; atMaxLevel?: boolean };
type HealthReport = {
  status: string;
  checks: Record<string, EnvCheck>;
  otherChecks?: Record<string, EnvCheck>;
};

function messageKey(message: string): string {
  if (message.startsWith('Required application table public.')) return 'neonConversationTableMissing';
  switch (message) {
    case 'Invalid format': return 'invalidFormat';
    case 'Attachment storage method is active': return 'storageMethodActive';
    case 'Cloudflare zone ID is missing': return 'cloudflareZoneMissing';
    case 'Cloudflare rejected the API token': return 'cloudflareTokenInvalid';
    case 'Cloudflare verification request failed': return 'cloudflareVerificationUnavailable';
    case 'Cloudflare denied DNS read access or the zone ID is incorrect': return 'cloudflareZoneAccessFailed';
    case 'Apex domain is missing': return 'apexDomainMissing';
    case 'No admin ForwardEmail TXT record exists at the apex domain': return 'adminTxtMissing';
    case 'Multiple admin ForwardEmail TXT records exist; remove the old manual record after app signup': return 'adminTxtDuplicate';
    case 'The admin TXT webhook URL does not match the configured site URL': return 'adminTxtWebhookMismatch';
    case 'The admin TXT only contains the manual forward; it has no app webhook': return 'adminTxtWebhookMissing';
    case 'No SPF record exists at the apex domain': return 'spfMissing';
    case 'Multiple SPF TXT records exist at the apex domain': return 'spfMultiple';
    case 'The SPF record must include SMTP2GO and end with -all': return 'spfInvalid';
    case 'No SMTP2GO DKIM CNAME record was found': return 'dkimMissing';
    case 'The DKIM CNAME must point to dkim.smtp2go.net and be DNS-only': return 'dkimInvalid';
    case 'No DMARC TXT record was found at _dmarc': return 'dmarcMissing';
    case 'Multiple DMARC TXT records exist at _dmarc': return 'dmarcMultiple';
    case 'The DMARC TXT must declare v=DMARC1 and a valid p policy': return 'dmarcInvalid';
    case 'The DMARC policy has invalid pct or alignment settings': return 'dmarcSettingsInvalid';
    case 'DMARC is in monitoring mode': return 'dmarcMonitoring';
    case 'DMARC is rolling out enforcement': return 'dmarcRollout';
    case 'DMARC is enforcing quarantine': return 'dmarcQuarantine';
    case 'DMARC is enforcing reject': return 'dmarcReject';
    case 'The DMARC rua tag must include dmarc-reports at the apex domain': return 'dmarcReportsDestinationMissing';
    case 'No profile with the dmarc-reports alias exists': return 'dmarcReportsUserMissing';
    case 'Cloudflare denied access to DNS records required for mail checks': return 'mailDnsReadDenied';
    case 'Cloudflare DNS record check failed': return 'mailDnsCheckFailed';
    case 'Invalid Resend API key format': return 'resendKeyFormatInvalid';
    case 'Resend rejected the API key': return 'resendKeyRejected';
    case 'Resend key cannot list domains; a sending-only key can be verified with the test email button': return 'resendKeySendingOnly';
    case 'Resend API key verification request failed': return 'resendKeyUnavailable';
    case 'Resend returned an unexpected domains response': return 'resendUnexpectedResponse';
    case 'Required application tables are missing': return 'neonTablesMissing';
    case 'Required application table public.emails is missing': return 'neonEmailsTableMissing';
    case 'Required application table public.profiles is missing': return 'neonProfilesTableMissing';
    case 'Required application table public.push_subscriptions is missing': return 'neonPushSubscriptionsTableMissing';
    case 'No user with the admin role exists': return 'adminUserMissing';
    case 'Database role cannot insert and update application data': return 'neonNotEditable';
    case 'Row-level security is not enabled on profiles and emails': return 'neonRlsDisabled';

    case 'Required row-level security policies are missing': return 'neonPoliciesMissing';
    case 'The authenticated Data API role lacks required table grants': return 'neonDataApiGrantsMissing';
    case 'Database connection, schema, RLS, and INSERT/UPDATE grants verified; no write was attempted': return 'neonGrantsVerified';
    case 'Neon database verification request failed': return 'neonVerificationUnavailable';
    case 'Cloudflare token can read DNS records in this zone; DNS edit permission was not tested': return 'cloudflareReadOnlyVerified';

    case 'SMTP2GO rejected the API key': return 'smtpKeyRejected';
    case 'SMTP2GO API key cannot access its permissions endpoint': return 'smtpPermissionsDenied';
    case 'SMTP2GO API key lacks email send permission': return 'smtpSendPermissionMissing';
    case 'SMTP2GO verification request failed': return 'smtpVerificationUnavailable';
    case 'SMTP2GO returned an unexpected permissions response': return 'smtpUnexpectedResponse';
    case 'Neon JWKS URL does not match the Auth base URL': return 'neonJwksMismatch';
    case 'Neon Auth JWKS endpoint was not available': return 'neonAuthEndpointFailed';
    case 'Neon Auth returned an invalid JWKS document': return 'neonJwksInvalid';
    case 'Neon Auth verification request failed': return 'neonAuthUnavailable';
    case 'Neon Data API endpoint was not found': return 'neonDataApiNotFound';
    case 'Neon Data API verification request failed': return 'neonDataApiUnavailable';
    case 'Site health endpoint returned an error': return 'siteHealthFailed';
    case 'Site health endpoint returned an unexpected response': return 'siteHealthUnexpected';
    case 'Site health endpoint could not be reached': return 'siteHealthUnavailable';
    case 'VAPID public keys do not match': return 'vapidMismatch';
    case 'VAPID key configuration is invalid': return 'vapidInvalid';
    case 'Resend DKIM TXT record was not found': return 'resendDkimMissing';
    case 'Resend DKIM TXT record has no public key': return 'resendDkimInvalid';
    case 'Resend CNAME send.rs was not found': return 'resendSendMissing';
    case 'Resend CNAME send.rs has an unexpected target or is proxied': return 'resendSendInvalid';
    case 'Resend CNAME rsend.rs was not found': return 'resendReturnPathMissing';
    case 'Resend CNAME rsend.rs has an unexpected target or is proxied': return 'resendReturnPathInvalid';
    default: return 'other';
  }
}

const resendTestErrorKeys: Record<string, string> = {
  not_configured: 'diagnosticsNotConfigured',
  unauthorized: 'unauthorized',
  resend_key_missing: 'keyMissing',
  resend_key_invalid_format: 'keyInvalidFormat',
  invalid_apex_domain: 'invalidApexDomain',
  resend_key_rejected: 'keyRejected',
  resend_send_denied: 'sendDenied',
  resend_sender_not_verified: 'senderNotVerified',
  resend_send_failed: 'sendFailed',
  resend_unexpected_response: 'unexpectedResponse',
  resend_unavailable: 'unavailable',
};

const statusStyles: Record<CheckStatus, string> = {
  valid: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  format_valid: 'bg-[color-mix(in_srgb,var(--appearance-accent-soft),var(--appearance-accent)_20%)] text-accent-soft-foreground dark:bg-[var(--appearance-accent-soft)]/40 dark:text-[color-mix(in_srgb,var(--appearance-accent-soft-foreground),var(--appearance-accent-strong)_30%)]',
  configured: 'bg-surface-raised text-control dark:text-muted',
  invalid: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
  missing: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300',
  unverified: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300',
  warning: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300',
  not_applicable: 'bg-surface-raised text-control dark:text-muted',
};

export default function EnvironmentHealthPage() {
  const t = useTranslations('HealthDiagnostics');
  const [token, setToken] = useState('');
  const [report, setReport] = useState<HealthReport | null>(null);
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isSendingResendTest, setIsSendingResendTest] = useState(false);
  const [resendTestFeedback, setResendTestFeedback] = useState('');
  const resendTestRecipient = `admin@${process.env.NEXT_PUBLIC_APEX_DOMAIN || 'yourdomain.com'}`;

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
          ? t('errors.unauthorized')
          : response.status === 503
            ? t('errors.notConfigured')
            : t('errors.checkFailed')); 
        return;
      }

      setReport(data as HealthReport);
    } catch {
      setError(t('errors.connection')); 
    } finally {
      setIsLoading(false);
    }
  }

  function updateResendKeyStatus(status: CheckStatus) {
    setReport((current) => {
      if (!current) return current;
      const checks = { ...current.checks, RESEND_API_KEY: { status } };
      const statuses = [...Object.values(checks), ...Object.values(current.otherChecks ?? {})].map(({ status }) => status);
      const overall = statuses.includes('missing') || statuses.includes('invalid')
        ? 'degraded'
        : statuses.includes('unverified') || statuses.includes('warning')
          ? 'partial'
          : 'ok';
      return { ...current, checks, status: overall };
    });
  }

  async function sendResendTestEmail() {
    setIsSendingResendTest(true);
    setResendTestFeedback('');
    try {
      const response = await fetch('/api/health/env/resend-test', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const result = await response.json() as { sent?: boolean; to?: string; id?: string; error?: string };
      if (!response.ok) {
        const errorKey = result.error ?? 'resend_send_failed';
        const translationKey = resendTestErrorKeys[errorKey] ?? 'sendFailed';
        setResendTestFeedback(t(`resendTest.errors.${translationKey}`));
        if (errorKey === 'resend_key_rejected' || errorKey === 'resend_key_invalid_format') {
          updateResendKeyStatus('invalid');
        }
        return;
      }

      setResendTestFeedback(t('resendTest.sent', {
        address: result.to ?? resendTestRecipient,
        id: result.id ?? '',
      }));
      updateResendKeyStatus('valid');
    } catch {
      setResendTestFeedback(t('resendTest.errors.sendFailed'));
    } finally {
      setIsSendingResendTest(false);
    }
  }

  function renderCheckRows(checks: Record<string, EnvCheck>, otherChecks = false) {
    return Object.entries(checks).map(([name, check]) => (
      <li key={name} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
        <span className={otherChecks ? '' : 'font-mono'}>
          {otherChecks ? t(`otherChecks.names.${name}`) : name}
        </span>
        <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${check.status === 'valid' || check.atMaxLevel ? statusStyles.valid : statusStyles[check.status] ?? statusStyles.unverified}`}>
          {t(`statuses.${check.status}`)}
        </span>
        {check.message && (
          <span className="w-full text-muted dark:text-subtle">{t(`messages.${messageKey(check.message)}`, check.messageParams)}</span>
        )}
      </li>
    ));
  }

  return (
    <main className="min-h-screen bg-canvas px-4 py-12 text-foreground">
      <section className="mx-auto w-full max-w-2xl rounded-xl border border-border bg-surface p-6 shadow-sm [[data-appearance]:not([data-appearance=default])_&]:shadow-none dark:border-border sm:p-8">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="mt-2 text-sm text-muted dark:text-subtle">
          {t('description')}
        </p>

        <form onSubmit={checkEnvironment} className="mt-6 space-y-4">
          <div>
            <label htmlFor="health-token" className="mb-2 block text-sm font-medium">
              {t('tokenLabel')}
            </label>
            <input
              id="health-token"
              type="password"
              autoComplete="off"
              required
              value={token}
              onChange={(event) => {
                setToken(event.target.value);
                setReport(null);
                setResendTestFeedback('');
              }}
              className="appearance-control w-full border border-control-border bg-surface text-foreground outline-none focus:border-search-focus focus:ring-2 focus:ring-search-focus/20 dark:bg-canvas"
              placeholder={t('tokenPlaceholder')}
            />
          </div>
          <button
            type="submit"
            disabled={isLoading || !token}
            className="appearance-signout bg-action text-sm font-medium text-accent-foreground transition-colors hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isLoading ? t('checking') : t('submit')}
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
              {t('overallStatus')}: <span className="capitalize">{t(`overall.${report.status}`)}</span>
            </h2>
            <div className="mt-5">
              <h3 className="text-base font-semibold">{t('sections.environmentVariables')}</h3>
              <ul className="mt-2 divide-y divide-border">
                {renderCheckRows(report.checks)}
              </ul>
            </div>
            {report.otherChecks && Object.keys(report.otherChecks).length > 0 && (
              <div className="mt-7">
                <h3 className="text-base font-semibold">{t('sections.otherChecks')}</h3>
                <ul className="mt-2 divide-y divide-border">
                  {renderCheckRows(report.otherChecks, true)}
                </ul>
              </div>
            )}
          </section>
        )}

        {report && token.trim() && (
          <div className="mt-7 rounded-lg border border-border p-4">
            <p className="text-sm text-muted dark:text-subtle">
              {t('resendTest.note', { address: resendTestRecipient })}
            </p>
            <button
              type="button"
              disabled={isSendingResendTest}
              onClick={sendResendTestEmail}
              className="appearance-signout mt-3 bg-action text-sm font-medium text-accent-foreground transition-colors hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSendingResendTest
                ? t('resendTest.sending')
                : t('resendTest.button', { address: resendTestRecipient })}
            </button>
            {resendTestFeedback && (
              <p role="status" aria-live="polite" className="mt-3 text-sm text-control dark:text-muted">
                {resendTestFeedback}
              </p>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
