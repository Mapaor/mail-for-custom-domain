import { timingSafeEqual } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const noStore = { 'Cache-Control': 'no-store' };
const cloudflareApiBase = 'https://api.cloudflare.com/client/v4';

type CheckStatus = 'valid' | 'configured' | 'invalid' | 'unverified' | 'missing' | 'not_applicable';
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

function configuredEnv(name: string, validator?: () => boolean): EnvCheck {
  if (!hasValue(name)) return { status: 'missing' };
  if (validator && !validator()) return { status: 'invalid', message: 'Invalid format' };
  return { status: 'configured' };
}

function isAuthorized(request: NextRequest, expectedPassword: string): boolean {
  const authorization = request.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) return false;

  const provided = Buffer.from(authorization.slice('Bearer '.length));
  const expected = Buffer.from(expectedPassword);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

async function verifyCloudflare(): Promise<{ token: EnvCheck; zone: EnvCheck }> {
  const token = process.env.CLOUDFLARE_API_KEY?.trim();
  const zoneId = process.env.CLOUDFLARE_ZONE_ID?.trim();
  if (!token) return { token: { status: 'missing' }, zone: { status: 'not_applicable' } };

  try {
    const tokenResponse = await fetch(`${cloudflareApiBase}/user/tokens/verify`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
      cache: 'no-store',
    });
    const tokenBody: unknown = await tokenResponse.json();
    if (!tokenResponse.ok || !isCloudflareSuccess(tokenBody)) {
      return {
        token: { status: 'invalid', message: 'Cloudflare token verification failed' },
        zone: zoneId ? { status: 'unverified' } : { status: 'missing', message: 'Cloudflare zone ID is missing' },
      };
    }
  } catch {
    const unavailable = { status: 'unverified' as const, message: 'Cloudflare verification request failed' };
    return {
      token: unavailable,
      zone: zoneId ? unavailable : { status: 'missing', message: 'Cloudflare zone ID is missing' },
    };
  }

  if (!zoneId) {
    return {
      token: { status: 'valid' },
      zone: { status: 'missing', message: 'Cloudflare zone ID is missing' },
    };
  }

  try {
    const zoneResponse = await fetch(
      `${cloudflareApiBase}/zones/${encodeURIComponent(zoneId)}/dns_records?per_page=1`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10000),
        cache: 'no-store',
      },
    );
    const zoneBody: unknown = await zoneResponse.json();
    if (!zoneResponse.ok || !isCloudflareSuccess(zoneBody)) {
      return {
        token: { status: 'valid' },
        zone: { status: 'invalid', message: 'Cloudflare zone access failed' },
      };
    }
    return {
      token: { status: 'valid' },
      zone: { status: 'valid', message: 'Cloudflare zone read access verified; DNS edit permission was not tested' },
    };
  } catch {
    return {
      token: { status: 'valid' },
      zone: { status: 'unverified', message: 'Cloudflare verification request failed' },
    };
  }
}

function isCloudflareSuccess(body: unknown): boolean {
  return typeof body === 'object' && body !== null && 'success' in body &&
    (body as { success?: unknown }).success === true;
}

async function verifyNeonWriteAccess(): Promise<EnvCheck> {
  const databaseUrl = (process.env.NEON_DATABASE_URL || process.env.DATABASE_URL)?.trim();
  if (!databaseUrl) return { status: 'missing' };
  try {
    const parsedUrl = new URL(databaseUrl);
    if (!['postgres:', 'postgresql:'].includes(parsedUrl.protocol) || !parsedUrl.hostname) {
      return { status: 'invalid', message: 'Invalid format' };
    }
  } catch {
    return { status: 'invalid', message: 'Invalid format' };
  }

  try {
    const sql = neon(databaseUrl);
    const rows = await sql`SELECT
      to_regclass('public.profiles') IS NOT NULL AS profiles_exists,
      to_regclass('public.emails') IS NOT NULL AS emails_exists,
      CASE WHEN to_regclass('public.profiles') IS NOT NULL
        THEN has_table_privilege(current_user, 'public.profiles', 'INSERT,UPDATE') ELSE false END AS profiles_editable,
      CASE WHEN to_regclass('public.emails') IS NOT NULL
        THEN has_table_privilege(current_user, 'public.emails', 'INSERT,UPDATE') ELSE false END AS emails_editable`;
    const result = rows[0] as Record<string, boolean> | undefined;
    if (!result?.profiles_exists || !result.emails_exists) {
      return { status: 'invalid', message: 'Required application tables are missing' };
    }
    return result.profiles_editable && result.emails_editable
      ? { status: 'valid', message: 'Database connection and INSERT/UPDATE grants verified; no write was attempted' }
      : { status: 'invalid', message: 'Database role cannot insert and update application data' };
  } catch {
    return { status: 'unverified', message: 'Neon database verification request failed' };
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

  const cloudflare = await verifyCloudflare();
  const checks: Record<string, EnvCheck> = {
    NEXT_PUBLIC_APEX_DOMAIN: configuredEnv('NEXT_PUBLIC_APEX_DOMAIN'),
    NEXT_PUBLIC_SITE_URL: configuredEnv('NEXT_PUBLIC_SITE_URL', () => isValidUrl('NEXT_PUBLIC_SITE_URL')),
    SMTP2GO_API_KEY: configuredEnv('SMTP2GO_API_KEY'),
    CLOUDFLARE_API_KEY: cloudflare.token,
    CLOUDFLARE_ZONE_ID: cloudflare.zone,
    NEON_AUTH_BASE_URL: configuredEnv('NEON_AUTH_BASE_URL', () => isValidUrl('NEON_AUTH_BASE_URL')),
    NEON_JWKS_URL: configuredEnv('NEON_JWKS_URL', () => isValidUrl('NEON_JWKS_URL')),
    NEON_DATA_API_URL: configuredEnv('NEON_DATA_API_URL', () => isValidUrl('NEON_DATA_API_URL')),
    NEON_DATABASE_URL: await verifyNeonWriteAccess(),
    NEON_AUTH_COOKIE_SECRET: configuredEnv('NEON_AUTH_COOKIE_SECRET'),
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: configuredEnv('NEXT_PUBLIC_VAPID_PUBLIC_KEY'),
    VAPID_PUBLIC_KEY: configuredEnv('VAPID_PUBLIC_KEY'),
    VAPID_PRIVATE_KEY: configuredEnv('VAPID_PRIVATE_KEY'),
    SUPPORT_EMAIL: configuredEnv('SUPPORT_EMAIL', () => /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(process.env.SUPPORT_EMAIL!.trim())),
    APP_LOCALE: configuredEnv('APP_LOCALE', () => ['en', 'es', 'ca'].includes(process.env.APP_LOCALE!.trim().toLowerCase())),
    ALLOW_AUTO_REGISTER: configuredEnv('ALLOW_AUTO_REGISTER', () => ['TRUE', 'FALSE'].includes(process.env.ALLOW_AUTO_REGISTER!.trim().toUpperCase())),
    ASK_PASSPHRASE: configuredEnv('ASK_PASSPHRASE', () => ['TRUE', 'FALSE'].includes(process.env.ASK_PASSPHRASE!.trim().toUpperCase())),
    PASSPHRASE: process.env.ASK_PASSPHRASE?.trim().toUpperCase() === 'TRUE'
      ? configuredEnv('PASSPHRASE')
      : { status: 'not_applicable' },
    HEALTH_ADMIN_PASSWORD: { status: 'valid' },
  };

  const statuses = Object.values(checks).map(({ status }) => status);
  const overall = statuses.includes('missing') || statuses.includes('invalid')
    ? 'degraded'
    : statuses.includes('unverified') || statuses.includes('configured')
      ? 'partial'
      : 'ok';

  return NextResponse.json(
    { status: overall, checks },
    { headers: noStore },
  );
}
