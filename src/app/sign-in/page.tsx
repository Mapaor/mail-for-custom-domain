import SignInForm from './SignInForm';
import {
  organizationLogoDarkPath,
  organizationLogoLightPath,
  shouldShowOrganizationLogo,
  shouldUseBiggerOrganizationLogo,
} from '@/lib/branding';

const APEX_DOMAIN = process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com';

export default function SignInPage() {
  return (
    <SignInForm
      apexDomain={APEX_DOMAIN}
      organizationLogoDarkPath={organizationLogoDarkPath}
      organizationLogoLightPath={organizationLogoLightPath}
      showOrganizationLogo={shouldShowOrganizationLogo}
      useBiggerOrganizationLogo={shouldUseBiggerOrganizationLogo}
    />
  );
}
