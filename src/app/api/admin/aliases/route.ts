import { NextRequest, NextResponse } from 'next/server';
import { auth, getAuthToken } from '@/lib/auth/server';
import { createAuthedClient } from '@/lib/neon/client';
import { sql } from '@/lib/neon/server';
import {
  ensureForwardEmailAlias,
  listForwardEmailDNS,
  setForwardEmailAliasRecipients,
} from '@/lib/cloudflare';
import {
  isEmailForwardingTarget,
  isSimpleForwardingAlias,
  MAX_FORWARD_EMAIL_RECIPIENTS,
  parseForwardEmailRecords,
} from '@/lib/forward-email-rules';

const APEX_DOMAIN = process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com';

type AdminContext =
  | { ok: true }
  | { ok: false; response: NextResponse };

async function getAdminContext(): Promise<AdminContext> {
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

  if (error || !profile || profile.role !== 'admin') {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Forbidden: Admin access required' }, { status: 403 }),
    };
  }

  return { ok: true };
}

export async function GET() {
  const admin = await getAdminContext();
  if (!admin.ok) return admin.response;

  try {
    const [dnsResult, profiles, invitations] = await Promise.all([
      listForwardEmailDNS(),
      sql`SELECT id, alias, email, forward_to, forward_to_recipients, forwarding_reconciled_at, role FROM public.profiles ORDER BY alias ASC`,
      sql`SELECT alias, expires_at FROM public.alias_invitations WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > NOW()`,
    ]);

    if (!dnsResult.success || !dnsResult.records) {
      return NextResponse.json(
        { error: dnsResult.error || 'Failed to read DNS forwarding rules' },
        { status: 502 },
      );
    }

    const profileByAlias = new Map<string, {
      id: string;
      alias: string;
      email: string;
      forward_to: string | null;
      forward_to_recipients: string[];
      forwarding_reconciled_at: string | null;
      role: string;
    }>();
    for (const profile of profiles as Array<{
      id: string;
      alias: string;
      email: string;
      forward_to: string | null;
      forward_to_recipients: string[];
      forwarding_reconciled_at: string | null;
      role: string;
    }>) {
      profileByAlias.set(profile.alias.toLowerCase(), profile);
    }

    const invitationByAlias = new Map<string, { expiresAt: string }>();
    for (const invitation of invitations as Array<{ alias: string; expires_at: string }>) {
      invitationByAlias.set(invitation.alias.toLowerCase(), { expiresAt: invitation.expires_at });
    }

    const grouped = new Map<string, {
      alias: string | null;
      emailRecipients: Set<string>;
      otherTargets: Set<string>;
      rawTargets: Set<string>;
      recordIds: Set<string>;
    }>();

    for (const entry of parseForwardEmailRecords(dnsResult.records)) {
      const key = entry.alias ?? '*';
      let group = grouped.get(key);
      if (!group) {
        group = {
          alias: entry.alias,
          emailRecipients: new Set(),
          otherTargets: new Set(),
          rawTargets: new Set(),
          recordIds: new Set(),
        };
        grouped.set(key, group);
      }
      group.rawTargets.add(entry.raw);
      if (isEmailForwardingTarget(entry.recipient)) group.emailRecipients.add(entry.recipient);
      else group.otherTargets.add(entry.recipient);
      if (entry.recordId) group.recordIds.add(entry.recordId);
    }

    for (const [key, profile] of profileByAlias) {
      if (!grouped.has(key)) {
        grouped.set(key, {
          alias: profile.alias,
          emailRecipients: new Set(),
          otherTargets: new Set(),
          rawTargets: new Set(),
          recordIds: new Set(),
        });
      }

      const recipients = [...(grouped.get(key)?.emailRecipients ?? [])].map((recipient) => recipient.toLowerCase());
      if (!profile.forwarding_reconciled_at) {
        await sql`
          UPDATE public.profiles
          SET forward_to = ${recipients[0] ?? null},
              forward_to_recipients = ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(recipients)}::jsonb)),
              forwarding_reconciled_at = NOW(),
              updated_at = NOW()
          WHERE id = ${profile.id}
        `;
        profile.forward_to = recipients[0] ?? null;
        profile.forward_to_recipients = recipients;
        profile.forwarding_reconciled_at = new Date().toISOString();
      } else if (JSON.stringify(profile.forward_to_recipients) !== JSON.stringify(recipients)
        || profile.forward_to !== (recipients[0] ?? null)) {
        console.warn('Forwarding DNS differs from the saved profile list:', {
          alias: profile.alias,
          profileRecipientCount: profile.forward_to_recipients.length,
          dnsRecipientCount: recipients.length,
        });
      }
    }

    const rules = [...grouped.values()]
      .map((group) => {
        const profile = group.alias ? profileByAlias.get(group.alias.toLowerCase()) : undefined;
        return {
          alias: group.alias,
          emailRecipients: [...group.emailRecipients],
          otherTargets: [...group.otherTargets],
          rawTargets: [...group.rawTargets],
          recordCount: group.recordIds.size,
          hasDnsRule: group.recordIds.size > 0,
          profile: profile
            ? { id: profile.id, email: profile.email, forwardTo: profile.forward_to, forwardToRecipients: profile.forward_to_recipients, role: profile.role }
            : null,
          invitation: group.alias ? invitationByAlias.get(group.alias.toLowerCase()) ?? null : null,
        };
      })
      .sort((a, b) => (a.alias ?? '*').localeCompare(b.alias ?? '*'));

    return NextResponse.json({ success: true, apexDomain: APEX_DOMAIN, rules });
  } catch (error) {
    console.error('Admin alias listing failed:', error);
    return NextResponse.json(
      { error: 'Failed to load forwarding rules' },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  const admin = await getAdminContext();
  if (!admin.ok) return admin.response;

  try {
    const body = await request.json();
    const alias = typeof body?.alias === 'string' ? body.alias.trim().toLowerCase() : '';
    const rawRecipients: unknown = body?.recipients;
    const recipients: string[] | null = Array.isArray(rawRecipients)
      ? rawRecipients.filter((value: unknown): value is string => typeof value === 'string').map((value) => value.trim()).filter(Boolean)
      : null;

    if (alias.length < 2 || !isSimpleForwardingAlias(alias)) {
      return NextResponse.json({ error: 'Invalid alias' }, { status: 400 });
    }
    if (!recipients || recipients.length === 0 || recipients.some((recipient) => !isEmailForwardingTarget(recipient))) {
      return NextResponse.json({ error: 'Recipients must be valid email addresses' }, { status: 400 });
    }
    const uniqueRecipients = [...new Set(recipients.map((recipient) => recipient.toLowerCase()))];
    if (uniqueRecipients.length > MAX_FORWARD_EMAIL_RECIPIENTS) {
      return NextResponse.json({ error: `An alias can forward to at most ${MAX_FORWARD_EMAIL_RECIPIENTS} unique email addresses` }, { status: 400 });
    }

    const profiles = await sql`SELECT id FROM public.profiles WHERE lower(alias) = ${alias} LIMIT 1`;
    if (profiles.length > 0) {
      const aliasResult = await ensureForwardEmailAlias(alias);
      if (!aliasResult.success) {
        return NextResponse.json({ error: aliasResult.error || 'Failed to ensure app inbox rule' }, { status: 502 });
      }
    }

    const updateResult = await setForwardEmailAliasRecipients(alias, uniqueRecipients);
    if (!updateResult.success) {
      return NextResponse.json({ error: updateResult.error || 'Failed to update forwarding rule' }, { status: 502 });
    }

    if (profiles.length > 0) {
      await sql`
        UPDATE public.profiles
        SET forward_to = ${uniqueRecipients[0] ?? null}, forward_to_recipients = ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(uniqueRecipients)}::jsonb)), forwarding_reconciled_at = NOW(), updated_at = NOW()
        WHERE lower(alias) = ${alias}
      `;
    }

    return NextResponse.json({ success: true, alias, recipients: uniqueRecipients });
  } catch (error) {
    console.error('Admin alias update failed:', error);
    return NextResponse.json({ error: 'Failed to update forwarding rule' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const admin = await getAdminContext();
  if (!admin.ok) return admin.response;

  try {
    const alias = request.nextUrl.searchParams.get('alias')?.trim().toLowerCase() || '';
    if (!isSimpleForwardingAlias(alias)) {
      return NextResponse.json({ error: 'Invalid alias' }, { status: 400 });
    }

    const updateResult = await setForwardEmailAliasRecipients(alias, []);
    if (!updateResult.success) {
      return NextResponse.json({ error: updateResult.error || 'Failed to remove forwarding destinations' }, { status: 502 });
    }

    await sql`
      UPDATE public.profiles
      SET forward_to = NULL, forward_to_recipients = '{}'::TEXT[], forwarding_reconciled_at = NOW(), updated_at = NOW()
      WHERE lower(alias) = ${alias}
    `;

    return NextResponse.json({ success: true, alias });
  } catch (error) {
    console.error('Admin alias removal failed:', error);
    return NextResponse.json({ error: 'Failed to remove forwarding destinations' }, { status: 500 });
  }
}
