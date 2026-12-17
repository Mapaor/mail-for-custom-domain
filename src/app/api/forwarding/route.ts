import { NextRequest, NextResponse } from 'next/server';
import { auth, getAuthToken } from '@/lib/auth/server';
import { createAuthedClient } from '@/lib/neon/client';
import { ensureProfileForAuthUser } from '@/lib/neon/profiles';
import { ensureForwardEmailAlias, ensureForwardEmailMXRecords, listForwardEmailDNS, setUserForwardTo } from '@/lib/cloudflare';
import { parseForwardEmailRecords } from '@/lib/forward-email-rules';

// GET - Get current forwarding configuration for authenticated user
export async function GET() {
  try {
    // Get authenticated user
    const { data: session } = await auth.getSession();

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { data: tokenData, error: tokenError } = await getAuthToken();

    if (typeof tokenData?.token !== 'string' || tokenError) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    if (!session.user.email) {
      return NextResponse.json(
        { error: 'Authenticated user email is missing' },
        { status: 500 }
      );
    }

    const dbClient = createAuthedClient(tokenData.token);
    const getProfile = () => dbClient
      .from('profiles')
      .select('alias, email, forward_to, role, dns_record_id')
      .eq('id', session.user.id)
      .single();

    let { data: profile, error: profileError } = await getProfile();
    if (profileError || !profile) {
      const dnsResult = await listForwardEmailDNS();
      const hasExistingRule = dnsResult.success && dnsResult.records
        ? parseForwardEmailRecords(dnsResult.records).some((entry) => entry.alias === session.user.email!.slice(0, session.user.email!.lastIndexOf('@')).toLowerCase())
        : false;
      if (hasExistingRule && session.user.emailVerified !== true) {
        return NextResponse.json(
          { error: 'Email verification is required to claim an existing alias' },
          { status: 403 }
        );
      }

      await ensureProfileForAuthUser(tokenData.token, session.user.id, session.user.email);
      ({ data: profile, error: profileError } = await getProfile());
    }
    if (profileError || !profile) {
      console.error('Profile remains unavailable after ensuring it exists:', profileError);
      return NextResponse.json(
        { error: 'Profile could not be loaded' },
        { status: 500 }
      );
    }

    if (!profile.dns_record_id && session.user.emailVerified === true) {
      const dnsResult = await listForwardEmailDNS();
      const hasExistingRule = dnsResult.success && dnsResult.records
        ? parseForwardEmailRecords(dnsResult.records).some((entry) => entry.alias === profile.alias.toLowerCase())
        : false;
      if (hasExistingRule) {
        const aliasResult = await ensureForwardEmailAlias(profile.alias, profile.forward_to);
        if (aliasResult.success && aliasResult.record?.id) {
          await dbClient
            .from('profiles')
            .update({ dns_record_id: aliasResult.record.id })
            .eq('id', session.user.id);
        } else if (!aliasResult.success) {
          console.error('Could not finish connecting the existing DNS alias to the app inbox:', aliasResult.error);
        }
      }
    }

    if (profile.email !== session.user.email) {
      const { error: syncError } = await dbClient
        .from('profiles')
        .update({ email: session.user.email })
        .eq('id', session.user.id);

      if (syncError) {
        console.error('Failed to sync profile email on read:', syncError);
      }
    }

    return NextResponse.json({
      success: true,
      alias: profile.alias,
      email: session.user.email,
      forward_to: profile.forward_to,
      role: profile.role,
      forwarding_enabled: !!profile.forward_to,
    });
  } catch (error) {
    console.error('Get forwarding error:', error);
    return NextResponse.json(
      { error: 'Internal server error', details: (error as Error).message },
      { status: 500 }
    );
  }
}

// POST - Update forwarding configuration (creates/updates Cloudflare DNS record)
export async function POST(request: NextRequest) {
  try {
    // Get authenticated user
    const { data: session } = await auth.getSession();

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { data: tokenData, error: tokenError } = await getAuthToken();

    if (typeof tokenData?.token !== 'string' || tokenError) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const dbClient = createAuthedClient(tokenData.token);

    const body = await request.json();
    const requestedForwardTo = body.forward_to;
    const forward_to = typeof requestedForwardTo === 'string'
      ? requestedForwardTo.trim() || null
      : requestedForwardTo == null
        ? null
        : undefined;

    if (forward_to === undefined) {
      return NextResponse.json(
        { error: 'Forwarding address must be a string when provided' },
        { status: 400 }
      );
    }

    // Validate forward_to email if provided
    if (forward_to && !isValidEmail(forward_to)) {
      return NextResponse.json(
        { error: 'Invalid email address' },
        { status: 400 }
      );
    }

    // Get user's profile
    const { data: profile, error: profileError } = await dbClient
      .from('profiles')
      .select('alias, email, forward_to')
      .eq('id', session.user.id)
      .single();

    if (profileError || !profile) {
      return NextResponse.json(
        { error: 'Profile not found' },
        { status: 404 }
      );
    }

    if (!session.user.email) {
      return NextResponse.json(
        { error: 'Authenticated user email is missing' },
        { status: 500 }
      );
    }

    // Update profile with new forward_to value
    const { error: updateError } = await dbClient
      .from('profiles')
      .update({
        forward_to: forward_to || null,
        email: session.user.email,
      })
      .eq('id', session.user.id);

    if (updateError) {
      console.error('Failed to update profile:', updateError);
      return NextResponse.json(
        { error: 'Failed to update forwarding', details: updateError.message },
        { status: 500 }
      );
    }

    // If Cloudflare credentials are configured, update DNS
    const cloudflareApiKey = process.env.CLOUDFLARE_API_KEY;
    const cloudflareZoneId = process.env.CLOUDFLARE_ZONE_ID;

    if (cloudflareApiKey && cloudflareZoneId) {
      try {
        const aliasResult = await ensureForwardEmailAlias(profile.alias);
        if (!aliasResult.success) {
          throw new Error(aliasResult.error || 'Failed to ensure alias forwarding rule');
        }

        const dnsResult = await setUserForwardTo(profile.alias, profile.forward_to, forward_to);
        if (!dnsResult.success) {
          throw new Error(dnsResult.error || 'Failed to update alias forwarding destination');
        }

        const mxResult = await ensureForwardEmailMXRecords();

        if (!mxResult.success) {
          console.warn('ForwardEmail MX provisioning skipped or failed:', mxResult.error);
        }
      } catch (cloudflareError) {
        console.error('Cloudflare DNS update failed:', cloudflareError);
        // Don't fail the request, just log the error
        return NextResponse.json({
          success: true,
          warning: 'Forwarding updated in database, but Cloudflare DNS update failed',
          details: (cloudflareError as Error).message,
        });
      }
    } else {
      console.warn('Cloudflare credentials not configured - skipping DNS update');
    }

    return NextResponse.json({
      success: true,
      message: forward_to 
        ? `Forwarding enabled: ${session.user.email} → ${forward_to}` 
        : 'Forwarding disabled',
      alias: profile.alias,
      email: session.user.email,
      forward_to: forward_to || null,
    });
  } catch (error) {
    console.error('Update forwarding error:', error);
    return NextResponse.json(
      { error: 'Internal server error', details: (error as Error).message },
      { status: 500 }
    );
  }
}

// Helper function to validate email
function isValidEmail(email: string): boolean {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email);
}
