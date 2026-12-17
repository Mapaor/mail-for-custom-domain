import { NextRequest, NextResponse } from 'next/server';
import { auth, getAuthToken } from '@/lib/auth/server';
import { createAuthedClient } from '@/lib/neon/client';
import { sql } from '@/lib/neon/server';
import { listForwardEmailDNS } from '@/lib/cloudflare';
import { isSimpleForwardingAlias, parseForwardEmailRecords } from '@/lib/forward-email-rules';
import {
  ALIAS_INVITATION_TTL_DAYS,
  createAliasInvitationToken,
  getAliasInvitationUrl,
  hashAliasInvitationToken,
} from '@/lib/alias-invitations';

async function requireAdmin(): Promise<{ ok: true; userId: string } | { ok: false; response: NextResponse }> {
  const { data: session } = await auth.getSession();
  if (!session?.user) {
    return { ok: false, response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }

  const { data: tokenData, error: tokenError } = await getAuthToken();
  if (typeof tokenData?.token !== 'string' || tokenError) {
    return { ok: false, response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }

  const { data: profile, error } = await createAuthedClient(tokenData.token)
    .from('profiles')
    .select('role')
    .eq('id', session.user.id)
    .single();
  if (error || profile?.role !== 'admin') {
    return { ok: false, response: NextResponse.json({ error: 'Forbidden: Admin access required' }, { status: 403 }) };
  }

  return { ok: true, userId: session.user.id };
}

export async function POST(request: NextRequest) {
  const admin = await requireAdmin();
  if (!admin.ok) return admin.response;

  try {
    const body = await request.json();
    const alias = typeof body?.alias === 'string' ? body.alias.trim().toLowerCase() : '';
    if (!isSimpleForwardingAlias(alias) || alias.length < 2) {
      return NextResponse.json({ error: 'Invalid alias' }, { status: 400 });
    }

    const [profiles, dnsResult] = await Promise.all([
      sql`SELECT 1 FROM public.profiles WHERE lower(alias) = ${alias} LIMIT 1`,
      listForwardEmailDNS(),
    ]);
    if (profiles.length > 0) {
      return NextResponse.json({ error: 'Alias already has an app user' }, { status: 409 });
    }
    if (!dnsResult.success || !dnsResult.records) {
      return NextResponse.json({ error: dnsResult.error || 'Unable to check DNS rule' }, { status: 502 });
    }
    if (!parseForwardEmailRecords(dnsResult.records).some((entry) => entry.alias === alias)) {
      return NextResponse.json({ error: 'Alias has no existing DNS forwarding rule' }, { status: 409 });
    }

    const token = createAliasInvitationToken();
    const tokenHash = hashAliasInvitationToken(token);
    const expiresAt = new Date(Date.now() + ALIAS_INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);
    await sql`
      INSERT INTO public.alias_invitations (
        alias, token_hash, created_by, created_at, expires_at, revoked_at, used_at, accepted_user_id
      ) VALUES (
        ${alias}, ${tokenHash}, ${admin.userId}, NOW(), ${expiresAt.toISOString()}, NULL, NULL, NULL
      )
      ON CONFLICT (alias) DO UPDATE SET
        token_hash = EXCLUDED.token_hash,
        created_by = EXCLUDED.created_by,
        created_at = NOW(),
        expires_at = EXCLUDED.expires_at,
        revoked_at = NULL,
        used_at = NULL,
        accepted_user_id = NULL
    `;

    return NextResponse.json({
      success: true,
      alias,
      url: getAliasInvitationUrl(token, request.nextUrl.origin),
      expiresAt: expiresAt.toISOString(),
    });
  } catch (error) {
    console.error('Failed to create alias promotion invitation:', error);
    return NextResponse.json({ error: 'Failed to create invitation link' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const admin = await requireAdmin();
  if (!admin.ok) return admin.response;

  try {
    const alias = request.nextUrl.searchParams.get('alias')?.trim().toLowerCase() || '';
    if (!isSimpleForwardingAlias(alias)) {
      return NextResponse.json({ error: 'Invalid alias' }, { status: 400 });
    }

    await sql`
      UPDATE public.alias_invitations
      SET revoked_at = NOW()
      WHERE lower(alias) = ${alias} AND used_at IS NULL AND revoked_at IS NULL
    `;
    return NextResponse.json({ success: true, alias });
  } catch (error) {
    console.error('Failed to revoke alias promotion invitation:', error);
    return NextResponse.json({ error: 'Failed to revoke invitation link' }, { status: 500 });
  }
}
