import { NextRequest, NextResponse } from 'next/server';
import { auth, getAuthToken } from '@/lib/auth/server';
import { createAuthedClient } from '@/lib/neon/client';
import { sql } from '@/lib/neon/server';
import { retryTransaction, uuid } from '@/lib/mail/service';
import { removeForwardEmailAppWebhook } from '@/lib/cloudflare';

async function requireAdmin(): Promise<{ ok: true } | { ok: false; response: NextResponse }> {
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
    return {
      ok: false,
      response: NextResponse.json({ error: 'Forbidden: Admin access required' }, { status: 403 }),
    };
  }

  return { ok: true };
}

export async function POST(request: NextRequest) {
  const admin = await requireAdmin();
  if (!admin.ok) return admin.response;

  try {
    const body = await request.json();
    const userId = body?.userId;
    if (!uuid(userId)) {
      return NextResponse.json({ error: 'User ID is required' }, { status: 400 });
    }

    const targetProfiles = await sql`
      SELECT alias, role
      FROM public.profiles
      WHERE id = ${userId}::uuid
      LIMIT 1
    `;
    const targetProfile = targetProfiles[0] as { alias: string; role: string } | undefined;
    if (!targetProfile) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }
    if (targetProfile.role === 'admin') {
      return NextResponse.json({ error: 'Cannot convert an admin account to a DNS-only alias' }, { status: 400 });
    }

    try {
      await retryTransaction(() => sql.transaction([
        sql`SELECT public.mail_lock(${userId}::uuid)`,
        sql`UPDATE public.alias_invitations
            SET revoked_at = NOW()
            WHERE lower(alias) = ${targetProfile.alias.toLowerCase()}
              AND used_at IS NULL AND revoked_at IS NULL`,
        sql`DELETE FROM public.profiles WHERE id = ${userId}::uuid`,
        sql`DELETE FROM neon_auth."user" WHERE id = ${userId}::uuid`,
      ]));
    } catch (deleteError) {
      const code = (deleteError as { code?: string }).code;
      if (code === '55006') {
        return NextResponse.json({ error: 'Mail submission in progress; retry account conversion later' }, { status: 409 });
      }
      console.error('Failed to convert user to DNS-only alias:', code ?? 'unknown');
      return NextResponse.json(
        { error: 'Failed to convert user to DNS-only alias' },
        { status: 500 },
      );
    }

    let webhookRemoved = false;
    let dnsError: string | undefined;
    try {
      const cleanupResult = await removeForwardEmailAppWebhook(targetProfile.alias);
      webhookRemoved = cleanupResult.success;
      dnsError = cleanupResult.error;
    } catch {
      dnsError = 'DNS cleanup failed; remove the obsolete app webhook manually';
      console.error('Error removing converted account webhook from DNS');
    }

    return NextResponse.json({
      success: true,
      alias: targetProfile.alias,
      webhookRemoved,
      dnsError: dnsError || undefined,
    });
  } catch (error) {
    console.error('Convert user to DNS-only alias error:', error);
    return NextResponse.json({ error: 'Failed to convert user to DNS-only alias' }, { status: 500 });
  }
}
