import { auth } from '@/lib/auth/server';
import { sql } from '@/lib/neon/server';
import { ensureForwardEmailAlias, listForwardEmailDNS } from '@/lib/cloudflare';
import { parseForwardEmailRecords } from '@/lib/forward-email-rules';
import { findAliasWebhookUrl, isAppWebhookUrl } from '@/lib/mail/webhook-endpoints';

export const runtime = 'nodejs';
export const maxDuration = 120;

export async function POST(request: Request) {
  try {
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(request.url).origin) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }
    const { data: session } = await auth.getSession();
    if (!session?.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const admins = await sql`SELECT role FROM public.profiles WHERE id = ${session.user.id}::uuid`;
    if (admins[0]?.role !== 'admin') return Response.json({ error: 'Forbidden' }, { status: 403 });

    const dns = await listForwardEmailDNS();
    if (!dns.success || !dns.records) return Response.json({ error: 'Unable to list DNS rules' }, { status: 502 });
    const entries = parseForwardEmailRecords(dns.records);
    const aliases = new Set(entries.map(entry => entry.alias));
    const profiles = await sql`SELECT alias FROM public.profiles ORDER BY alias`;
    const results: { alias: string; status: string }[] = [];
    // Bound work to leave time to return results on large domains. Re-running is safe.
    const deadline = Date.now() + 90_000;
    for (const profile of profiles) {
      const alias = String(profile.alias);
      if (Date.now() >= deadline) {
        results.push({ alias, status: 'deferred' });
        continue;
      }
      if (!aliases.has(alias.toLowerCase())) {
        results.push({ alias, status: 'skipped_no_dns_rule' });
        continue;
      }
      try {
        const expected = await findAliasWebhookUrl(alias);
        const appTargets = entries.filter(entry => entry.alias === alias.toLowerCase() && isAppWebhookUrl(entry.recipient));
        if (expected && appTargets.length === 1 && appTargets[0].recipient === expected) {
          results.push({ alias, status: 'already_reconciled' });
          continue;
        }
        const result = await ensureForwardEmailAlias(alias);
        results.push({ alias, status: result.success ? 'reconciled' : 'failed' });
      } catch {
        results.push({ alias, status: 'failed' });
      }
    }
    const success = results.every(result => result.status !== 'failed' && result.status !== 'deferred');
    return Response.json({ success, results }, {
      status: success ? 200 : 207,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch {
    return Response.json({ error: 'Webhook reconciliation unavailable' }, { status: 503 });
  }
}
