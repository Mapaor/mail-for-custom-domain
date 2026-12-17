import { NextRequest, NextResponse } from 'next/server';
import { auth, getAuthToken } from '@/lib/auth/server';
import { createAuthedClient } from '@/lib/neon/client';
import { ensureProfileForAuthUser } from '@/lib/neon/profiles';
import { ensureForwardEmailAlias, ensureForwardEmailMXRecords, listForwardEmailDNS, setForwardEmailAliasRecipients } from '@/lib/cloudflare';
import { isEmailForwardingTarget, MAX_FORWARD_EMAIL_RECIPIENTS, parseForwardEmailRecords } from '@/lib/forward-email-rules';
import { ALIAS_INVITATION_COOKIE, consumeAliasInvitation, hashAliasInvitationToken } from '@/lib/alias-invitations';
import { sql } from '@/lib/neon/server';

const APEX_DOMAIN = (process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com').replace(/\.$/, '').toLowerCase();

export async function POST(request: NextRequest) {
  let profileCreated = false;
  try {
    // Verify user is authenticated
    const { data: session, error: authError } = await auth.getSession();

    if (authError || !session?.user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    if (!session.user.email) {
      return NextResponse.json(
        { error: 'Authenticated user email is missing', profileCreated: false },
        { status: 500 }
      );
    }

    const { data: tokenData, error: tokenError } = await getAuthToken();
    if (typeof tokenData?.token !== 'string' || tokenError) {
      return NextResponse.json(
        { error: 'Unauthorized', profileCreated: false },
        { status: 401 }
      );
    }

    const dbClient = createAuthedClient(tokenData.token);
    const body = await request.json();
    const requestedAlias = typeof body?.alias === 'string' ? body.alias.trim().toLowerCase() : '';
    const emailSeparator = session.user.email.lastIndexOf('@');
    const profileAlias = emailSeparator > 0
      ? session.user.email.slice(0, emailSeparator).toLowerCase()
      : '';
    const invitationSignup = body?.invitation === true;
    const inviteToken = request.cookies.get(ALIAS_INVITATION_COOKIE)?.value || '';
    const { forwardTo: requestedForwardTo } = body ?? {};
    const forwardTo = typeof requestedForwardTo === 'string'
      ? requestedForwardTo.trim() || null
      : requestedForwardTo == null
        ? null
        : undefined;

    if (forwardTo === undefined) {
      return NextResponse.json(
        { error: 'Forward to email must be a string when provided', profileCreated: false },
        { status: 400 }
      );
    }
    if (forwardTo && !isValidEmail(forwardTo)) {
      return NextResponse.json(
        { error: 'Invalid forward to email address', profileCreated: false },
        { status: 400 }
      );
    }
    if (!profileAlias || !requestedAlias || requestedAlias !== profileAlias) {
      return NextResponse.json(
        { error: 'Alias must match the authenticated email address', profileCreated: false },
        { status: 400 }
      );
    }

    const alias = profileAlias;
    if (invitationSignup && session.user.email.trim().toLowerCase() !== `${alias}@${APEX_DOMAIN}`) {
      return NextResponse.json({ error: 'Invitation must be accepted with the alias email address', profileCreated: false }, { status: 403 });
    }
    const dnsResult = await listForwardEmailDNS();
    if (!dnsResult.success || !dnsResult.records) {
      return NextResponse.json(
        { error: dnsResult.error || 'Unable to check existing DNS forwarding rules', profileCreated: false },
        { status: 502 }
      );
    }

    const aliasEntries = parseForwardEmailRecords(dnsResult.records)
      .filter((entry) => entry.alias === alias);
    const claimsExistingRule = aliasEntries.length > 0;
    const activeInvitations = claimsExistingRule
      ? await sql`
        SELECT 1 FROM public.alias_invitations
        WHERE lower(alias) = ${alias}
          AND expires_at > NOW()
          AND revoked_at IS NULL
          AND used_at IS NULL
        LIMIT 1
      `
      : [];
    if (activeInvitations.length > 0 && !invitationSignup) {
      return NextResponse.json({ error: 'This alias requires its invitation link', profileCreated: false }, { status: 403 });
    }
    if (invitationSignup) {
      if (!inviteToken) {
        return NextResponse.json({ error: 'Invitation is required', profileCreated: false }, { status: 403 });
      }
      const invitations = await sql`
        SELECT alias
        FROM public.alias_invitations
        WHERE token_hash = ${hashAliasInvitationToken(inviteToken)}
          AND lower(alias) = ${alias}
          AND expires_at > NOW()
          AND revoked_at IS NULL
          AND used_at IS NULL
        LIMIT 1
      `;
      if (invitations.length === 0 || !claimsExistingRule) {
        return NextResponse.json({ error: 'Invitation link is invalid or expired', profileCreated: false }, { status: 403 });
      }
    }
    if (claimsExistingRule && session.user.emailVerified !== true && !invitationSignup) {
      return NextResponse.json(
        {
          error: 'Email verification is required to claim an existing alias',
          verificationRequired: true,
          profileCreated: false,
        },
        { status: 403 }
      );
    }

    try {
      await ensureProfileForAuthUser(tokenData.token, session.user.id, session.user.email);
      profileCreated = true;
    } catch (profileInsertError) {
      const code = typeof profileInsertError === 'object' && profileInsertError !== null && 'code' in profileInsertError
        ? (profileInsertError as { code?: unknown }).code
        : undefined;
      console.error('Failed to create signup profile:', profileInsertError);
      const details = typeof profileInsertError === 'object'
        && profileInsertError !== null
        && 'message' in profileInsertError
        && typeof profileInsertError.message === 'string'
        ? profileInsertError.message
        : 'Unknown profile insertion error';
      return NextResponse.json(
        {
          error: code === '23505' ? 'This alias is already in use' : 'Failed to create profile',
          ...(code === '23505' ? {} : { details }),
          profileCreated: false,
        }, 
        { status: code === '23505' ? 409 : 500 },
      );
    }

    const profileForwardToRecipients = invitationSignup
      ? [...new Set(aliasEntries.filter((entry) => isEmailForwardingTarget(entry.recipient)).map((entry) => entry.recipient.toLowerCase()))]
      : forwardTo ? [forwardTo.toLowerCase()] : [];
    const profileForwardTo = profileForwardToRecipients[0] ?? null;

    // Keep the profile email in sync without replacing the invited alias's existing DNS destinations.
    const { error: profileUpdateError } = await dbClient
      .from('profiles')
      .update({
        email: session.user.email,
        forward_to: profileForwardTo,
        forward_to_recipients: profileForwardToRecipients,
        forwarding_reconciled_at: new Date().toISOString(),
      })
      .eq('id', session.user.id);

    if (profileUpdateError) {
      console.error('Failed to sync profile before DNS creation:', profileUpdateError);
      return NextResponse.json(
        { error: 'Failed to update profile', details: profileUpdateError.message, profileCreated },
        { status: 500 }
      );
    }

    // Reuse a DNS-only alias when a verified user claims it; otherwise provision a new rule.
    const result = await ensureForwardEmailAlias(alias, invitationSignup ? null : forwardTo);

    if (!result.success) {
      return NextResponse.json(
        { error: result.error || 'Failed to create DNS record', profileCreated },
        { status: 500 }
      );
    }

    const mxResult = await ensureForwardEmailMXRecords();

    if (!mxResult.success) {
      console.warn('ForwardEmail MX provisioning skipped or failed:', mxResult.error);
    }

    // Store DNS record ID in profiles table for future updates
    if (result.record?.id) {
      const { error: updateError } = await dbClient
        .from('profiles')
        .update({
          dns_record_id: result.record.id,
          forward_to: profileForwardTo,
          forward_to_recipients: profileForwardToRecipients,
          forwarding_reconciled_at: new Date().toISOString(),
          email: session.user.email,
        })
        .eq('id', session.user.id);

      if (updateError) {
        console.error('Failed to store dns_record_id:', updateError);
        // Don't fail the request, DNS was created successfully
      }
    }

    if (invitationSignup) {
      const consumed = await consumeAliasInvitation(inviteToken, alias, session.user.id);
      if (!consumed) {
        return NextResponse.json(
          { error: 'Invitation link is no longer valid', profileCreated },
          { status: 409 },
        );
      }
    }

    const response = NextResponse.json({
      success: true,
      record: result.record,
      message: 'DNS record created successfully',
      profileCreated,
    });
    if (invitationSignup) {
      response.cookies.set(ALIAS_INVITATION_COOKIE, '', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/api',
        maxAge: 0,
      });
    }
    return response;
  } catch (error) {
    console.error('Error in DNS API:', error);
    return NextResponse.json(
      { error: 'Internal server error', profileCreated },
      { status: 500 }
    );
  }
}

function isValidEmail(email: string): boolean {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email);
}

// PATCH - Update existing DNS record
export async function PATCH(request: NextRequest) {
  try {
    // Verify user is authenticated
    const { data: session, error: authError } = await auth.getSession();

    if (authError || !session?.user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    const { data: tokenData, error: tokenError } = await getAuthToken();

    if (typeof tokenData?.token !== 'string' || tokenError) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    const dbClient = createAuthedClient(tokenData.token);

    // Get the current user forwarding destination so only that destination is replaced.
    const { data: profile, error: profileError } = await dbClient
      .from('profiles')
      .select('alias, forward_to, forward_to_recipients')
      .eq('id', session.user.id)
      .single();

    if (profileError || !profile) {
      return NextResponse.json(
        { error: 'Profile not found' },
        { status: 404 }
      );
    }

    // Parse request body
    const body = await request.json();
    let requestedRecipients: string[];
    if (Array.isArray(body.recipients) && body.recipients.every((value: unknown) => typeof value === 'string')) {
      requestedRecipients = body.recipients.map((value: string) => value.trim()).filter(Boolean);
    } else if (typeof body.forwardTo === 'string') {
      requestedRecipients = body.forwardTo.trim() ? [body.forwardTo.trim()] : [];
    } else if (body.recipients == null && body.forwardTo == null) {
      requestedRecipients = [];
    } else {
      return NextResponse.json({ error: 'Recipients must be email addresses' }, { status: 400 });
    }
    const recipients = [...new Set(requestedRecipients.map((recipient) => recipient.toLowerCase()))];

    if (recipients.some((recipient) => !isValidEmail(recipient))) {
      return NextResponse.json({ error: 'Invalid forwarding email address' }, { status: 400 });
    }
    if (recipients.length > MAX_FORWARD_EMAIL_RECIPIENTS) {
      return NextResponse.json({ error: `An alias can forward to at most ${MAX_FORWARD_EMAIL_RECIPIENTS} email addresses` }, { status: 400 });
    }
    const forwardTo = recipients[0] ?? null;

    // Ensure the app inbox remains connected, then replace only the user's destination.
    const aliasResult = await ensureForwardEmailAlias(profile.alias);
    if (!aliasResult.success) {
      return NextResponse.json(
        { error: aliasResult.error || 'Failed to ensure DNS forwarding rule' },
        { status: 500 }
      );
    }
    const result = await setForwardEmailAliasRecipients(profile.alias, recipients);

    if (!result.success) {
      return NextResponse.json(
        { error: result.error || 'Failed to update DNS record' },
        { status: 500 }
      );
    }

    const mxResult = await ensureForwardEmailMXRecords();

    if (!mxResult.success) {
      console.warn('ForwardEmail MX provisioning skipped or failed:', mxResult.error);
    }

    const { error: updateError } = await dbClient
      .from('profiles')
      .update({ forward_to: forwardTo, forward_to_recipients: recipients, forwarding_reconciled_at: new Date().toISOString() })
      .eq('id', session.user.id);
    if (updateError) {
      console.error('Forwarding DNS updated but profile sync failed:', updateError);
      return NextResponse.json({ error: 'Forwarding was updated, but the profile could not be synced' }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: recipients.length
        ? `DNS record updated with ${recipients.length} forwarding address${recipients.length === 1 ? '' : 'es'}`
        : 'DNS record updated (forwarding removed)',
      recipients,
    });
  } catch (error) {
    console.error('Error in DNS PATCH:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
