import { NextRequest, NextResponse } from 'next/server';
import { auth, getAuthToken } from '@/lib/auth/server';
import { createAuthedClient } from '@/lib/neon/client';
import { sql } from '@/lib/neon/server';
import { retryTransaction, uuid } from '@/lib/mail/service';
import { removeForwardEmailAppWebhook } from '@/lib/cloudflare';

// GET - List all users (admin only)
export async function GET() {
  try {
    // Get authenticated user
    const { data: session } = await auth.getSession();

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Check if user is admin
    const { data: tokenData, error: tokenError } = await getAuthToken();

    if (typeof tokenData?.token !== 'string' || tokenError) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const authedDb = createAuthedClient(tokenData.token);

    const { data: profile, error: profileError } = await authedDb
      .from('profiles')
      .select('role')
      .eq('id', session.user.id)
      .single();

    if (profileError || !profile || profile.role !== 'admin') {
      return NextResponse.json(
        { error: 'Forbidden: Admin access required' },
        { status: 403 }
      );
    }

    const profiles = await sql`
      SELECT id, alias, email, forward_to, forward_to_recipients, role, created_at, updated_at
      FROM public.profiles
      ORDER BY created_at DESC
    `;

    return NextResponse.json({
      success: true,
      users: profiles,
    });
  } catch (error) {
    console.error('Get users error:', error);
    return NextResponse.json(
      { error: 'Internal server error', details: (error as Error).message },
      { status: 500 }
    );
  }
}

// DELETE - Delete a user (admin only, or self-deletion)
export async function DELETE(request: NextRequest) {
  try {
    // Get authenticated user
    const { data: session } = await auth.getSession();

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { userId } = body;

    if (!uuid(userId)) {
      return NextResponse.json(
        { error: 'User ID is required' },
        { status: 400 }
      );
    }

    // Get current user's profile
    const { data: tokenData, error: tokenError } = await getAuthToken();

    if (typeof tokenData?.token !== 'string' || tokenError) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const authedDb = createAuthedClient(tokenData.token);

    const { data: profile, error: profileError } = await authedDb
      .from('profiles')
      .select('role')
      .eq('id', session.user.id)
      .single();

    if (profileError || !profile) {
      return NextResponse.json(
        { error: 'Profile not found' },
        { status: 404 }
      );
    }

    // Check permissions: users can only delete themselves, admins can delete anyone except other admins
    const isSelfDeletion = userId === session.user.id;
    const isAdmin = profile.role === 'admin';

    if (!isSelfDeletion && !isAdmin) {
      return NextResponse.json(
        { error: 'Forbidden: You can only delete your own account' },
        { status: 403 }
      );
    }

    // Get the target user's profile
    const targetProfiles = await sql`
      SELECT alias, role
      FROM public.profiles
      WHERE id = ${userId}
      LIMIT 1
    `;
    const targetProfile = targetProfiles[0] as { alias: string; role: string } | undefined;

    if (!targetProfile) {
      return NextResponse.json(
        { error: 'User not found' },
        { status: 404 }
      );
    }

    // Allow users to delete themselves, but prevent admins from deleting other admins
    if (!isSelfDeletion && targetProfile.role === 'admin') {
      return NextResponse.json(
        { error: 'Cannot delete other admin accounts' },
        { status: 400 }
      );
    }

    // Remove only the app inbox webhook; keep destinations so this can become DNS-only.
    let dnsDeleted = false;
    let dnsError = null;

    // Remove database ownership first. A busy/in-flight send must not remove DNS
    // routing while leaving the account alive after a rejected deletion.
    try {
      await retryTransaction(() => sql.transaction([
        sql`SELECT public.mail_lock(${userId}::uuid)`,
        sql`DELETE FROM public.profiles WHERE id = ${userId}::uuid`,
        sql`DELETE FROM neon_auth."user" WHERE id = ${userId}::uuid`,
      ]));
    } catch (deleteError) {
      const code = (deleteError as { code?: string }).code;
      if (code === '55006') return NextResponse.json(
        { error: 'Mail submission in progress; retry account deletion later' }, { status: 409 },
      );
      console.error('Failed to delete user from auth:', code ?? 'unknown');
      return NextResponse.json(
        {
          error: 'Failed to delete user',
          details: deleteError instanceof Error ? deleteError.message : String(deleteError),
          dnsDeleted,
          dnsError,
        },
        { status: 500 }
      );
    }

    try {
      const cleanupResult = await removeForwardEmailAppWebhook(targetProfile.alias);
      dnsDeleted = cleanupResult.success;
      dnsError = cleanupResult.error || null;
    } catch {
      dnsError = 'DNS cleanup failed; remove the obsolete app webhook manually';
      console.error('Error removing deleted account webhook from DNS');
    }

    return NextResponse.json({
      success: true,
      message: `User ${targetProfile.alias} deleted successfully`,
      dnsDeleted,
      dnsError: dnsError || undefined,
    });
  } catch (error) {
    console.error('Delete user error:', error);
    return NextResponse.json(
      { error: 'Internal server error', details: (error as Error).message },
      { status: 500 }
    );
  }
}
