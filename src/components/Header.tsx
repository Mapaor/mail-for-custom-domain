'use client';

import { Bell, RefreshCw, Moon, Sun } from 'lucide-react';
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
    <header className="bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 px-4 sm:px-6 lg:px-8 py-3 sm:py-4 flex items-center justify-between">
      <h2 className="ml-14 text-lg sm:text-xl lg:text-2xl font-semibold text-gray-900 dark:text-white lg:ml-0">{title}</h2>
      
      <div className="flex items-center gap-2 sm:gap-3">
        {onEnableNotifications && (
          <button
            onClick={onEnableNotifications}
            disabled={isSyncingNotifications || isEnablingNotifications || (notificationPermission === 'denied' && !isPushSubscribed) || (notificationPermission === 'unsupported' && !isPushSubscribed)}
            aria-pressed={Boolean(isPushSubscribed)}
            aria-label={isPushSubscribed ? t('header.turnOffAlerts') : t('header.turnOnAlerts')}
            title={notificationError || undefined}
            className="flex items-center justify-center gap-2 px-3 sm:px-4 py-2 text-xs sm:text-sm font-medium text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            <Bell className={`block w-4 h-4 shrink-0 ${isPushSubscribed ? 'text-green-600 dark:text-green-400' : ''}`} />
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
            className="flex items-center gap-2 px-3 sm:px-4 py-2 text-xs sm:text-sm font-medium text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            <RefreshCw className={`ml-auto mr-auto w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">{t('header.refresh')}</span>
          </button>
        )}
        
        {/* CSS-only theme toggle - both icons rendered, CSS controls visibility */}
        <button
          onClick={() => {
            console.log('Theme button clicked!');
            toggleTheme();
          }}
          className="p-2 text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-600 transition-colors"
          aria-label={t('header.toggleTheme')}
        >
          <Moon className="w-5 h-5 ml-auto mr-auto dark:hidden" />
          <Sun className="w-5 h-5 ml-auto mr-auto hidden dark:block" />
        </button>
      </div>
    </header>
  );
}
