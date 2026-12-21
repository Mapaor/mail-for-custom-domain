'use client';

import Link from 'next/link';
import OrganizationLogo from '@/components/OrganizationLogo';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useContext, useEffect, useRef, useState } from 'react';
import MobileMenuContext from '@/components/MobileMenuContext';
import AppIcon from '@/components/AppIcon';
import { useAppearance } from '@/contexts/AppearanceContext';
import { authClient } from '@/lib/auth/client';
import type { Profile } from '@/lib/types/auth';

type SidebarProps = {
  apexDomain: string;
  organizationLogoDarkPath: string;
  organizationLogoLightPath: string;
  showOrganizationLogo: boolean;
  useBiggerOrganizationLogo: boolean;
};

const parseJsonResponse = async <T,>(response: Response): Promise<T | null> => {
  const responseText = await response.text();

  if (!responseText) {
    return null;
  }

  try {
    return JSON.parse(responseText) as T;
  } catch {
    return null;
  }
};

export default function Sidebar({
  apexDomain,
  organizationLogoDarkPath,
  organizationLogoLightPath,
  showOrganizationLogo,
  useBiggerOrganizationLogo,
}: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const t = useTranslations('Dashboard');
  const mailT = useTranslations('Mail');
  const { appearance } = useAppearance();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [otherInboxesManuallyOpen, setOtherInboxesManuallyOpen] = useState<{ pathname: string; open: boolean } | null>(null);
  const isOtherInboxPage = ['/dashboard/trash', '/dashboard/archived', '/dashboard/starred'].includes(pathname);
  const defaultOtherInboxesOpen = isOtherInboxPage || (
    pathname === '/dashboard/inbox' &&
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).has('conversationId') &&
    new URLSearchParams(window.location.search).has('emailId')
  );
  const otherInboxesOpen = otherInboxesManuallyOpen?.pathname === pathname
    ? otherInboxesManuallyOpen.open
    : defaultOtherInboxesOpen;
  const activeOtherInboxRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    if (!isOtherInboxPage || !otherInboxesOpen) return;
    activeOtherInboxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [isOtherInboxPage, otherInboxesOpen, pathname]);

  useEffect(() => {
    async function loadProfile() {
      const response = await fetch('/api/forwarding');
      if (response.ok) {
        const data = await parseJsonResponse<{
          success?: boolean;
          alias?: string;
          email?: string;
          forward_to?: string | null;
          role?: string;
        }>(response);
        if (data?.success) {
          setProfile({
            id: 'current',
            alias: data.alias ?? '',
            email: data.email ?? '',
            forward_to: data.forward_to ?? null,
            role: data.role === 'admin' ? 'admin' : 'user',
            created_at: '',
            updated_at: '',
          });
        }
      }
      setLoading(false);
    }

    loadProfile();
  }, []);

  const handleSignOut = async () => {
    await authClient.signOut();
    router.push('/sign-in');
    router.refresh();
  };

  const mobileMenu = useContext(MobileMenuContext);
  const isMobileMenuOpen = mobileMenu?.isOpen ?? false;
  const closeMobileMenu = () => mobileMenu?.close();

  const isAdmin = profile?.role === 'admin';

  const navItems = [
    { href: '/dashboard/inbox', icon: 'inbox', label: t('sidebar.inbox') },
    { href: '/dashboard/sent', icon: 'sent', label: t('sidebar.sent') },
    { href: '/dashboard/compose', icon: 'compose', label: t('sidebar.compose') },
    { href: '/dashboard/search', icon: 'search', label: t('sidebar.search') },
    { href: '/dashboard/settings', icon: 'settings', label: t('sidebar.settings') },
  ] as const;

  const adminNavItems = [
    { href: '/dashboard/aliases', icon: 'aliases', label: t('aliases.title') },
    { href: '/dashboard/users', icon: 'users', label: t('users.title') },
    { href: '/dashboard/monitor', icon: 'monitor', label: t('monitor.title') },
  ] as const;

  const otherNavItems = [
    { href: '/dashboard/trash', icon: 'trash', label: t('sidebar.trash') },
    { href: '/dashboard/archived', icon: 'archived', label: t('sidebar.archived') },
    { href: '/dashboard/starred', icon: 'starred', label: t('sidebar.starred') },
    { href: '/dashboard/send-status', icon: 'sendStatus', label: mailT('sendStatus.title') },
  ] as const;

  const renderNavItem = (item: (typeof navItems | typeof adminNavItems | typeof otherNavItems)[number]) => {
    const active = pathname === item.href;
    return (
      <li key={item.href}>
        <Link
          ref={active && otherNavItems.some((navItem) => navItem.href === item.href) ? activeOtherInboxRef : undefined}
          href={item.href}
          onClick={closeMobileMenu}
          aria-current={active ? 'page' : undefined}
          className={`appearance-nav-item appearance-sidebar-link flex items-center gap-3 ${active ? 'bg-accent-subtle text-accent' : 'text-control hover:bg-control-hover'}${navItems.some((navItem) => navItem.href === item.href) ? ' transition-colors' : ''}`}
        >
          <AppIcon name={item.icon} className="appearance-sidebar-icon h-5 w-5" />
          <span className="font-medium">{item.label}</span>
        </Link>
      </li>
    );
  };

  const otherInboxes = (
    <li className="appearance-sidebar-other-inboxes">
      <button type="button" onClick={() => setOtherInboxesManuallyOpen({ pathname, open: !otherInboxesOpen })} aria-expanded={otherInboxesOpen} aria-controls={otherInboxesOpen ? 'sidebar-other-inboxes' : undefined} className="appearance-nav-item appearance-sidebar-toggle flex w-full items-center gap-3 text-control hover:bg-control-hover">
        <AppIcon name={otherInboxesOpen ? 'chevronDown' : 'chevronRight'} className="appearance-sidebar-chevron h-4 w-4 shrink-0" />
        <span className="font-medium">{t('sidebar.otherInboxes')}</span>
      </button>
      {otherInboxesOpen && <ul id="sidebar-other-inboxes" className="appearance-sidebar-sublist mt-1 space-y-1 pl-3">
        {otherNavItems.map(renderNavItem)}
      </ul>}
    </li>
  );

  return (
    <>
      {isMobileMenuOpen && (
        <div
          className="lg:hidden fixed inset-0 bg-overlay z-40"
          onClick={closeMobileMenu}
        />
      )}

      <aside className={`appearance-sidebar w-64 bg-surface border-r border-outline flex flex-col fixed lg:static inset-y-0 left-0 z-50 transform transition-transform duration-300 ease-in-out ${
        isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
      }`}>
        <div className={`appearance-sidebar-header appearance-sidebar-padding border-b border-outline flex ${showOrganizationLogo ? 'flex-col items-start' : 'items-center'} justify-between gap-3`}>
          {showOrganizationLogo && (
            <div className={useBiggerOrganizationLogo ? 'w-full' : 'max-w-28'}>
              <OrganizationLogo
                darkPath={organizationLogoDarkPath}
                lightPath={organizationLogoLightPath}
                alt={t('sidebar.organizationLogo', {domain: apexDomain})}
                height={140}
                width={240}
                className={`${useBiggerOrganizationLogo ? 'h-auto max-h-24' : 'h-auto max-h-12'} w-auto max-w-full object-contain`}
              />
            </div>
          )}
          <div className="min-w-0">
            {!useBiggerOrganizationLogo && <h1 className="appearance-sidebar-title appearance-heading text-xl font-semibold text-foreground">{apexDomain}</h1>}
            {!showOrganizationLogo && (
              <p className="appearance-sidebar-subtitle text-sm text-muted mt-1">{t('sidebar.mailDashboard')}</p>
            )}
          </div>
          <button
            onClick={closeMobileMenu}
            className="appearance-sidebar-mobile-close lg:hidden p-1 hover:bg-control-hover rounded"
            aria-label={t('sidebar.closeMenu')}
          >
            <AppIcon name="close" className="w-5 h-5 mr-auto ml-auto text-control" />
          </button>
        </div>

        <nav className="appearance-sidebar-nav flex-1 appearance-nav-padding overflow-y-auto" aria-label={t('sidebar.mailDashboard')}>
          {appearance === 'default' ? (
            <ul className="space-y-2">
              {navItems.map(renderNavItem)}
              {otherInboxes}
              {isAdmin && adminNavItems.map(renderNavItem)}
            </ul>
          ) : (
            <div className="appearance-sidebar-sections">
              <div className="appearance-sidebar-section appearance-sidebar-section-primary">
                <ul className="appearance-sidebar-list space-y-2">{navItems.map(renderNavItem)}</ul>
              </div>
              <div className="appearance-sidebar-section appearance-sidebar-section-other">
                <ul className="appearance-sidebar-list space-y-2">{otherInboxes}</ul>
              </div>
              {isAdmin && (
                <div className="appearance-sidebar-section appearance-sidebar-section-admin">
                  <ul className="appearance-sidebar-list space-y-2">{adminNavItems.map(renderNavItem)}</ul>
                </div>
              )}
            </div>
          )}
        </nav>

        <div className="appearance-sidebar-footer appearance-nav-padding border-t border-outline space-y-3 text-center">
          {loading ? (
            <div className="animate-pulse">
              <div className="h-4 bg-outline rounded w-3/4 mx-auto" />
            </div>
          ) : profile ? (
            <div className="appearance-sidebar-profile text-center">
              <p className="text-sm font-medium text-foreground">{profile.email}</p>
              {isAdmin && (
                <span className="inline-block mt-1 px-2 py-0.5 bg-accent-subtle text-accent-strong text-xs font-medium rounded">
                  {t('users.admin')}
                </span>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted text-center">{t('sidebar.loading')}</p>
          )}

          <button
            onClick={handleSignOut}
            className="appearance-sidebar-signout appearance-signout flex w-full items-center justify-center gap-2 text-sm font-medium text-control hover:bg-control-hover transition-colors"
          >
            <AppIcon name="signOut" className="w-4 h-4" />
            {t('sidebar.signOut')}
          </button>
        </div>
      </aside>
    </>
  );
}
