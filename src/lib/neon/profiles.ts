import { createAuthedClient } from '@/lib/neon/client';

export async function ensureProfileForAuthUser(jwtToken: string, userId: string, email: string): Promise<void> {
  const separator = email.lastIndexOf('@');
  if (separator <= 0) {
    throw new Error('Cannot create a profile without a valid user email');
  }

  const alias = email.slice(0, separator).toLowerCase();
  const { error } = await createAuthedClient(jwtToken)
    .from('profiles')
    .upsert(
      { id: userId, alias, email, forward_to: null, forward_to_recipients: [], forwarding_reconciled_at: null, role: 'user' },
      { onConflict: 'id', ignoreDuplicates: true },
    );

  if (error) throw error;
}
