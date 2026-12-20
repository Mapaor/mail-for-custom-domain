import 'server-only';
import { randomBytes } from 'node:crypto';
import { sql } from '@/lib/neon/server';

const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || 'https://mail.example.com').replace(/\/$/, '');

export function webhookUrl(token: string): string {
  return `${siteUrl}/api/webhooks/incomingMail/${token}`;
}

export function isAppWebhookUrl(recipient: string): boolean {
  try {
    const candidate = new URL(recipient);
    const base = new URL(siteUrl);
    return candidate.origin === base.origin
      && !candidate.search && !candidate.hash
      && /^\/api\/webhooks\/incomingMail(?:\/[A-Za-z0-9_-]{16})?\/?$/i.test(candidate.pathname);
  } catch {
    return false;
  }
}

export async function findAliasWebhookUrl(alias: string): Promise<string | null> {
  const rows = await sql`SELECT w.token FROM public.mail_webhook_endpoints w
    JOIN public.profiles p ON p.id = w.user_id WHERE lower(p.alias) = ${alias.toLowerCase()}`;
  return rows[0] ? webhookUrl(String(rows[0].token)) : null;
}

export async function getAliasWebhookUrl(alias: string): Promise<string> {
  // A dedicated server-only table keeps routing tokens out of profile/Data API reads.
  // The conflict update returns the winner's stable token under concurrent provisioning.
  const rows = await sql`INSERT INTO public.mail_webhook_endpoints(user_id, token)
    SELECT id, ${randomBytes(12).toString('base64url')} FROM public.profiles WHERE lower(alias) = ${alias.toLowerCase()}
    ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
    RETURNING token`;
  if (!rows[0]) throw new Error('A managed profile is required to provision a webhook');
  return webhookUrl(String(rows[0].token));
}
