import SignInForm from './SignInForm';
import { organizationLogoSvgPath, shouldShowOrganizationLogo } from '@/lib/branding';

const APEX_DOMAIN = process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com';

export default function SignInPage() {
  return (
    <SignInForm
      apexDomain={APEX_DOMAIN}
      organizationLogoPath={organizationLogoSvgPath}
      showOrganizationLogo={shouldShowOrganizationLogo}
    />
  );
}
