import { sql } from '@/lib/neon/server';

export async function ensureProfileForAuthUser(userId: string, email: string): Promise<void> {
  const separator = email.lastIndexOf('@');
  if (separator <= 0) {
    throw new Error('Cannot create a profile without a valid user email');
  }

  const alias = email.slice(0, separator).toLowerCase();
  await sql`
    INSERT INTO public.profiles (id, alias, email, forward_to, role)
    VALUES (${userId}, ${alias}, ${email}, NULL, 'user')
    ON CONFLICT (id) DO NOTHING
  `;
}
