'use client';

import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Inbox, Send, Mail, Search, Activity, Clock3, LogOut, Settings, Users, Menu, X, AtSign, Archive, Trash2, Star, ChevronRight, ChevronDown } from 'lucide-react';
import { useEffect, useState } from 'react';
import { authClient } from '@/lib/auth/client';
import type { Profile } from '@/lib/types/auth';
import { organizationLogoSvgPath, shouldShowOrganizationLogo } from '@/lib/branding';

const APEX_DOMAIN = process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com';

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

export default function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const t = useTranslations('Dashboard');
  const mailT = useTranslations('Mail');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [otherInboxesOpen, setOtherInboxesOpen] = useState(false);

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

  const closeMobileMenu = () => {
    setIsMobileMenuOpen(false);
  };

  const isAdmin = profile?.role === 'admin';

  const baseNavItems = [
    { href: '/dashboard/inbox', icon: Inbox, label: t('sidebar.inbox'), adminOnly: false },
    { href: '/dashboard/sent', icon: Send, label: t('sidebar.sent'), adminOnly: false },
    { href: '/dashboard/compose', icon: Mail, label: t('sidebar.compose'), adminOnly: false },
    { href: '/dashboard/search', icon: Search, label: t('sidebar.search'), adminOnly: false },
    { href: '/dashboard/settings', icon: Settings, label: t('sidebar.settings'), adminOnly: false },
  ];

  const adminNavItems = [
    { href: '/dashboard/aliases', icon: AtSign, label: t('aliases.title'), adminOnly: true },
    { href: '/dashboard/users', icon: Users, label: t('users.title'), adminOnly: true },
    { href: '/dashboard/monitor', icon: Activity, label: t('monitor.title'), adminOnly: true },
  ];

  const navItems = baseNavItems;

  return (
    <>
      {/* Mobile Menu Button */}
      <button
        onClick={() => setIsMobileMenuOpen(true)}
        className="lg:hidden fixed top-3 left-3 mt-auto mb-auto  z-40 p-2 bg-surface border border-outline appearance-icon-control shadow-lg [[data-appearance]:not([data-appearance=default])_&]:shadow-none"
        aria-label={t('sidebar.openMenu')}
      >
        <Menu className="w-6 h-6 mr-auto ml-auto text-control" />
      </button>

      {/* Overlay */}
      {isMobileMenuOpen && (
        <div
          className="lg:hidden fixed inset-0 bg-overlay z-40"
          onClick={closeMobileMenu}
        />
      )}

      {/* Sidebar */}
      <aside className={`w-64 bg-surface border-r border-outline flex flex-col fixed lg:static inset-y-0 left-0 z-50 transform transition-transform duration-300 ease-in-out ${
        isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
      }`}>
      <div className="appearance-sidebar-padding border-b border-outline flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="appearance-heading text-xl font-semibold text-foreground">{APEX_DOMAIN}</h1>
          <p className="text-sm text-muted mt-1">{t('sidebar.mailDashboard')}</p>
        </div>
        {shouldShowOrganizationLogo && (
          <div className="shrink-0">
            <Image
              src={organizationLogoSvgPath}
              alt={t('sidebar.organizationLogo', {domain: APEX_DOMAIN})}
              height={140}
              width={48}
              className="h-12 w-auto"
              priority
            />
          </div>
        )}
        {/* Close button for mobile */}
        <button
          onClick={closeMobileMenu}
          className="lg:hidden p-1 hover:bg-control-hover rounded"
          aria-label={t('sidebar.closeMenu')}
        >
          <X className="w-5 h-5 mr-auto ml-auto text-control" />
        </button>
      </div>

      <nav className="flex-1 appearance-nav-padding overflow-y-auto">
        <ul className="space-y-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = pathname === item.href;

            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  onClick={closeMobileMenu}
                  className={`appearance-nav-item flex items-center gap-3 transition-colors ${
                    isActive
                      ? 'bg-accent-subtle text-accent'
                      : 'text-control hover:bg-control-hover'
                  }`}
                >
                  <Icon className="w-5 h-5" />
                  <span className="font-medium">{item.label}</span>
                </Link>
              </li>
            );
          })}
          <li>
            <button type="button" onClick={() => setOtherInboxesOpen((open) => !open)} aria-expanded={otherInboxesOpen} className="appearance-nav-item flex w-full items-center gap-3 text-control hover:bg-control-hover">
              {otherInboxesOpen ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
              <span className="font-medium">{t('sidebar.otherInboxes')}</span>
            </button>
            {otherInboxesOpen && <ul className="mt-1 space-y-1 pl-3">
              {[
                { href: '/dashboard/trash', icon: Trash2, label: t('sidebar.trash') },
                { href: '/dashboard/archived', icon: Archive, label: t('sidebar.archived') },
                { href: '/dashboard/starred', icon: Star, label: t('sidebar.starred') },
                { href: '/dashboard/send-status', icon: Clock3, label: mailT('sendStatus.title') },
              ].map((item) => {
                const Icon = item.icon;
                const active = pathname === item.href;
                return <li key={item.href}><Link href={item.href} onClick={closeMobileMenu} className={`appearance-nav-item flex items-center gap-3 ${active ? 'bg-accent-subtle text-accent' : 'text-control hover:bg-control-hover'}`}><Icon className="h-5 w-5" /><span className="font-medium">{item.label}</span></Link></li>;
              })}
            </ul>}
          </li>
          {isAdmin && adminNavItems.map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href;
            return <li key={item.href}><Link href={item.href} onClick={closeMobileMenu} className={`appearance-nav-item flex items-center gap-3 ${active ? 'bg-accent-subtle text-accent' : 'text-control hover:bg-control-hover'}`}><Icon className="h-5 w-5" /><span className="font-medium">{item.label}</span></Link></li>;
          })}
        </ul>
      </nav>

      <div className="appearance-nav-padding border-t border-outline space-y-3">
        {loading ? (
          <div className="animate-pulse">
            <div className="h-4 bg-outline rounded w-3/4 mx-auto" />
          </div>
        ) : profile ? (
          <div className="text-center">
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
          className="appearance-signout flex w-full items-center justify-center gap-2 text-sm font-medium text-control hover:bg-control-hover transition-colors"
        >
          <LogOut className="w-4 h-4" />
          {t('sidebar.signOut')}
        </button>
      </div>
    </aside>
    </>
  );
}
