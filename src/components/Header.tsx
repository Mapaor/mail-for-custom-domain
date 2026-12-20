'use client';

import AppIcon from '@/components/AppIcon';
import { useTranslations } from 'next-intl';
import { useTheme } from '@/contexts/ThemeContext';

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
  const t = useTranslations('Dashboard');

  console.log('Header rendered');

  return (
    <header className="appearance-page-header bg-surface border-b border-outline px-4 sm:px-6 lg:px-8 py-3 sm:py-4 flex items-center justify-between">
      <h2 className="appearance-page-title ml-14 text-lg sm:text-xl lg:text-2xl appearance-heading font-semibold text-foreground lg:ml-0">{title}</h2>
      
      <div className="appearance-page-actions flex items-center gap-2 sm:gap-3">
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
            className="appearance-header-button appearance-header-control flex items-center gap-2 text-xs sm:text-sm font-medium text-control bg-control-surface border border-control-border hover:bg-control-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            <AppIcon name="refresh" className={`ml-auto mr-auto w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">{t('header.refresh')}</span>
          </button>
        )}
        
        {/* CSS-only theme toggle - both icons rendered, CSS controls visibility */}
        <button
          onClick={() => {
            console.log('Theme button clicked!');
            toggleTheme();
          }}
          className="appearance-header-button appearance-icon-control p-2 text-control bg-control-surface border border-control-border hover:bg-control-hover transition-colors"
          aria-label={t('header.toggleTheme')}
        >
          <AppIcon name="themeDark" className="w-5 h-5 ml-auto mr-auto dark:hidden" />
          <AppIcon name="themeLight" className="w-5 h-5 ml-auto mr-auto hidden dark:block" />
        </button>
      </div>
    </header>
  );
}
