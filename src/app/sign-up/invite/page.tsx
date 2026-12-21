import Image from 'next/image';
import { getTranslations } from 'next-intl/server';
import SignUpForm from '../SignUpForm';
import {
  organizationLogoDarkPath,
  organizationLogoLightPath,
  shouldShowOrganizationLogo,
} from '@/lib/branding';

const APEX_DOMAIN = process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com';

export default async function InviteSignUpPage() {
  const t = await getTranslations('Auth');

  return (
    <div className="min-h-screen bg-linear-to-br from-accent-soft to-surface-raised dark:from-canvas dark:to-surface flex items-center justify-center p-4">
      <div className="max-w-md w-full">
        <div className="text-center mb-8">
          {shouldShowOrganizationLogo && (
            <picture>
              {organizationLogoDarkPath && (
                <source media="(prefers-color-scheme: dark)" srcSet={organizationLogoDarkPath} />
              )}
              {organizationLogoLightPath && (
                <source media="(prefers-color-scheme: light)" srcSet={organizationLogoLightPath} />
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
          <p className="text-muted dark:text-subtle">{t('invitedSignUpSubtitle')}</p>
        </div>
        <SignUpForm invitationMode />
      </div>
    </div>
  );
}
