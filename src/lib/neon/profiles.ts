import 'server-only';
import { sql } from '@/lib/neon/server';

// Called only after server session verification. Identity/role writes are not
// granted to the authenticated Data API role.
export async function ensureProfileForAuthUser(_jwtToken: string, userId: string, email: string): Promise<void> {
  void _jwtToken;
  const separator = email.lastIndexOf('@');
  const domain = process.env.NEXT_PUBLIC_APEX_DOMAIN?.replace(/\.$/, '').toLowerCase();
  if (separator <= 0 || !domain || email.slice(separator + 1).toLowerCase() !== domain) {
    throw new Error('A managed-domain authenticated email is required');
  }
  const alias = email.slice(0, separator).toLowerCase();
  await sql`INSERT INTO public.profiles(id,alias,email,role)
    VALUES (${userId}::uuid,${alias},${email.toLowerCase()},'user')
    ON CONFLICT (id) DO NOTHING`;
}
