import { timingSafeEqual, randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const noStore = { 'Cache-Control': 'no-store' };

function isAuthorized(request: NextRequest, expectedPassword: string): boolean {
  const authorization = request.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) return false;

  const provided = Buffer.from(authorization.slice('Bearer '.length));
  const expected = Buffer.from(expectedPassword);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function isValidDomain(value: string): boolean {
  try {
    const url = new URL(`https://${value}`);
    return url.hostname === value.toLowerCase() && value.includes('.') && !url.port;
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  const adminPassword = process.env.HEALTH_ADMIN_PASSWORD?.trim();
  if (!adminPassword) {
    return NextResponse.json({ error: 'not_configured' }, { status: 503, headers: noStore });
  }
  if (!isAuthorized(request, adminPassword)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: noStore });
  }

  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json({ error: 'resend_key_missing' }, { status: 503, headers: noStore });
  }
  if (!/^re_[A-Za-z0-9_-]{20,}$/.test(apiKey)) {
    return NextResponse.json({ error: 'resend_key_invalid_format' }, { status: 400, headers: noStore });
  }

  const apexDomain = process.env.NEXT_PUBLIC_APEX_DOMAIN?.trim();
  if (!apexDomain || !isValidDomain(apexDomain)) {
    return NextResponse.json({ error: 'invalid_apex_domain' }, { status: 400, headers: noStore });
  }

  const recipient = `admin@${apexDomain}`;
  const sender = `Mail dashboard <health-check@rs.${apexDomain}>`;
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': randomUUID(),
      },
      body: JSON.stringify({
        from: sender,
        to: [recipient],
        subject: 'Mail dashboard Resend test',
        text: `This test email was requested from the mail dashboard health page. If you received it, Resend can send to ${recipient} using the rs.${apexDomain} sending domain.`,
      }),
      signal: AbortSignal.timeout(10000),
      cache: 'no-store',
    });

    if (!response.ok) {
      const error = response.status === 401
        ? 'resend_key_rejected'
        : response.status === 403
          ? 'resend_send_denied'
          : response.status === 422
            ? 'resend_sender_not_verified'
            : 'resend_send_failed';
      return NextResponse.json({ error }, { status: 502, headers: noStore });
    }

    const result: unknown = await response.json();
    const id = typeof result === 'object' && result !== null && 'id' in result &&
      typeof (result as { id?: unknown }).id === 'string'
      ? (result as { id: string }).id
      : undefined;
    if (!id) {
      return NextResponse.json({ error: 'resend_unexpected_response' }, { status: 502, headers: noStore });
    }

    return NextResponse.json({ sent: true, to: recipient, id }, { headers: noStore });
  } catch {
    return NextResponse.json({ error: 'resend_unavailable' }, { status: 502, headers: noStore });
  }
}
