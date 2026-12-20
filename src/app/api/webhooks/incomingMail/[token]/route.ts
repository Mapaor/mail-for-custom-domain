import { handleIncomingWebhook } from '@/lib/mail/incoming-webhook';

export const runtime = 'nodejs';
export const maxDuration = 120;
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return handleIncomingWebhook(request, token);
}
