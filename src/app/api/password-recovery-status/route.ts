import { NextRequest, NextResponse } from 'next/server';
import { listForwardEmailDNS } from '@/lib/cloudflare';
import { isEmailForwardingTarget, isSimpleForwardingAlias, parseForwardEmailRecords } from '@/lib/forward-email-rules';
import { sql } from '@/lib/neon/server';

export const dynamic = 'force-dynamic';

const APEX_DOMAIN = (process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com').replace(/\.$/, '').toLowerCase();
const noStore = { 'Cache-Control': 'no-store' };

export async function GET(request: NextRequest) {
  const email = request.nextUrl.searchParams.get('email')?.trim().toLowerCase() || '';
  const atIndex = email.lastIndexOf('@');
  const alias = atIndex > 0 ? email.slice(0, atIndex) : '';
  const domain = atIndex > 0 ? email.slice(atIndex + 1) : '';

  if (!alias || domain !== APEX_DOMAIN || !isSimpleForwardingAlias(alias)) {
    return NextResponse.json({ error: 'Invalid domain email address' }, { status: 400, headers: noStore });
  }

  try {
    const profiles = await sql`
      SELECT 1
      FROM public.profiles
      WHERE lower(alias) = ${alias}
        AND lower(email) = ${email}
      LIMIT 1
    `;
    if (profiles.length === 0) {
      return NextResponse.json({ accountExists: false, forwardingConfigured: false }, { headers: noStore });
    }

    const dnsResult = await listForwardEmailDNS();
    if (!dnsResult.success || !dnsResult.records) {
      console.error('Password recovery status DNS lookup failed:', dnsResult.error);
      return NextResponse.json({ error: 'Unable to check forwarding status' }, { status: 503, headers: noStore });
    }

    const forwardingConfigured = parseForwardEmailRecords(dnsResult.records).some(
      (entry) => entry.alias === alias && isEmailForwardingTarget(entry.recipient),
    );

    return NextResponse.json({ accountExists: true, forwardingConfigured }, { headers: noStore });
  } catch (error) {
    console.error('Password recovery status lookup failed:', error);
    return NextResponse.json({ error: 'Unable to check account status' }, { status: 500, headers: noStore });
  }
}
