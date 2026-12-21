'use client';

import AppIcon from '@/components/AppIcon';
import { useTranslations } from 'next-intl';
import { useTheme } from '@/contexts/ThemeContext';
import { useContext } from 'react';
import MobileMenuContext from '@/components/MobileMenuContext';

interface HeaderProps {
  title: string;
  onRefresh?: () => void;
  isRefreshing?: boolean;
  onEnableNotifications?: () => void;
  isEnablingNotifications?: boolean;
  notificationPermission?: 'default' | 'granted' | 'denied' | 'unsupported';
  isPushSubscribed?: boolean;
  isSyncingNotifications?: boolean;
  notificationError?: string;
}

export default function Header({
  title,
  onRefresh,
  isRefreshing,
  onEnableNotifications,
  isEnablingNotifications,
  notificationPermission,
  isPushSubscribed,
  isSyncingNotifications,
  notificationError,
}: HeaderProps) {
  const { toggleTheme } = useTheme();
  const mobileMenu = useContext(MobileMenuContext);
  const t = useTranslations('Dashboard');

  return (
    <header className="appearance-page-header bg-surface border-b border-outline px-4 sm:px-6 lg:px-8 py-3 sm:py-4 flex items-center justify-between">
      <div className="flex min-w-0 items-center gap-3">
        {mobileMenu && (
          <button
            type="button"
            onClick={mobileMenu.open}
            className="appearance-sidebar-mobile-open lg:hidden inline-flex shrink-0 items-center justify-center p-2 bg-surface border border-outline appearance-icon-control"
            aria-label={t('sidebar.openMenu')}
          >
            <AppIcon name="menu" className="h-6 w-6 shrink-0 text-control" />
          </button>
        )}
        <h2 className="appearance-page-title min-w-0 text-lg sm:text-xl lg:text-2xl appearance-heading font-semibold text-foreground">{title}</h2>
      </div>
      
      <div className="appearance-page-actions flex shrink-0 items-center gap-2 sm:gap-3">
        {onEnableNotifications && (
          <button
            onClick={onEnableNotifications}
            disabled={isSyncingNotifications || isEnablingNotifications || (notificationPermission === 'denied' && !isPushSubscribed) || (notificationPermission === 'unsupported' && !isPushSubscribed)}
            aria-pressed={Boolean(isPushSubscribed)}
            aria-label={isPushSubscribed ? t('header.turnOffAlerts') : t('header.turnOnAlerts')}
            title={notificationError || undefined}
            className="appearance-header-button appearance-header-control flex items-center justify-center gap-2 text-xs sm:text-sm font-medium text-control bg-control-surface border border-control-border hover:bg-control-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            <AppIcon name="notification" className={`block w-4 h-4 shrink-0 ${isPushSubscribed ? 'text-green-600 dark:text-green-400' : ''}`} />
            <span className="hidden sm:inline">
              {isEnablingNotifications
                ? t('header.updating')
                : isSyncingNotifications
                  ? t('header.checkingAlerts')
                  : notificationPermission === 'unsupported'
                    ? t('header.notificationsUnavailable')
                    : notificationPermission === 'denied'
                      ? isPushSubscribed ? t('header.alertsBlocked') : t('header.notificationsBlocked')
                      : isPushSubscribed
                        ? t('header.alertsOn')
                        : t('header.alertsOff')}
            </span>
          </button>
        )}

        {notificationError && (
          <span role="status" className="max-w-48 text-xs text-red-600 dark:text-red-400">
            {notificationError}
          </span>
        )}

        {onRefresh && (
          <button
            onClick={onRefresh}
            disabled={isRefreshing}
            className="appearance-header-button appearance-header-control flex items-center justify-center gap-2 text-xs sm:text-sm font-medium text-control bg-control-surface border border-control-border hover:bg-control-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            <AppIcon name="refresh" className={`ml-auto mr-auto w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">{t('header.refresh')}</span>
          </button>
        )}
        
        {/* CSS-only theme toggle - both icons rendered, CSS controls visibility */}
        <button
          onClick={toggleTheme}
          className="appearance-header-button appearance-icon-control inline-flex items-center justify-center p-2 text-control bg-control-surface border border-control-border hover:bg-control-hover transition-colors"
          aria-label={t('header.toggleTheme')}
        >
          <AppIcon name="themeDark" className="h-5 w-5 shrink-0 dark:hidden" />
          <AppIcon name="themeLight" className="hidden h-5 w-5 shrink-0 dark:block" />
        </button>
      </div>
    </header>
  );
}
