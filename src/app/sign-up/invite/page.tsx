import OrganizationLogo from '@/components/OrganizationLogo';
import { getTranslations } from 'next-intl/server';
import SignUpForm from '../SignUpForm';
import {
  organizationLogoDarkPath,
  organizationLogoLightPath,
  shouldShowOrganizationLogo,
  shouldUseBiggerOrganizationLogo,
} from '@/lib/branding';

const APEX_DOMAIN = process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com';

export default async function InviteSignUpPage() {
  const t = await getTranslations('Auth');

  return (
    <div className="min-h-screen bg-linear-to-br from-accent-soft to-surface-raised dark:from-canvas dark:to-surface flex items-center justify-center p-4">
      <div className="max-w-md w-full">
        <div className="text-center mb-8">
          {shouldShowOrganizationLogo && (
            <OrganizationLogo
              darkPath={organizationLogoDarkPath}
              lightPath={organizationLogoLightPath}
              alt={t('organizationLogo', { domain: APEX_DOMAIN })}
              width={240}
              height={72}
              className={`${shouldUseBiggerOrganizationLogo ? 'h-24 mb-2' : 'h-14 mb-1'} w-auto mx-auto`}
            />
          )}
          {!shouldUseBiggerOrganizationLogo && <h1 className="text-4xl font-bold text-foreground mb-2">{APEX_DOMAIN}</h1>}
          {!shouldUseBiggerOrganizationLogo && <p className="text-muted dark:text-subtle">{t('invitedSignUpSubtitle')}</p>}
        </div>
        <SignUpForm invitationMode />
      </div>
    </div>
  );
}
