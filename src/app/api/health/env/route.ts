import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const noStore = { 'Cache-Control': 'no-store' };
const cloudflareApiBase = 'https://api.cloudflare.com/client/v4';

type CheckStatus = 'valid' | 'invalid' | 'unverified' | 'missing' | 'not_applicable';
type EnvCheck = {
  status: CheckStatus;
  message?: string;
};

function hasValue(name: string): boolean {
  return Boolean(process.env[name]?.trim());
}

function isValidUrl(name: string): boolean {
  const value = process.env[name]?.trim();
  if (!value) return false;

  try {
    const url = new URL(value);
    return url.protocol === 'https:';
  } catch {
    return false;
  }
}

function validEnv(name: string, validator?: () => boolean): EnvCheck {
  if (!hasValue(name)) return { status: 'missing' };
  if (validator && !validator()) return { status: 'invalid', message: 'Invalid format' };
  return { status: 'unverified' };
}

function isAuthorized(request: NextRequest, expectedPassword: string): boolean {
  const authorization = request.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) return false;

  const provided = Buffer.from(authorization.slice('Bearer '.length));
  const expected = Buffer.from(expectedPassword);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

async function verifyCloudflareToken(): Promise<EnvCheck> {
  const token = process.env.CLOUDFLARE_API_KEY?.trim();
  const zoneId = process.env.CLOUDFLARE_ZONE_ID?.trim();

  if (!token) return { status: 'missing' };
  if (!zoneId) return { status: 'missing', message: 'Cloudflare zone ID is missing' };

  try {
    const response = await fetch(`${cloudflareApiBase}/user/tokens/verify`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
      cache: 'no-store',
    });
    if (!response.ok) return { status: 'invalid', message: 'Cloudflare token verification failed' };

    const result: unknown = await response.json();
    if (
      typeof result === 'object' && result !== null && 'success' in result &&
      (result as { success?: unknown }).success === true
    ) {
      return { status: 'valid' };
    }

    return { status: 'invalid', message: 'Cloudflare token verification failed' };
  } catch {
    return { status: 'unverified', message: 'Cloudflare verification request failed' };
  }
}

export async function GET(request: NextRequest) {
  const adminPassword = process.env.HEALTH_ADMIN_PASSWORD?.trim();
  if (!adminPassword) {
    return NextResponse.json(
      { error: 'Environment diagnostics are not configured' },
      { status: 503, headers: noStore },
    );
  }

  if (!isAuthorized(request, adminPassword)) {
    return NextResponse.json(
      { error: 'Unauthorized' },
      { status: 401, headers: noStore },
    );
  }

  const checks: Record<string, EnvCheck> = {
    NEXT_PUBLIC_APEX_DOMAIN: validEnv('NEXT_PUBLIC_APEX_DOMAIN'),
    NEXT_PUBLIC_SITE_URL: validEnv('NEXT_PUBLIC_SITE_URL', () => isValidUrl('NEXT_PUBLIC_SITE_URL')),
    SMTP2GO_API_KEY: validEnv('SMTP2GO_API_KEY'),
    CLOUDFLARE_API_KEY: await verifyCloudflareToken(),
    CLOUDFLARE_ZONE_ID: validEnv('CLOUDFLARE_ZONE_ID'),
    NEON_AUTH_BASE_URL: validEnv('NEON_AUTH_BASE_URL', () => isValidUrl('NEON_AUTH_BASE_URL')),
    NEON_JWKS_URL: validEnv('NEON_JWKS_URL', () => isValidUrl('NEON_JWKS_URL')),
    NEON_DATA_API_URL: validEnv('NEON_DATA_API_URL', () => isValidUrl('NEON_DATA_API_URL')),
    NEON_DATABASE_URL: validEnv('NEON_DATABASE_URL', () => {
      try {
        return new URL(process.env.NEON_DATABASE_URL!).protocol === 'postgresql:';
      } catch {
        return false;
      }
    }),
    NEON_AUTH_COOKIE_SECRET: validEnv('NEON_AUTH_COOKIE_SECRET'),
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: validEnv('NEXT_PUBLIC_VAPID_PUBLIC_KEY'),
    VAPID_PUBLIC_KEY: validEnv('VAPID_PUBLIC_KEY'),
    VAPID_PRIVATE_KEY: validEnv('VAPID_PRIVATE_KEY'),
    SUPPORT_EMAIL: validEnv('SUPPORT_EMAIL', () => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(process.env.SUPPORT_EMAIL!.trim())),
    APP_LOCALE: validEnv('APP_LOCALE', () => ['en', 'es', 'ca'].includes(process.env.APP_LOCALE!.trim().toLowerCase())),
    ALLOW_AUTO_REGISTER: validEnv('ALLOW_AUTO_REGISTER', () => ['TRUE', 'FALSE'].includes(process.env.ALLOW_AUTO_REGISTER!.trim().toUpperCase())),
    ASK_PASSPHRASE: validEnv('ASK_PASSPHRASE', () => ['TRUE', 'FALSE'].includes(process.env.ASK_PASSPHRASE!.trim().toUpperCase())),
    PASSPHRASE: process.env.ASK_PASSPHRASE?.trim().toUpperCase() === 'TRUE'
      ? validEnv('PASSPHRASE')
      : { status: 'not_applicable' },
    HEALTH_ADMIN_PASSWORD: { status: 'valid' },
  };

  const statuses = Object.values(checks).map(({ status }) => status);
  const overall = statuses.includes('missing') || statuses.includes('invalid')
    ? 'degraded'
    : statuses.includes('unverified')
      ? 'partial'
      : 'ok';

  return NextResponse.json(
    { status: overall, checks },
    { headers: noStore },
  );
}
