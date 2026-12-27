import { timingSafeEqual } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { NextRequest, NextResponse } from 'next/server';
import { isPushConfigured } from '@/lib/push';
import { findAliasWebhookUrl } from '@/lib/mail/webhook-endpoints';
import { storageConfiguration } from '@/lib/mail/attachment-policy';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const noStore = { 'Cache-Control': 'no-store' };
const cloudflareApiBase = 'https://api.cloudflare.com/client/v4';

type CheckStatus = 'valid' | 'format_valid' | 'configured' | 'invalid' | 'unverified' | 'warning' | 'missing' | 'not_applicable';
type EnvCheck = {
  status: CheckStatus;
  message?: string;
  messageParams?: Record<string, string | number>;
  atMaxLevel?: boolean;
};

function hasValue(name: string): boolean {
  return Boolean(process.env[name]?.trim());
}


function isValidDomain(name: string): boolean {
  const value = process.env[name]?.trim();
  return Boolean(value && /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(value));
}

function isValidCookieSecret(): boolean {
  const value = process.env.NEON_AUTH_COOKIE_SECRET;
  if (!value || value.length < 32) return false;
  return [...value].every((character) => {
    const code = character.charCodeAt(0);
    return code >= 0x21 && code <= 0x7e;
  });
}

function configuredEnv(name: string, validator?: () => boolean, atMaxLevel = false): EnvCheck {
  if (!hasValue(name)) return { status: 'missing' };
  if (!validator) return { status: 'configured', atMaxLevel };
  return validator()
    ? { status: 'format_valid', atMaxLevel: true }
    : { status: 'invalid', message: 'Invalid format' };
}

function verifyR2Configuration(): Record<string, EnvCheck> {
  const names = [
    'CLOUDFLARE_R2_ACCOUNT_ID', 'CLOUDFLARE_R2_BUCKET',
    'CLOUDFLARE_R2_ACCESS_KEY_ID', 'CLOUDFLARE_R2_SECRET_ACCESS_KEY',
  ] as const;
  return Object.fromEntries(names.map((name) => [
    name,
    hasValue(name) || process.env.STORAGE_METHOD === 'cloudflare'
      ? configuredEnv(name)
      : { status: 'not_applicable' as const },
  ]));
}

function isAuthorized(request: NextRequest, expectedPassword: string): boolean {
  const authorization = request.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) return false;

  const provided = Buffer.from(authorization.slice('Bearer '.length));
  const expected = Buffer.from(expectedPassword);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

async function verifyCloudflare(): Promise<{
  token: EnvCheck;
  zone: EnvCheck;
  adminDns: EnvCheck;
  spf: EnvCheck;
  dkim: EnvCheck;
  dmarc: EnvCheck;
  dmarcReports: EnvCheck;
  resendDkim: EnvCheck;
  resendSend: EnvCheck;
  resendReturnPath: EnvCheck;
}> {
  const token = process.env.CLOUDFLARE_API_KEY?.trim();
  const zoneId = process.env.CLOUDFLARE_ZONE_ID?.trim();
  const apexDomain = process.env.NEXT_PUBLIC_APEX_DOMAIN?.trim();
  if (!token) {
    return {
      token: { status: 'missing' },
      zone: { status: 'not_applicable' },
      adminDns: { status: 'not_applicable' },
      spf: { status: 'not_applicable' },
      dkim: { status: 'not_applicable' },
      dmarc: { status: 'not_applicable' },
      dmarcReports: { status: 'not_applicable' },
      resendDkim: { status: 'not_applicable' },
      resendSend: { status: 'not_applicable' },
      resendReturnPath: { status: 'not_applicable' },
    };
  }
  if (!zoneId) {
    return {
      token: { status: 'unverified', message: 'Cloudflare zone ID is missing' },
      zone: { status: 'missing', message: 'Cloudflare zone ID is missing' },
      adminDns: { status: 'not_applicable' },
      spf: { status: 'not_applicable' },
      dkim: { status: 'not_applicable' },
      dmarc: { status: 'not_applicable' },
      dmarcReports: { status: 'not_applicable' },
      resendDkim: { status: 'not_applicable' },
      resendSend: { status: 'not_applicable' },
      resendReturnPath: { status: 'not_applicable' },
    };
  }

  try {
    const url = new URL(`${cloudflareApiBase}/zones/${encodeURIComponent(zoneId)}/dns_records`);
    url.searchParams.set('type', 'TXT');
    url.searchParams.set('per_page', '5000');
    if (apexDomain) url.searchParams.set('name', apexDomain);

    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
      cache: 'no-store',
    });
    const body: unknown = await response.json();
    if (response.ok && isCloudflareSuccess(body)) {
      const records = typeof body === 'object' && body !== null && 'result' in body &&
        Array.isArray((body as { result?: unknown }).result)
        ? (body as { result: unknown[] }).result
        : null;
      if (!records) {
        const unavailable = { status: 'unverified' as const, message: 'Cloudflare returned an unexpected DNS records response' };
        return {
          token: { status: 'valid' },
          zone: { status: 'valid' },
          adminDns: unavailable,
          spf: unavailable,
          dkim: unavailable,
          dmarc: unavailable,
          dmarcReports: unavailable,
          resendDkim: unavailable,
          resendSend: unavailable,
          resendReturnPath: unavailable,
        };
      }
      if (!apexDomain) {
        const domainMissing = { status: 'missing' as const, message: 'Apex domain is missing' };
        return {
          token: { status: 'valid' },
          zone: { status: 'valid', message: 'Cloudflare token can read DNS records in this zone; DNS edit permission was not tested' },
          adminDns: domainMissing,
          spf: domainMissing,
          dkim: domainMissing,
          dmarc: domainMissing,
          dmarcReports: domainMissing,
          resendDkim: domainMissing,
          resendSend: domainMissing,
          resendReturnPath: domainMissing,
        };
      }
      const [dkim, dmarcChecks, resendDkim, resendSend, resendReturnPath] = await Promise.all([
        verifyDkimDns(token, zoneId, apexDomain),
        verifyDmarcDns(token, zoneId, apexDomain),
        verifyResendDkimDns(token, zoneId, apexDomain),
        verifyResendCnameDns(token, zoneId, apexDomain, 'send.rs', (target) => target === 'send.forge.rmta.net'),
        verifyResendCnameDns(token, zoneId, apexDomain, 'rsend.rs', (target) => target.startsWith('rsend-') && target.endsWith('.forge.rmta.net')),
      ]);
      return {
        token: { status: 'valid' },
        zone: { status: 'valid', message: 'Cloudflare token can read DNS records in this zone; DNS edit permission was not tested' },
        adminDns: await checkAdminForwardEmailDns(records, apexDomain),
        spf: checkSpfDns(records, apexDomain),
        dkim,
        dmarc: dmarcChecks.policy,
        dmarcReports: dmarcChecks.reports,
        resendDkim,
        resendSend,
        resendReturnPath,
      };
    }
    if (response.status === 401) {
      return {
        token: { status: 'invalid', message: 'Cloudflare rejected the API token' },
        zone: { status: 'unverified' },
        adminDns: { status: 'unverified' },
        spf: { status: 'unverified' },
        dkim: { status: 'unverified' },
        dmarc: { status: 'unverified' },
        dmarcReports: { status: 'unverified' },
        resendDkim: { status: 'unverified' },
        resendSend: { status: 'unverified' },
        resendReturnPath: { status: 'unverified' },
      };
    }
    if (response.status === 403 || response.status === 404 || response.status === 400) {
      return {
        token: { status: 'unverified' },
        zone: { status: 'invalid', message: 'Cloudflare denied DNS read access or the zone ID is incorrect' },
        adminDns: { status: 'unverified' },
        spf: { status: 'unverified' },
        dkim: { status: 'unverified' },
        dmarc: { status: 'unverified' },
        dmarcReports: { status: 'unverified' },
        resendDkim: { status: 'unverified' },
        resendSend: { status: 'unverified' },
        resendReturnPath: { status: 'unverified' },
      };
    }
    return {
      token: { status: 'unverified', message: 'Cloudflare verification request failed' },
      zone: { status: 'unverified', message: 'Cloudflare verification request failed' },
      adminDns: { status: 'unverified', message: 'Cloudflare verification request failed' },
      spf: { status: 'unverified', message: 'Cloudflare verification request failed' },
      dkim: { status: 'unverified', message: 'Cloudflare verification request failed' },
      dmarc: { status: 'unverified', message: 'Cloudflare verification request failed' },
      dmarcReports: { status: 'unverified', message: 'Cloudflare verification request failed' },
      resendDkim: { status: 'unverified', message: 'Cloudflare verification request failed' },
      resendSend: { status: 'unverified', message: 'Cloudflare verification request failed' },
      resendReturnPath: { status: 'unverified', message: 'Cloudflare verification request failed' },
    };
  } catch {
    const unavailable = { status: 'unverified' as const, message: 'Cloudflare verification request failed' };
    return {
      token: unavailable,
      zone: unavailable,
      adminDns: unavailable,
      spf: unavailable,
      dkim: unavailable,
      dmarc: unavailable,
      dmarcReports: unavailable,
      resendDkim: unavailable,
      resendSend: unavailable,
      resendReturnPath: unavailable,
    };
  }
}

async function checkAdminForwardEmailDns(records: unknown[], apexDomain: string): Promise<EnvCheck> {
  const normalizedApex = (apexDomain.endsWith('.') ? apexDomain.slice(0, -1) : apexDomain).toLowerCase();
  const adminRecords: string[][] = [];

  for (const record of records) {
    if (typeof record !== 'object' || record === null) continue;
    const dnsRecord = record as { type?: unknown; name?: unknown; content?: unknown };
    if (dnsRecord.type !== 'TXT' || typeof dnsRecord.name !== 'string' || typeof dnsRecord.content !== 'string') continue;
    const recordName = dnsRecord.name.endsWith('.') ? dnsRecord.name.slice(0, -1) : dnsRecord.name;
    if (recordName.toLowerCase() !== normalizedApex) continue;

    let content = dnsRecord.content.trim();
    if ((content.startsWith('"') && content.endsWith('"')) || (content.startsWith("'") && content.endsWith("'"))) {
      content = content.slice(1, -1);
    }
    const prefix = 'forward-email=';
    const prefixIndex = content.toLowerCase().indexOf(prefix);
    if (prefixIndex < 0) continue;

    const rules = content.slice(prefixIndex + prefix.length).split(',');
    const targets = rules.flatMap((rule) => {
      const separator = rule.indexOf(':');
      return separator > 0 && rule.slice(0, separator).trim().toLowerCase() === 'admin'
        ? [rule.slice(separator + 1).trim()]
        : [];
    });
    if (targets.length > 0) adminRecords.push(targets);
  }

  if (adminRecords.length === 0) {
    return { status: 'missing', message: 'No admin ForwardEmail TXT record exists at the apex domain' };
  }
  if (adminRecords.length > 1) {
    return { status: 'warning', message: 'Multiple admin ForwardEmail TXT records exist; remove the old manual record after app signup' };
  }

  let expectedWebhook: string | null;
  try {
    expectedWebhook = await findAliasWebhookUrl('admin');
  } catch {
    return { status: 'unverified', message: 'Neon database verification request failed' };
  }
  // Health checks must never provision a token or change the delivery configuration.
  if (!expectedWebhook) {
    return { status: 'warning', message: 'The admin alias has no stored per-user webhook endpoint; run the admin webhook DNS migration' };
  }
  if (adminRecords[0].includes(expectedWebhook)) return { status: 'valid' };
  if (adminRecords[0].some((target) => {
    const normalizedTarget = target.toLowerCase();
    return normalizedTarget.startsWith('https://') || normalizedTarget.startsWith('http://');
  })) {
    return { status: 'warning', message: 'The admin TXT webhook URL does not match the admin-owned per-user endpoint; run the admin webhook DNS migration' };
  }
  return { status: 'warning', message: 'The admin TXT only contains the manual forward; it has no app webhook' };
}

function normalizeDnsName(name: string): string {
  return (name.endsWith('.') ? name.slice(0, -1) : name).toLowerCase();
}

function normalizeTxtContent(content: string): string {
  const trimmed = content.trim();
  return (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ? trimmed.slice(1, -1)
    : trimmed;
}

function checkSpfDns(records: unknown[], apexDomain: string): EnvCheck {
  const root = normalizeDnsName(apexDomain);
  const policies = records.flatMap((record) => {
    if (typeof record !== 'object' || record === null) return [];
    const dnsRecord = record as { type?: unknown; name?: unknown; content?: unknown };
    if (dnsRecord.type !== 'TXT' || typeof dnsRecord.name !== 'string' || typeof dnsRecord.content !== 'string') return [];
    if (normalizeDnsName(dnsRecord.name) !== root) return [];
    const content = normalizeTxtContent(dnsRecord.content);
    return content.toLowerCase().startsWith('v=spf1') ? [content] : [];
  });

  if (policies.length === 0) return { status: 'missing', message: 'No SPF record exists at the apex domain' };
  if (policies.length > 1) return { status: 'invalid', message: 'Multiple SPF TXT records exist at the apex domain' };

  const terms = policies[0].toLowerCase().split(/\s+/);
  return terms.includes('include:spf.smtp2go.com') && terms.at(-1) === '-all'
    ? { status: 'valid' }
    : { status: 'invalid', message: 'The SPF record must include SMTP2GO and end with -all' };
}

async function readCloudflareDnsRecords(
  token: string,
  zoneId: string,
  type: 'CNAME' | 'TXT',
  name?: string,
): Promise<{ records: unknown[] } | { error: EnvCheck }> {
  try {
    const url = new URL(`${cloudflareApiBase}/zones/${encodeURIComponent(zoneId)}/dns_records`);
    url.searchParams.set('type', type);
    url.searchParams.set('per_page', '5000');
    if (name) url.searchParams.set('name', name);
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
      cache: 'no-store',
    });
    const body: unknown = await response.json();
    if (!response.ok || !isCloudflareSuccess(body)) {
      return response.status === 400 || response.status === 401 || response.status === 403
        ? { error: { status: 'invalid', message: 'Cloudflare denied access to DNS records required for mail checks' } }
        : { error: { status: 'unverified', message: 'Cloudflare DNS record check failed' } };
    }
    const records = typeof body === 'object' && body !== null && 'result' in body &&
      Array.isArray((body as { result?: unknown }).result)
      ? (body as { result: unknown[] }).result
      : null;
    return records
      ? { records }
      : { error: { status: 'unverified', message: 'Cloudflare returned an unexpected DNS records response' } };
  } catch {
    return { error: { status: 'unverified', message: 'Cloudflare DNS record check failed' } };
  }
}

async function verifyDkimDns(token: string, zoneId: string, apexDomain: string): Promise<EnvCheck> {
  const result = await readCloudflareDnsRecords(token, zoneId, 'CNAME');
  if ('error' in result) return result.error;

  const selectorSuffix = `._domainkey.${normalizeDnsName(apexDomain)}`;
  const dkimRecords = result.records.filter((record) => {
    if (typeof record !== 'object' || record === null) return false;
    const dnsRecord = record as { type?: unknown; name?: unknown };
    return dnsRecord.type === 'CNAME' && typeof dnsRecord.name === 'string' &&
      normalizeDnsName(dnsRecord.name).endsWith(selectorSuffix);
  }) as Array<{ name: string; content?: unknown; proxied?: unknown }>;

  if (dkimRecords.length === 0) {
    return { status: 'missing', message: 'No SMTP2GO DKIM CNAME record was found' };
  }
  const expectedTarget = 'dkim.smtp2go.net';
  return dkimRecords.some((record) => typeof record.content === 'string' &&
    normalizeDnsName(normalizeTxtContent(record.content)) === expectedTarget && record.proxied !== true)
    ? { status: 'valid' }
    : { status: 'invalid', message: 'The DKIM CNAME must point to dkim.smtp2go.net and be DNS-only' };
}

async function verifyDmarcDns(
  token: string,
  zoneId: string,
  apexDomain: string,
): Promise<{ policy: EnvCheck; reports: EnvCheck }> {
  const dmarcName = `_dmarc.${apexDomain}`;
  const result = await readCloudflareDnsRecords(token, zoneId, 'TXT', dmarcName);
  if ('error' in result) return { policy: result.error, reports: result.error };

  const policies = result.records.flatMap((record) => {
    if (typeof record !== 'object' || record === null) return [];
    const dnsRecord = record as { type?: unknown; name?: unknown; content?: unknown };
    if (dnsRecord.type !== 'TXT' || typeof dnsRecord.name !== 'string' || typeof dnsRecord.content !== 'string') return [];
    if (normalizeDnsName(dnsRecord.name) !== normalizeDnsName(dmarcName)) return [];
    const content = normalizeTxtContent(dnsRecord.content);
    return content.toLowerCase().startsWith('v=dmarc1') ? [content] : [];
  });

  if (policies.length === 0) {
    const missing = { status: 'missing' as const, message: 'No DMARC TXT record was found at _dmarc' };
    return { policy: missing, reports: missing };
  }
  if (policies.length > 1) {
    const invalid = { status: 'invalid' as const, message: 'Multiple DMARC TXT records exist at _dmarc' };
    return { policy: invalid, reports: invalid };
  }

  const tags = new Map(policies[0].split(';').flatMap((part) => {
    const separator = part.indexOf('=');
    return separator > 0 ? [[part.slice(0, separator).trim().toLowerCase(), part.slice(separator + 1).trim().toLowerCase()]] : [];
  }));
  const policyValue = tags.get('p') ?? '';
  const percentageValue = tags.get('pct') ?? '100';
  const percentage = Number(percentageValue);
  const dkimAlignment = tags.get('adkim') ?? 'r';
  const spfAlignment = tags.get('aspf') ?? 'r';
  const validPolicy = tags.get('v') === 'dmarc1' && ['none', 'quarantine', 'reject'].includes(policyValue);
  const validSettings = /^(?:100|[0-9]{1,2})$/.test(percentageValue) &&
    ['r', 's'].includes(dkimAlignment) && ['r', 's'].includes(spfAlignment);
  const policy: EnvCheck = !validPolicy
    ? { status: 'invalid', message: 'The DMARC TXT must declare v=DMARC1 and a valid p policy' }
    : !validSettings
      ? { status: 'invalid', message: 'The DMARC policy has invalid pct or alignment settings' }
      : {
        status: policyValue !== 'none' && percentage === 100 && dkimAlignment === 's' && spfAlignment === 's'
          ? 'valid'
          : 'warning',
        message: policyValue === 'none'
          ? 'DMARC is in monitoring mode'
          : percentage < 100
            ? 'DMARC is rolling out enforcement'
            : policyValue === 'quarantine'
              ? 'DMARC is enforcing quarantine'
              : 'DMARC is enforcing reject',
        messageParams: {
          policy: policyValue,
          percentage,
          dkimAlignment: dkimAlignment === 's' ? 'strict' : 'relaxed',
          spfAlignment: spfAlignment === 's' ? 'strict' : 'relaxed',
        },
      };
  const expectedAddress = `dmarc-reports@${apexDomain}`.toLowerCase();
  const reportUris = tags.get('rua')?.split(',') ?? [];
  const reports = reportUris.some((uri) => uri.trim().toLowerCase() === `mailto:${expectedAddress}`)
    ? { status: 'valid' as const }
    : { status: 'missing' as const, message: 'The DMARC rua tag must include dmarc-reports at the apex domain' };
  return { policy, reports };
}

async function verifyResendDkimDns(token: string, zoneId: string, apexDomain: string): Promise<EnvCheck> {
  const name = `resend._domainkey.rs.${apexDomain}`;
  const result = await readCloudflareDnsRecords(token, zoneId, 'TXT', name);
  if ('error' in result) return result.error;

  const normalizedName = normalizeDnsName(name);
  const matchingRecords = result.records.filter((record) => {
    if (typeof record !== 'object' || record === null) return false;
    const dnsRecord = record as { type?: unknown; name?: unknown; content?: unknown };
    return dnsRecord.type === 'TXT' && typeof dnsRecord.name === 'string' &&
      normalizeDnsName(dnsRecord.name) === normalizedName && typeof dnsRecord.content === 'string';
  }) as Array<{ content: string }>;
  if (matchingRecords.length === 0) return { status: 'missing', message: 'Resend DKIM TXT record was not found' };

  const hasPublicKey = matchingRecords.some(({ content }) => normalizeTxtContent(content)
    .split(';')
    .some((tag) => tag.trim().toLowerCase().startsWith('p=') && tag.trim().slice(2).trim().length > 0));
  return hasPublicKey
    ? { status: 'valid' }
    : { status: 'invalid', message: 'Resend DKIM TXT record has no public key' };
}

async function verifyResendCnameDns(
  token: string,
  zoneId: string,
  apexDomain: string,
  relativeName: string,
  targetMatches: (target: string) => boolean,
): Promise<EnvCheck> {
  const name = `${relativeName}.${apexDomain}`;
  const result = await readCloudflareDnsRecords(token, zoneId, 'CNAME', name);
  if ('error' in result) return result.error;

  const normalizedName = normalizeDnsName(name);
  const matchingRecords = result.records.filter((record) => {
    if (typeof record !== 'object' || record === null) return false;
    const dnsRecord = record as { type?: unknown; name?: unknown };
    return dnsRecord.type === 'CNAME' && typeof dnsRecord.name === 'string' &&
      normalizeDnsName(dnsRecord.name) === normalizedName;
  }) as Array<{ content?: unknown; proxied?: unknown }>;
  if (matchingRecords.length === 0) {
    return { status: 'missing', message: `Resend CNAME ${relativeName} was not found` };
  }

  const correctRecord = matchingRecords.some((record) =>
    typeof record.content === 'string' && targetMatches(normalizeDnsName(record.content)) && record.proxied !== true,
  );
  return correctRecord
    ? { status: 'valid' }
    : { status: 'invalid', message: `Resend CNAME ${relativeName} has an unexpected target or is proxied` };
}

function isCloudflareSuccess(body: unknown): boolean {
  return typeof body === 'object' && body !== null && 'success' in body &&
    (body as { success?: unknown }).success === true;
}

async function verifyResendApiKey(): Promise<EnvCheck> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) return { status: 'missing' };
  if (!/^re_[A-Za-z0-9_-]{20,}$/.test(apiKey)) {
    return { status: 'invalid', message: 'Invalid Resend API key format' };
  }

  try {
    const response = await fetch('https://api.resend.com/domains?limit=1', {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(8000),
      cache: 'no-store',
    });
    if (response.status === 401) {
      return { status: 'invalid', message: 'Resend rejected the API key' };
    }
    if (response.status === 403) {
      return {
        status: 'format_valid',
        message: 'Resend key cannot list domains; a sending-only key can be verified with the test email button',
      };
    }
    if (!response.ok) return { status: 'unverified', message: 'Resend API key verification request failed' };

    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null && 'data' in body &&
      Array.isArray((body as { data?: unknown }).data)
      ? { status: 'valid' }
      : { status: 'unverified', message: 'Resend returned an unexpected domains response' };
  } catch {
    return { status: 'unverified', message: 'Resend API key verification request failed' };
  }
}


async function verifySmtp2goApiKey(): Promise<EnvCheck> {
  const apiKey = process.env.SMTP2GO_API_KEY?.trim();
  if (!apiKey) return { status: 'missing' };

  try {
    const response = await fetch('https://api.smtp2go.com/v3/api_keys/permissions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Smtp2go-Api-Key': apiKey,
      },
      body: '{}',
      signal: AbortSignal.timeout(8000),
      cache: 'no-store',
    });
    if (response.status === 401) {
      return { status: 'invalid', message: 'SMTP2GO rejected the API key' };
    }
    if (!response.ok) {
      return response.status === 403 || response.status === 400
        ? { status: 'invalid', message: 'SMTP2GO API key cannot access its permissions endpoint' }
        : { status: 'unverified', message: 'SMTP2GO verification request failed' };
    }

    const body: unknown = await response.json();
    const permissions = typeof body === 'object' && body !== null && 'data' in body
      ? (body as { data?: unknown }).data
      : null;
    if (!Array.isArray(permissions)) {
      return { status: 'unverified', message: 'SMTP2GO returned an unexpected permissions response' };
    }
    return permissions.includes('/email/send')
      ? { status: 'valid' }
      : { status: 'invalid', message: 'SMTP2GO API key lacks email send permission' };
  } catch {
    return { status: 'unverified', message: 'SMTP2GO verification request failed' };
  }
}

async function verifyNeonAuth(): Promise<{ baseUrl: EnvCheck; jwksUrl: EnvCheck }> {
  const baseValue = process.env.NEON_AUTH_BASE_URL?.trim();
  const jwksValue = process.env.NEON_JWKS_URL?.trim();
  if (!baseValue || !jwksValue) {
    return {
      baseUrl: baseValue ? { status: 'unverified' } : { status: 'missing' },
      jwksUrl: jwksValue ? { status: 'unverified' } : { status: 'missing' },
    };
  }

  let baseUrl: URL;
  let jwksUrl: URL;
  try {
    baseUrl = new URL(baseValue);
    jwksUrl = new URL(jwksValue);
  } catch {
    return {
      baseUrl: { status: 'invalid', message: 'Invalid format' },
      jwksUrl: { status: 'invalid', message: 'Invalid format' },
    };
  }
  if (baseUrl.protocol !== 'https:' || jwksUrl.protocol !== 'https:') {
    return {
      baseUrl: { status: 'invalid', message: 'Invalid format' },
      jwksUrl: { status: 'invalid', message: 'Invalid format' },
    };
  }

  const expectedJwks = `${baseUrl.origin}${baseUrl.pathname.replace(/\/+$/, '')}/.well-known/jwks.json`;
  if (jwksUrl.href.replace(/\/+$/, '') !== expectedJwks) {
    return {
      baseUrl: { status: 'invalid', message: 'Neon JWKS URL does not match the Auth base URL' },
      jwksUrl: { status: 'invalid', message: 'Neon JWKS URL does not match the Auth base URL' },
    };
  }

  try {
    const response = await fetch(jwksUrl, {
      signal: AbortSignal.timeout(8000),
      cache: 'no-store',
    });
    if (!response.ok) {
      return response.status === 404 || response.status === 401 || response.status === 403
        ? {
            baseUrl: { status: 'invalid', message: 'Neon Auth JWKS endpoint was not available' },
            jwksUrl: { status: 'invalid', message: 'Neon Auth JWKS endpoint was not available' },
          }
        : {
            baseUrl: { status: 'unverified', message: 'Neon Auth verification request failed' },
            jwksUrl: { status: 'unverified', message: 'Neon Auth verification request failed' },
          };
    }
    const body: unknown = await response.json();
    const keys = typeof body === 'object' && body !== null && 'keys' in body
      ? (body as { keys?: unknown }).keys
      : null;
    if (!Array.isArray(keys) || keys.length === 0 || !keys.every((key) =>
      typeof key === 'object' && key !== null && 'kty' in key,
    )) {
      return {
        baseUrl: { status: 'invalid', message: 'Neon Auth returned an invalid JWKS document' },
        jwksUrl: { status: 'invalid', message: 'Neon Auth returned an invalid JWKS document' },
      };
    }
    return { baseUrl: { status: 'valid' }, jwksUrl: { status: 'valid' } };
  } catch {
    const unavailable = { status: 'unverified' as const, message: 'Neon Auth verification request failed' };
    return { baseUrl: unavailable, jwksUrl: unavailable };
  }
}

async function verifyNeonDataApi(): Promise<EnvCheck> {
  const value = process.env.NEON_DATA_API_URL?.trim();
  if (!value) return { status: 'missing' };

  let apiUrl: URL;
  try {
    apiUrl = new URL(value);
    if (apiUrl.protocol !== 'https:' || !apiUrl.pathname.replace(/\/+$/, '').endsWith('/rest/v1')) {
      return { status: 'invalid', message: 'Invalid format' };
    }
  } catch {
    return { status: 'invalid', message: 'Invalid format' };
  }

  try {
    apiUrl.pathname = `${apiUrl.pathname.replace(/\/+$/, '')}/`;
    const response = await fetch(apiUrl, {
      headers: { Accept: 'application/openapi+json, application/json' },
      signal: AbortSignal.timeout(8000),
      cache: 'no-store',
    });
    if (response.ok || response.status === 401 || response.status === 403) {
      return { status: 'valid' };
    }
    return response.status === 404
      ? { status: 'invalid', message: 'Neon Data API endpoint was not found' }
      : { status: 'unverified', message: 'Neon Data API verification request failed' };
  } catch {
    return { status: 'unverified', message: 'Neon Data API verification request failed' };
  }
}

function verifyVapidConfiguration(): Record<string, EnvCheck> {
  const names = ['NEXT_PUBLIC_VAPID_PUBLIC_KEY', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY'] as const;
  const checks = Object.fromEntries(names.map((name) => [
    name,
    process.env[name]?.trim()
      ? { status: 'format_valid' as const, atMaxLevel: true }
      : { status: 'missing' as const },
  ]));
  if (names.some((name) => !process.env[name]?.trim())) return checks;

  if (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY !== process.env.VAPID_PUBLIC_KEY) {
    return Object.fromEntries(names.map((name) => [name, {
      status: 'invalid' as const,
      message: 'VAPID public keys do not match',
    }]));
  }
  if (!isPushConfigured()) {
    return Object.fromEntries(names.map((name) => [name, {
      status: 'invalid' as const,
      message: 'VAPID key configuration is invalid',
    }]));
  }
  return checks;
}

async function verifySiteUrl(): Promise<EnvCheck> {
  const value = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (!value) return { status: 'missing' };
  let siteUrl: URL;
  try {
    siteUrl = new URL(value);
    if (siteUrl.protocol !== 'https:') return { status: 'invalid', message: 'Invalid format' };
  } catch {
    return { status: 'invalid', message: 'Invalid format' };
  }

  try {
    const response = await fetch(new URL('/api/health', siteUrl), {
      signal: AbortSignal.timeout(8000),
      cache: 'no-store',
    });
    if (!response.ok) return { status: 'invalid', message: 'Site health endpoint returned an error' };
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null && 'status' in body &&
      (body as { status?: unknown }).status === 'ok'
      ? { status: 'valid' }
      : { status: 'invalid', message: 'Site health endpoint returned an unexpected response' };
  } catch {
    return { status: 'unverified', message: 'Site health endpoint could not be reached' };
  }
}

async function verifyNeonDatabase(): Promise<Record<string, EnvCheck>> {
  const databaseUrl = (process.env.NEON_DATABASE_URL || process.env.DATABASE_URL)?.trim();
  const tableNames = [
    'public.emails',
    'public.profiles',
    'public.push_subscriptions',
    'public.conversations',
    'public.conversation_redirects',
    'public.email_references',
    'public.mail_delivery_keys',
    'public.mail_webhook_endpoints',
    'public.mail_attachments',
    'public.email_attachments',
    'public.mail_cleanup',
    'public.mail_send_attempts',
    'public.mail_send_attachments',
    'public.mail_r2_uploads',
    'public.mail_r2_audits',
    'public.mail_r2_charges',
  ] as const;
  const emptyChecks = Object.fromEntries(tableNames.map((name) => [name, { status: 'not_applicable' as const }])) as Record<string, EnvCheck>;
  const dmarcReportsUserNotApplicable = { 'dmarc-reports user': { status: 'not_applicable' as const } };
  if (!databaseUrl) return { NEON_DATABASE_URL: { status: 'missing' }, ...emptyChecks, ...dmarcReportsUserNotApplicable };

  try {
    const parsedUrl = new URL(databaseUrl);
    if (!['postgres:', 'postgresql:'].includes(parsedUrl.protocol) || !parsedUrl.hostname) {
      return { NEON_DATABASE_URL: { status: 'invalid', message: 'Invalid format' }, ...emptyChecks, ...dmarcReportsUserNotApplicable };
    }
  } catch {
    return { NEON_DATABASE_URL: { status: 'invalid', message: 'Invalid format' }, ...emptyChecks, ...dmarcReportsUserNotApplicable };
  }

  try {
    const sql = neon(databaseUrl);
    const tableRows = await sql`SELECT
      to_regclass('public.emails') IS NOT NULL AS emails_exists,
      to_regclass('public.profiles') IS NOT NULL AS profiles_exists,
      to_regclass('public.push_subscriptions') IS NOT NULL AS push_subscriptions_exists,
      to_regclass('public.conversations') IS NOT NULL AS conversations_exists,
      to_regclass('public.conversation_redirects') IS NOT NULL AS conversation_redirects_exists,
      to_regclass('public.email_references') IS NOT NULL AS email_references_exists,
      to_regclass('public.mail_delivery_keys') IS NOT NULL AS mail_delivery_keys_exists,
      to_regclass('public.mail_webhook_endpoints') IS NOT NULL AS mail_webhook_endpoints_exists,
      to_regclass('public.mail_attachments') IS NOT NULL AS mail_attachments_exists,
      to_regclass('public.email_attachments') IS NOT NULL AS email_attachments_exists,
      to_regclass('public.mail_cleanup') IS NOT NULL AS mail_cleanup_exists,
      to_regclass('public.mail_send_attempts') IS NOT NULL AS mail_send_attempts_exists,
      to_regclass('public.mail_send_attachments') IS NOT NULL AS mail_send_attachments_exists,
      to_regclass('public.mail_r2_uploads') IS NOT NULL AS mail_r2_uploads_exists,
      to_regclass('public.mail_r2_audits') IS NOT NULL AS mail_r2_audits_exists,
      to_regclass('public.mail_r2_charges') IS NOT NULL AS mail_r2_charges_exists,
      (SELECT count(*) = 4 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name IN ('mail_attachments','mail_cleanup')
          AND column_name IN ('storage_method','storage_protocol') AND is_nullable = 'NO') AS attachment_protocol_columns_exists`;
    const tables = tableRows[0] as Record<string, boolean> | undefined;
    const tableChecks: Record<string, EnvCheck> = Object.fromEntries(
      tableNames.map((name) => {
        const key = `${name.slice('public.'.length)}_exists`;
        return [name, tables?.[key]
          ? { status: 'valid' }
          : { status: 'missing', message: `Required application table ${name} is missing` }];
      }),
    );
    if (tableNames.some((name) => tableChecks[name].status === 'missing')) {
      return {
        NEON_DATABASE_URL: { status: 'invalid', message: 'Required application tables are missing' },
        ...tableChecks,
        ...dmarcReportsUserNotApplicable,
      };
    }

    const providerColumns = await sql`SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN ('mail_attachments','mail_cleanup')
      AND column_name = 'storage_method' AND is_nullable = 'NO'`;
    const providerSchema: EnvCheck = providerColumns.length === 2
      ? { status: 'valid' }
      : { status: 'missing', message: 'Apply database-setup.sql for attachment provider columns' };
    const mailboxRows = await sql`SELECT EXISTS (
      SELECT 1 FROM public.profiles WHERE lower(alias) = 'dmarc-reports'
    ) AS mailbox_exists`;
    const dmarcReportsUser = mailboxRows[0]?.mailbox_exists
      ? { status: 'valid' as const }
      : { status: 'missing' as const, message: 'No profile with the dmarc-reports alias exists' };
    return {
      NEON_DATABASE_URL: { status: 'valid', message: 'Database connection and required tables verified' },
      ...tableChecks,
      'dmarc-reports user': dmarcReportsUser,
      attachmentProviderSchema: providerSchema,
      attachmentProtocolSchema: tables?.attachment_protocol_columns_exists
        ? { status: 'valid' }
        : { status: 'missing', message: 'Apply database-setup.sql for versioned attachment cleanup' },
    };
  } catch {
    const unavailable = { status: 'unverified' as const, message: 'Neon database verification request failed' };
    return {
      NEON_DATABASE_URL: unavailable,
      ...Object.fromEntries(tableNames.map((name) => [name, unavailable])),
      'dmarc-reports user': unavailable,
    };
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

  const [cloudflare, smtp2go, resendApiKey, neonAuth, neonDataApi, neonDatabaseChecks, siteUrl] = await Promise.all([
    verifyCloudflare(),
    verifySmtp2goApiKey(),
    verifyResendApiKey(),
    verifyNeonAuth(),
    verifyNeonDataApi(),
    verifyNeonDatabase(),
    verifySiteUrl(),
  ]);
  const storage = storageConfiguration();
  const checks: Record<string, EnvCheck> = {
    STORAGE_METHOD: storage.error
      ? { status: 'invalid', message: storage.error }
      : { status: 'valid', message: 'Attachment storage method is active',
        messageParams: { method: storage.storageMethod ?? 'unknown' } },
    NEXT_PUBLIC_APEX_DOMAIN: configuredEnv('NEXT_PUBLIC_APEX_DOMAIN', () => isValidDomain('NEXT_PUBLIC_APEX_DOMAIN')),
    NEXT_PUBLIC_SITE_URL: siteUrl,
    CRON_SECRET: configuredEnv('CRON_SECRET', undefined, process.env.CRON_SECRET?.trim().length === 64),
    BLOB_READ_WRITE_TOKEN: configuredEnv('BLOB_READ_WRITE_TOKEN', undefined, true),
    BLOB_WEBHOOK_PUBLIC_KEY: configuredEnv('BLOB_WEBHOOK_PUBLIC_KEY', undefined, true),
    BLOB_STORE_ID: configuredEnv('BLOB_STORE_ID', undefined, true),
    ...verifyR2Configuration(),
    R2_UPLOAD_CONFORMANCE_ENABLED: process.env.R2_UPLOAD_CONFORMANCE_ENABLED === undefined
      ? { status: 'not_applicable' }
      : { status: process.env.VERCEL === '1' && process.env.VERCEL_ENV === 'preview' &&
          process.env.R2_UPLOAD_CONFORMANCE_ENABLED === 'true' ? 'unverified' : 'invalid',
        message: 'Isolated Preview conformance only; not production R2 readiness' },
    SMTP2GO_API_KEY: smtp2go,
    RESEND_API_KEY: resendApiKey,
    CLOUDFLARE_API_KEY: cloudflare.token,
    CLOUDFLARE_ZONE_ID: cloudflare.zone,
    NEON_AUTH_BASE_URL: neonAuth.baseUrl,
    NEON_JWKS_URL: neonAuth.jwksUrl,
    NEON_DATA_API_URL: neonDataApi,
    NEON_DATABASE_URL: neonDatabaseChecks.NEON_DATABASE_URL,
    NEON_AUTH_COOKIE_SECRET: configuredEnv('NEON_AUTH_COOKIE_SECRET', isValidCookieSecret),
    ...verifyVapidConfiguration(),
    SUPPORT_EMAIL: configuredEnv('SUPPORT_EMAIL', () => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(process.env.SUPPORT_EMAIL!.trim())),
    APP_LOCALE: configuredEnv('APP_LOCALE', () => ['en', 'es', 'ca'].includes(process.env.APP_LOCALE!.trim().toLowerCase())),
    ALLOW_AUTO_REGISTER: configuredEnv('ALLOW_AUTO_REGISTER', () => ['TRUE', 'FALSE'].includes(process.env.ALLOW_AUTO_REGISTER!.trim().toUpperCase())),
    ASK_PASSPHRASE: configuredEnv('ASK_PASSPHRASE', () => ['TRUE', 'FALSE'].includes(process.env.ASK_PASSPHRASE!.trim().toUpperCase())),
    PASSPHRASE: process.env.ASK_PASSPHRASE?.trim().toUpperCase() === 'TRUE'
      ? configuredEnv('PASSPHRASE', undefined, true)
      : { status: 'not_applicable' },
    HEALTH_ADMIN_PASSWORD: { status: 'valid' },
  };
  const otherChecks: Record<string, EnvCheck> = {
    adminForwardingDns: cloudflare.adminDns,
    spfRecord: cloudflare.spf,
    dkimRecord: cloudflare.dkim,
    dmarcRecord: cloudflare.dmarc,
    dmarcReportsDns: cloudflare.dmarcReports,
    dmarcReportsUser: neonDatabaseChecks['dmarc-reports user'],
    resendDkimRecord: cloudflare.resendDkim,
    resendSendRecord: cloudflare.resendSend,
    resendReturnPathRecord: cloudflare.resendReturnPath,
    emailsTable: neonDatabaseChecks['public.emails'],
    profilesTable: neonDatabaseChecks['public.profiles'],
    pushSubscriptionsTable: neonDatabaseChecks['public.push_subscriptions'],
    mailWebhookEndpointsTable: neonDatabaseChecks['public.mail_webhook_endpoints'],
    conversationsTable: neonDatabaseChecks['public.conversations'],
    conversationRedirectsTable: neonDatabaseChecks['public.conversation_redirects'],
    emailReferencesTable: neonDatabaseChecks['public.email_references'],
    mailDeliveryKeysTable: neonDatabaseChecks['public.mail_delivery_keys'],
    mailAttachmentsTable: neonDatabaseChecks['public.mail_attachments'],
    emailAttachmentsTable: neonDatabaseChecks['public.email_attachments'],
    mailCleanupTable: neonDatabaseChecks['public.mail_cleanup'],
    attachmentProviderSchema: neonDatabaseChecks.attachmentProviderSchema ?? { status: 'not_applicable' },
    attachmentProtocolSchema: neonDatabaseChecks.attachmentProtocolSchema ?? { status: 'not_applicable' },
    mailR2UploadsTable: neonDatabaseChecks['public.mail_r2_uploads'],
    mailR2AuditsTable: neonDatabaseChecks['public.mail_r2_audits'],
    mailR2ChargesView: neonDatabaseChecks['public.mail_r2_charges'],
    mailSendAttemptsTable: neonDatabaseChecks['public.mail_send_attempts'],
    mailSendAttachmentsTable: neonDatabaseChecks['public.mail_send_attachments'],
  };

  const statuses = [...Object.values(checks), ...Object.values(otherChecks)].map(({ status }) => status);
  const overall = statuses.includes('missing') || statuses.includes('invalid')
    ? 'degraded'
    : statuses.includes('unverified') || statuses.includes('warning')
      ? 'partial'
      : 'ok';

  return NextResponse.json(
    { status: overall, checks, otherChecks },
    { headers: noStore },
  );
}
