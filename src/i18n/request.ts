import {getRequestConfig} from 'next-intl/server';
import {getDeploymentLocale, type AppLocale} from './config';

const catalogs = {
  en: async () => Promise.all([
    import('@/messages/en/auth.json'),
    import('@/messages/en/mail.json'),
    import('@/messages/en/dashboard.json'),
    import('@/messages/en/site.json')
  ]),
  es: async () => Promise.all([
    import('@/messages/es/auth.json'),
    import('@/messages/es/mail.json'),
    import('@/messages/es/dashboard.json'),
    import('@/messages/es/site.json')
  ]),
  ca: async () => Promise.all([
    import('@/messages/ca/auth.json'),
    import('@/messages/ca/mail.json'),
    import('@/messages/ca/dashboard.json'),
    import('@/messages/ca/site.json')
  ])
} satisfies Record<AppLocale, () => Promise<unknown>>;

export default getRequestConfig(async () => {
  const locale = getDeploymentLocale();
  const [auth, mail, dashboard, site] = await catalogs[locale]();

  return {
    locale,
    messages: {
      ...auth.default,
      ...mail.default,
      ...dashboard.default,
      ...site.default
    }
  };
});
