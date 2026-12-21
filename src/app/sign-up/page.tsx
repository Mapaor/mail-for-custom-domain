import { isAutoRegisterEnabled } from '@/lib/cloudflare';
import Image from 'next/image';
import { getTranslations } from 'next-intl/server';
import SignUpForm from './SignUpForm';
import RegistrationClosed from './RegistrationClosed';
import {
  organizationLogoDarkPath,
  organizationLogoLightPath,
  shouldShowOrganizationLogo,
} from '@/lib/branding';

const APEX_DOMAIN = process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com';

/**
 * Sign Up Page - Server Component
 * Checks registration status at build/request time to avoid client-side flash
 */
export default async function SignUpPage() {
  const t = await getTranslations('Auth');
  const registrationEnabled = isAutoRegisterEnabled();

  return (
    <div className="min-h-screen bg-linear-to-br from-accent-soft to-surface-raised dark:from-canvas dark:to-surface flex items-center justify-center p-4">
      <div className="max-w-md w-full">
        {/* Logo/Header */}
        <div className="text-center mb-8">
          {shouldShowOrganizationLogo && (
            <picture>
              {organizationLogoLightPath && (
                <source media="(prefers-color-scheme: dark)" srcSet={organizationLogoLightPath} />
              )}
              {organizationLogoDarkPath && (
                <source media="(prefers-color-scheme: light)" srcSet={organizationLogoDarkPath} />
              )}
              <Image
                src={organizationLogoLightPath || organizationLogoDarkPath}
                alt={t('organizationLogo', { domain: APEX_DOMAIN })}
                width={240}
                height={72}
                className="h-14 w-auto mx-auto mb-4"
                priority
              />
            </picture>
          )}
          <h1 className="text-4xl font-bold text-foreground mb-2">{APEX_DOMAIN}</h1>
          <p className="text-muted dark:text-subtle">
            {registrationEnabled ? t('signUpSubtitle') : t('registrationStatus')}
          </p>
        </div>

        {/* Conditionally render based on server-side check */}
        {registrationEnabled ? <SignUpForm /> : <RegistrationClosed />}
      </div>
    </div>
  );
}
