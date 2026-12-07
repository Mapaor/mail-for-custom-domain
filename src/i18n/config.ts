export const supportedLocales = ['en', 'es', 'ca'] as const;
export type AppLocale = (typeof supportedLocales)[number];

export function getDeploymentLocale(): AppLocale {
  const configured = process.env.APP_LOCALE?.trim().toLowerCase();
  return supportedLocales.find((locale) => locale === configured) ?? 'en';
}
