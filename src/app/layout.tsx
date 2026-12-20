import "./globals.css";
import { getDeploymentAppearance } from "@/lib/appearance";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { AppearanceProvider } from "@/contexts/AppearanceContext";
import { PwaRegistration } from "@/components/PwaRegistration";
import type { Metadata, Viewport } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";

const siteDomain = process.env.NEXT_PUBLIC_APEX_DOMAIN || "example.com";
const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "https://mail.example.com";

export const viewport: Viewport = { themeColor: "#0f172a" };

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('Site');
  const locale = await getLocale();
  const siteName = t('name', { domain: siteDomain });
  const siteDescription = t('description');

  return {
  manifest: "/manifest.webmanifest",
  title: {
    default: siteName,
    template: `%s | ${siteName}`,
  },
  description: siteDescription,
  applicationName: siteName,
  metadataBase: new URL(siteUrl),
  openGraph: {
    type: "website",
    locale: { en: 'en_US', es: 'es_ES', ca: 'ca_ES' }[locale] || 'en_US',
    url: siteUrl,
    siteName: siteName,
    title: siteName,
    description: siteDescription,
    images: [
      {
        url: "/logo/og-image.png",
        width: 1200,
        height: 630,
        alt: siteName,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: siteName,
    description: siteDescription,
    images: ["/logo/og-image.png"],
  },
  robots: {
    index: false,
    follow: false,
    noarchive: true,
    nosnippet: true,
    noimageindex: true,
  },
  icons: {
    icon: [
      { url: "/pwa-icon.svg", type: "image/svg+xml" },
    ],
    apple: "/apple-touch-icon.png",
  },
  };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const locale = await getLocale();
  const messages = await getMessages();
  const appearance = getDeploymentAppearance();

  return (
    <html lang={locale} data-appearance={appearance} suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5" />
        <meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)" />
        <meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" />
        <link rel="canonical" href={siteUrl} />
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                try {
                  var theme = localStorage.getItem('theme');
                  if (!theme) {
                    theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
                  }
                  if (theme === 'dark') {
                    document.documentElement.classList.add('dark');
                  }
                } catch (e) {}
              })();
            `,
          }}
        />
      </head>
      <body>
        <AppearanceProvider appearance={appearance}>
          <NextIntlClientProvider locale={locale} messages={messages}>
            <ThemeProvider>
              <PwaRegistration />
              {children}
            </ThemeProvider>
          </NextIntlClientProvider>
        </AppearanceProvider>
      </body>
    </html>
  );
}
