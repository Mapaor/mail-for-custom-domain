import 'server-only';

import { DEFAULT_EMAIL_ATTACHMENT_BYTES } from '@/lib/email-attachments';

const CLOUDFLARE_REQUIRED = [
  'CLOUDFLARE_R2_ACCOUNT_ID', 'CLOUDFLARE_R2_BUCKET',
  'CLOUDFLARE_R2_ACCESS_KEY_ID', 'CLOUDFLARE_R2_SECRET_ACCESS_KEY',
  'CLOUDFLARE_INGRESS_URL', 'CLOUDFLARE_INGRESS_SHARED_SECRET',
] as const;

export function storageConfiguration() {
  if (process.env.R2_UPLOAD_CONFORMANCE_ENABLED !== undefined &&
      (process.env.VERCEL_ENV === 'production' ||
       (process.env.NODE_ENV === 'production' && process.env.VERCEL_ENV !== 'preview'))) {
    return { storageMethod: null, error: 'R2 upload conformance configuration is forbidden in Production' };
  }
  const selected = process.env.STORAGE_METHOD;
  if (selected === undefined || selected === 'vercel-blob') {
    return { storageMethod: 'vercel-blob' as const, error: null };
  }
  if (selected === 'cloudflare') {
    const missing = CLOUDFLARE_REQUIRED.filter(name => !process.env[name]?.trim());
    return { storageMethod: 'cloudflare' as const,
      error: `Cloudflare attachment ingress and direct uploads are not implemented${missing.length ? `; missing: ${missing.join(', ')}` : ''}` };
  }
  return { storageMethod: null, error: 'Invalid STORAGE_METHOD' };
}

export function getEmailAttachmentPolicy() {
  const config = storageConfiguration();
  if (config.error) throw new Error(config.error);
  return {
    storageMethod: 'vercel-blob' as const,
    maxIncomingBytes: DEFAULT_EMAIL_ATTACHMENT_BYTES,
    maxOutgoingBytes: DEFAULT_EMAIL_ATTACHMENT_BYTES,
  };
}
