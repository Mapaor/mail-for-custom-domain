import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth/server';
import { sql } from '@/lib/neon/server';
import { isPushConfigured } from '@/lib/push';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type PushSubscriptionBody = {
  endpoint?: string;
  expirationTime?: number | null;
  keys?: {
    p256dh?: string;
    auth?: string;
  };
};

export async function GET(request: NextRequest) {
  try {
    const { data: session, error: authError } = await auth.getSession();

    if (authError) {
      return NextResponse.json({ error: 'Authentication error', details: authError.message }, { status: 401 });
    }

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const endpoint = request.nextUrl.searchParams.get('endpoint')?.trim();
    if (!endpoint) {
      return NextResponse.json({ error: 'Endpoint is required' }, { status: 400 });
    }

    const [subscription] = await sql`
      SELECT 1
      FROM public.push_subscriptions
      WHERE user_id = ${session.user.id}
        AND endpoint = ${endpoint}
      LIMIT 1
    `;

    return NextResponse.json({ subscribed: Boolean(subscription) });
  } catch (error) {
    console.error('Check push subscription error:', error);
    return NextResponse.json(
      { error: 'Internal server error', details: error instanceof Error ? error.message : String(error) },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const { data: session, error: authError } = await auth.getSession();

    if (authError) {
      return NextResponse.json({ error: 'Authentication error', details: authError.message }, { status: 401 });
    }

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    if (!isPushConfigured()) {
      return NextResponse.json(
        { error: 'Push notifications are not configured correctly on the server.' },
        { status: 503 }
      );
    }

    const body = (await request.json()) as PushSubscriptionBody;
    const endpoint = body.endpoint?.trim();
    const p256dh = body.keys?.p256dh?.trim();
    const authKey = body.keys?.auth?.trim();

    if (!endpoint || !p256dh || !authKey) {
      return NextResponse.json(
        { error: 'Invalid push subscription payload' },
        { status: 400 }
      );
    }

    const expirationTime = body.expirationTime ? new Date(body.expirationTime).toISOString() : null;
    const userAgent = request.headers.get('user-agent');

    await sql`
      INSERT INTO public.push_subscriptions (
        user_id,
        endpoint,
        p256dh,
        auth,
        expiration_time,
        user_agent
      ) VALUES (
        ${session.user.id},
        ${endpoint},
        ${p256dh},
        ${authKey},
        ${expirationTime},
        ${userAgent}
      )
      ON CONFLICT (endpoint) DO UPDATE SET
        user_id = EXCLUDED.user_id,
        p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth,
        expiration_time = EXCLUDED.expiration_time,
        user_agent = EXCLUDED.user_agent,
        updated_at = NOW()
    `;

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Save push subscription error:', error);
    return NextResponse.json(
      { error: 'Internal server error', details: error instanceof Error ? error.message : String(error) },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { data: session, error: authError } = await auth.getSession();

    if (authError) {
      return NextResponse.json({ error: 'Authentication error', details: authError.message }, { status: 401 });
    }

    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = (await request.json().catch(() => ({}))) as PushSubscriptionBody;
    const endpoint = body.endpoint?.trim();

    if (!endpoint) {
      return NextResponse.json(
        { error: 'Endpoint is required' },
        { status: 400 }
      );
    }

    await sql`
      DELETE FROM public.push_subscriptions
      WHERE endpoint = ${endpoint}
        AND user_id = ${session.user.id}
    `;

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Delete push subscription error:', error);
    return NextResponse.json(
      { error: 'Internal server error', details: error instanceof Error ? error.message : String(error) },
      { status: 500 }
    );
  }
}