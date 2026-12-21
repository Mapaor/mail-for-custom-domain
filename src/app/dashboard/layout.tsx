import Sidebar from '@/components/Sidebar';
import MobileMenuProvider from '@/components/MobileMenuProvider';
import {
  organizationLogoDarkPath,
  organizationLogoLightPath,
  shouldShowOrganizationLogo,
  shouldUseBiggerOrganizationLogo,
} from '@/lib/branding';

const APEX_DOMAIN = process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com';

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <MobileMenuProvider>
      <div className="flex h-screen bg-canvas">
        <Sidebar
          apexDomain={APEX_DOMAIN}
          organizationLogoDarkPath={organizationLogoDarkPath}
          organizationLogoLightPath={organizationLogoLightPath}
          showOrganizationLogo={shouldShowOrganizationLogo}
          useBiggerOrganizationLogo={shouldUseBiggerOrganizationLogo}
        />
        <main className="flex-1 overflow-hidden lg:ml-0">
          {children}
        </main>
      </div>
    </MobileMenuProvider>
  );
}
