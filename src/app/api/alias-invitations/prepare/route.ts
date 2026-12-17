import { NextRequest, NextResponse } from 'next/server';
import { listForwardEmailDNS } from '@/lib/cloudflare';
import { ALIAS_INVITATION_COOKIE, hashAliasInvitationToken } from '@/lib/alias-invitations';
import { isEmailForwardingTarget, isSimpleForwardingAlias, parseForwardEmailRecords } from '@/lib/forward-email-rules';
import { sql } from '@/lib/neon/server';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const token = typeof body?.token === 'string' ? body.token : '';
    if (!/^[A-Za-z0-9_-]{40,50}$/.test(token)) {
      return NextResponse.json({ error: 'Invitation link is invalid or expired' }, { status: 400 });
    }

    const tokenHash = hashAliasInvitationToken(token);
    const invitations = await sql`
      SELECT alias, expires_at
      FROM public.alias_invitations
      WHERE token_hash = ${tokenHash}
        AND expires_at > NOW()
        AND revoked_at IS NULL
        AND used_at IS NULL
      LIMIT 1
    `;
    const invitation = invitations[0] as { alias: string; expires_at: string } | undefined;
    if (!invitation || !isSimpleForwardingAlias(invitation.alias)) {
      return NextResponse.json({ error: 'Invitation link is invalid or expired' }, { status: 400 });
    }

    const [profiles, dnsResult] = await Promise.all([
      sql`SELECT 1 FROM public.profiles WHERE lower(alias) = ${invitation.alias.toLowerCase()} LIMIT 1`,
      listForwardEmailDNS(),
    ]);
    if (profiles.length > 0) {
      return NextResponse.json({ error: 'This alias already has an app inbox' }, { status: 409 });
    }
    if (!dnsResult.success || !dnsResult.records) {
      return NextResponse.json({ error: dnsResult.error || 'Unable to verify the alias forwarding rule' }, { status: 502 });
    }

    const entries = parseForwardEmailRecords(dnsResult.records)
      .filter((entry) => entry.alias === invitation.alias.toLowerCase());
    if (entries.length === 0) {
      return NextResponse.json({ error: 'The alias forwarding rule no longer exists' }, { status: 409 });
    }

    const response = NextResponse.json({
      success: true,
      alias: invitation.alias,
      emailRecipients: [...new Set(entries.map((entry) => entry.recipient).filter(isEmailForwardingTarget))],
      expiresAt: invitation.expires_at,
    });
    const remainingSeconds = Math.max(0, Math.floor((new Date(invitation.expires_at).getTime() - Date.now()) / 1000));
    response.cookies.set(ALIAS_INVITATION_COOKIE, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api',
      maxAge: remainingSeconds,
    });
    return response;
  } catch (error) {
    console.error('Failed to prepare alias invitation:', error);
    return NextResponse.json({ error: 'Unable to prepare this invitation' }, { status: 500 });
  }
}
