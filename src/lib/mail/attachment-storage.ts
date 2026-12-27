import 'server-only';

export type AttachmentStorageMethod = 'vercel-blob' | 'cloudflare';

export interface PrivateObject {
  stream: ReadableStream<Uint8Array>;
  size: number;
  contentType: string | undefined;
}

export interface AttachmentStorage {
  read(path: string): Promise<PrivateObject | null>;
  write(path: string, bytes: Buffer, contentType: string): Promise<void>;
  delete(path: string): Promise<void>;
}

// Only database metadata can select an adapter; never derive a provider from a key.
export async function attachmentStorage(method: AttachmentStorageMethod): Promise<AttachmentStorage> {
  switch (method) {
    case 'vercel-blob': return (await import('./storage-vercel-blob')).vercelBlobStorage;
    case 'cloudflare': return (await import('./storage-cloudflare-r2')).cloudflareR2Storage;
    default: throw new Error('Unknown attachment storage provider');
  }
}
