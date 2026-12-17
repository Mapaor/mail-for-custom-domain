import { createHash, randomBytes } from 'node:crypto';
import { sql } from '@/lib/neon/server';

export const ALIAS_INVITATION_TTL_DAYS = 7;
export const ALIAS_INVITATION_COOKIE = 'alias_invitation';

export function createAliasInvitationToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashAliasInvitationToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function getAliasInvitationUrl(token: string, requestOrigin: string): string {
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || requestOrigin).replace(/\/$/, '');
  return `${siteUrl}/sign-up/invite#${encodeURIComponent(token)}`;
}

export async function consumeAliasInvitation(
  token: string,
  alias: string,
  userId: string,
): Promise<boolean> {
  const tokenHash = hashAliasInvitationToken(token);
  const updated = await sql`
    UPDATE public.alias_invitations
    SET used_at = COALESCE(used_at, NOW()), accepted_user_id = ${userId}
    WHERE token_hash = ${tokenHash}
      AND lower(alias) = ${alias.toLowerCase()}
      AND expires_at > NOW()
      AND revoked_at IS NULL
      AND (used_at IS NULL OR accepted_user_id = ${userId})
    RETURNING alias
  `;
  return updated.length > 0;
}
