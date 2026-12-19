import { auth } from '@/lib/auth/server';
import { sql } from '@/lib/neon/server';
import { MailError, uuid } from '@/lib/mail/service';

export { sql };
export const headers = { 'Cache-Control': 'private, no-store' };

export async function owner() {
  const { data: session, error } = await auth.getSession();
  if (error || !session?.user) throw new MailError('Unauthorized', 401);
  return session.user.id;
}
export function page(params: URLSearchParams) {
  const limit = Number(params.get('limit') ?? 50);
  const offset = Number(params.get('offset') ?? 0);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0)
    throw new MailError('Invalid pagination');
  return { limit, offset };
}
export function id(value: unknown) {
  if (!uuid(value)) throw new MailError('Invalid conversation ID');
  return value;
}
export async function canonical(user: string, conversation: string) {
  const rows = await sql`SELECT public.mail_resolve_conversation(${user}::uuid,${conversation}::uuid) AS id`;
  if (!rows[0].id) throw new MailError('Conversation not found', 404);
  return rows[0].id as string;
}
