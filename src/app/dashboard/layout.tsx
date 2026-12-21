import Sidebar from '@/components/Sidebar';
import { organizationLogoSvgPath, shouldShowOrganizationLogo } from '@/lib/branding';

const APEX_DOMAIN = process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com';

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="flex h-screen bg-canvas">
      <Sidebar
        apexDomain={APEX_DOMAIN}
        organizationLogoPath={organizationLogoSvgPath}
        showOrganizationLogo={shouldShowOrganizationLogo}
      />
      <main className="flex-1 overflow-hidden lg:ml-0">
        {children}
      </main>
    </div>
  );
}
