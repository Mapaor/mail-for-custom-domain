import { NextRequest, NextResponse } from 'next/server';
import { auth, getAuthToken } from '@/lib/auth/server';
import { createAuthedClient } from '@/lib/neon/client';
import { ensureProfileForAuthUser } from '@/lib/neon/profiles';
import { ensureForwardEmailAlias, ensureForwardEmailMXRecords, listForwardEmailDNS, setUserForwardTo } from '@/lib/cloudflare';
import { parseForwardEmailRecords } from '@/lib/forward-email-rules';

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
    const dnsResult = await listForwardEmailDNS();
    if (!dnsResult.success || !dnsResult.records) {
      return NextResponse.json(
        { error: dnsResult.error || 'Unable to check existing DNS forwarding rules', profileCreated: false },
        { status: 502 }
      );
    }

    const claimsExistingRule = parseForwardEmailRecords(dnsResult.records)
      .some((entry) => entry.alias === alias);
    if (claimsExistingRule && session.user.emailVerified !== true) {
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
      return NextResponse.json(
        {
          error: code === '23505' ? 'This alias is already in use' : 'Failed to create profile',
          profileCreated: false,
        },
        { status: code === '23505' ? 409 : 500 },
      );
    }

    // Keep the profile email in sync with the auth identity before provisioning DNS.
    const { error: profileUpdateError } = await dbClient
      .from('profiles')
      .update({
        email: session.user.email,
        forward_to: forwardTo,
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
    const result = await ensureForwardEmailAlias(alias, forwardTo);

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
          forward_to: forwardTo,
          email: session.user.email,
        })
        .eq('id', session.user.id);

      if (updateError) {
        console.error('Failed to store dns_record_id:', updateError);
        // Don't fail the request, DNS was created successfully
      }
    }

    return NextResponse.json({
      success: true,
      record: result.record,
      message: 'DNS record created successfully',
      profileCreated,
    });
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
      .select('alias, forward_to')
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
    const { forwardTo: requestedForwardTo } = body;
    const forwardTo = typeof requestedForwardTo === 'string'
      ? requestedForwardTo.trim() || null
      : requestedForwardTo == null
        ? null
        : undefined;

    if (forwardTo === undefined) {
      return NextResponse.json(
        { error: 'Forward to email must be a string when provided' },
        { status: 400 }
      );
    }

    if (forwardTo && !isValidEmail(forwardTo)) {
      return NextResponse.json(
        { error: 'Invalid forward to email address' },
        { status: 400 }
      );
    }

    // Ensure the app inbox remains connected, then replace only the user's destination.
    const aliasResult = await ensureForwardEmailAlias(profile.alias);
    if (!aliasResult.success) {
      return NextResponse.json(
        { error: aliasResult.error || 'Failed to ensure DNS forwarding rule' },
        { status: 500 }
      );
    }
    const result = await setUserForwardTo(profile.alias, profile.forward_to, forwardTo);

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

    await dbClient
      .from('profiles')
      .update({ forward_to: forwardTo || null })
      .eq('id', session.user.id);

    return NextResponse.json({
      success: true,
      message: forwardTo 
        ? 'DNS record updated with forwarding address' 
        : 'DNS record updated (forwarding removed)',
    });
  } catch (error) {
    console.error('Error in DNS PATCH:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
