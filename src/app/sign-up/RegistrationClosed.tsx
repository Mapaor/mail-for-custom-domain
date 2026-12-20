import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { XCircle } from 'lucide-react';

/**
 * Registration Closed Component
 * Displayed when ALLOW_AUTO_REGISTER is not set to TRUE
 */
export default async function RegistrationClosed() {
  const t = await getTranslations('Auth');

  return (
    <div className="bg-surface rounded-xl shadow-lg in-data-[appearance=soft]:shadow-none p-6 sm:p-8">
      <div className="text-center space-y-4">
        <div className="flex justify-center">
          <XCircle className="w-16 h-16 text-red-500 dark:text-red-400" />
        </div>
        <h2 className="text-2xl font-bold text-foreground">{t('registrationClosed')}</h2>
        <p className="text-muted dark:text-subtle">
          {t('registrationClosedDescription')}
        </p>
        <div className="pt-4">
          <Link
            href="/sign-in"
            className="inline-block px-6 py-3 bg-action text-accent-foreground font-medium rounded-lg hover:bg-action-hover transition-colors"
          >
            {t('goToSignIn')}
          </Link>
        </div>
      </div>
    </div>
  );
}
