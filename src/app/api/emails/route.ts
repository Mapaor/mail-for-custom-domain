import { NextRequest, NextResponse } from 'next/server';
import { auth, getAuthToken } from '@/lib/auth/server';
import { createAuthedClient } from '@/lib/neon/client';
import { sql } from '@/lib/neon/server';

export async function GET(request: NextRequest) {
  try {
    // Get authenticated user
    const { data: session, error: authError } = await auth.getSession();

    if (authError) {
      console.error('Auth error in emails GET:', authError);
      return NextResponse.json(
        { error: 'Authentication error', details: authError.message },
        { status: 401 }
      );
    }

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { data: tokenData, error: tokenError } = await getAuthToken();

    if (typeof tokenData?.token !== 'string' || tokenError) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const dbClient = createAuthedClient(tokenData.token);

    console.log('Fetching emails for user:', session.user.id, session.user.email);

    const { searchParams } = new URL(request.url);
    const type = searchParams.get('type'); // 'incoming', 'outgoing', or null for all
    const requestedFolder = searchParams.get('folder') || 'inbox';
    const folder = ['inbox', 'trash', 'archived'].includes(requestedFolder) ? requestedFolder : 'inbox';
    const limit = parseInt(searchParams.get('limit') || '50');
    const offset = parseInt(searchParams.get('offset') || '0');

    // Build query filtered by user_id (RLS will also enforce this)
    let query = dbClient
      .from('emails')
      .select('*', { count: 'exact' })
      .eq('user_id', session.user.id)
      .eq('folder', folder)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (type && (type === 'incoming' || type === 'outgoing')) {
      query = query.eq('type', type);
    }

    const { data, error, count } = await query;

    if (error) {
      console.error('Neon error fetching emails:', {
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint,
        user_id: session.user.id,
        type: type
      });
      return NextResponse.json(
        { 
          error: 'Failed to fetch emails', 
          details: error.message,
          code: error.code 
        },
        { status: 500 }
      );
    }

    console.log(`Found ${data?.length || 0} emails for user ${session.user.id}`);

    return NextResponse.json(
      { 
        success: true, 
        // The raw webhook can contain complete attachment bytes. Keep it
        // server-side; the attachment download route reads it on demand.
        emails: data?.map((email) => ({ ...email, metadata: undefined })),
        total: count,
        limit,
        offset,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error('Fetch emails error:', error);
    return NextResponse.json(
      { error: 'Internal server error', details: (error as Error).message },
      { status: 500 }
    );
  }
}

// Permanent deletion is restricted to emails already in Trash.
export async function DELETE(request: NextRequest) {
  try {
    const { data: session, error: authError } = await auth.getSession();

    if (authError || !session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const id = body?.id;
    if (body?.permanent !== true) {
      return NextResponse.json({ error: 'Permanent deletion must be explicitly requested' }, { status: 400 });
    }
    if (typeof id !== 'string' || !id) {
      return NextResponse.json({ error: 'Missing required field: id' }, { status: 400 });
    }

    const deletedRows = await sql`
      DELETE FROM public.emails
      WHERE id = ${id}
        AND user_id = ${session.user.id}
        AND folder = 'trash'
      RETURNING id
    `;

    if (deletedRows.length === 0) {
      return NextResponse.json({ error: 'Email not found' }, { status: 404 });
    }

    return NextResponse.json({ success: true }, { status: 200 });
  } catch (error) {
    console.error('Delete email error:', error);
    return NextResponse.json(
      { error: 'Failed to delete email' },
      { status: 500 }
    );
  }
}

// PATCH endpoint to mark email as read
export async function PATCH(request: NextRequest) {
  try {
    // Get authenticated user
    const { data: session, error: authError } = await auth.getSession();

    if (authError) {
      console.error('Auth error in emails PATCH:', authError);
      return NextResponse.json(
        { error: 'Authentication error', details: authError.message },
        { status: 401 }
      );
    }

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { id, is_read, is_pinned, folder } = body;

    if (typeof id !== 'string' || !id || (typeof is_read !== 'boolean' && typeof is_pinned !== 'boolean' && !['inbox', 'trash', 'archived'].includes(folder))) {
      return NextResponse.json(
        { error: 'Missing required fields: id and either is_read or is_pinned (boolean)' },
        { status: 400 }
      );
    }

    const updatedRows = folder === 'inbox' || folder === 'trash' || folder === 'archived'
      ? await sql`
          UPDATE public.emails
          SET folder = ${folder}
          WHERE id = ${id}
            AND user_id = ${session.user.id}
          RETURNING *
        `
      : typeof is_read === 'boolean'
      ? await sql`
          UPDATE public.emails
          SET is_read = ${is_read}
          WHERE id = ${id}
            AND user_id = ${session.user.id}
          RETURNING *
        `
      : await sql`
          UPDATE public.emails
          SET is_pinned = ${is_pinned}
          WHERE id = ${id}
            AND user_id = ${session.user.id}
          RETURNING *
        `;

    const data = updatedRows[0];

    if (!data) {
      return NextResponse.json(
        { error: 'Failed to update email', details: 'Email not found or not owned by current user' },
        { status: 404 }
      );
    }

    return NextResponse.json(
      // Avoid returning raw_webhook (including attachment bytes) to the client.
      { success: true, email: { ...data, metadata: undefined } },
      { status: 200 }
    );
  } catch (error) {
    console.error('Update email error:', error);
    return NextResponse.json(
      { error: 'Internal server error', details: (error as Error).message },
      { status: 500 }
    );
  }
}
