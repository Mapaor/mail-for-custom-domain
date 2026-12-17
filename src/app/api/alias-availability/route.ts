import { NextRequest, NextResponse } from 'next/server';
import { listForwardEmailDNS } from '@/lib/cloudflare';
import { isSimpleForwardingAlias, parseForwardEmailRecords } from '@/lib/forward-email-rules';
import { sql } from '@/lib/neon/server';

function sanitizeAlias(value: string) {
  return value.trim().toLowerCase();
}

export async function GET(request: NextRequest) {
  try {
    const alias = sanitizeAlias(request.nextUrl.searchParams.get('alias') || '');

    if (alias.length < 2 || !isSimpleForwardingAlias(alias)) {
      return NextResponse.json(
        { available: false, eligible: false, error: 'Alias must be at least 2 characters and use letters, numbers, dots, or hyphens' },
        { status: 400 }
      );
    }

    const existingProfiles = await sql`
      SELECT 1
      FROM public.profiles
      WHERE lower(alias) = ${alias}
      LIMIT 1
    `;
    const profileExists = existingProfiles.length > 0;
    const activeInvitations = await sql`
      SELECT 1
      FROM public.alias_invitations
      WHERE lower(alias) = ${alias}
        AND expires_at > NOW()
        AND revoked_at IS NULL
        AND used_at IS NULL
      LIMIT 1
    `;
    const hasActiveInvitation = activeInvitations.length > 0;

    const dnsResult = await listForwardEmailDNS();
    if (!dnsResult.success || !dnsResult.records) {
      return NextResponse.json(
        { available: false, eligible: false, error: dnsResult.error || 'Unable to check DNS alias availability' },
        { status: 503 }
      );
    }

    const dnsConfigured = parseForwardEmailRecords(dnsResult.records)
      .some((entry) => entry.alias === alias);
    const eligible = !profileExists;
    const invitationRequired = hasActiveInvitation && dnsConfigured;
    const promotable = eligible && dnsConfigured && !invitationRequired;
    const available = eligible && !dnsConfigured && !invitationRequired;

    return NextResponse.json({
      available,
      eligible,
      configured: dnsConfigured,
      promotable,
      invitationRequired,
      alias,
      message: profileExists
        ? 'Alias is already in use by an account'
        : invitationRequired
          ? 'Alias sign-up requires its invitation link'
          : dnsConfigured
            ? 'Alias already has forwarding rules and can be connected to an app inbox'
            : 'Alias is available',
    });
  } catch (error) {
    console.error('Alias availability check failed:', error);
    return NextResponse.json(
      { available: false, eligible: false, error: 'Unable to check alias availability' },
      { status: 500 }
    );
  }
}
