import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

if (process.env.R2_UPLOAD_CONFORMANCE_ENABLED !== undefined &&
    (process.env.VERCEL_ENV === 'production' ||
     (process.env.NODE_ENV === 'production' && process.env.VERCEL_ENV !== 'preview'))) {
  throw new Error('R2 upload conformance configuration is forbidden in Production');
}

const nextConfig: NextConfig = { agentRules: false };

export default createNextIntlPlugin("./src/i18n/request.ts")(nextConfig);
