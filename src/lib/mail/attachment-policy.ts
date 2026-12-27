import 'server-only';

import {
  CLOUDFLARE_EMAIL_ATTACHMENT_BYTES,
  DEFAULT_EMAIL_ATTACHMENT_BYTES,
} from '@/lib/email-attachments';

const CLOUDFLARE_ATTACHMENT_ENV_VARS = [
  'CLOUDFLARE_R2_ACCOUNT_ID',
  'CLOUDFLARE_R2_BUCKET',
  'CLOUDFLARE_R2_ACCESS_KEY_ID',
  'CLOUDFLARE_R2_SECRET_ACCESS_KEY',
  'CLOUDFLARE_INGRESS_URL',
  'CLOUDFLARE_INGRESS_SHARED_SECRET',
] as const;

function hasCloudflareAttachmentConfig() {
  return CLOUDFLARE_ATTACHMENT_ENV_VARS.every(name => Boolean(process.env[name]?.trim()));
}

export function getEmailAttachmentPolicy() {
  const cloudflareEnabled = process.env.STORAGE_METHOD?.trim().toLowerCase() === 'cloudflare' &&
    hasCloudflareAttachmentConfig();
  const maxBytes = cloudflareEnabled ? CLOUDFLARE_EMAIL_ATTACHMENT_BYTES : DEFAULT_EMAIL_ATTACHMENT_BYTES;

  return {
    storageMethod: cloudflareEnabled ? 'cloudflare' as const : 'vercel-blob' as const,
    maxIncomingBytes: maxBytes,
    maxOutgoingBytes: maxBytes,
  };
}
