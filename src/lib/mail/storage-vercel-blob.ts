import 'server-only';
import { del, get, put } from '@vercel/blob';
import type { AttachmentStorage } from './attachment-storage';

export const vercelBlobStorage: AttachmentStorage = {
  async read(path) {
    const result = await get(path, { access: 'private', useCache: false, abortSignal: AbortSignal.timeout(60_000) });
    if (result?.statusCode !== 200 || !result.stream) return null;
    return { stream: result.stream, size: result.blob.size, contentType: result.blob.contentType };
  },
  async write(path, bytes, contentType) {
    await put(path, bytes, { access: 'private', addRandomSuffix: false,
      allowOverwrite: false, contentType, abortSignal: AbortSignal.timeout(60_000) });
  },
  async delete(path) { await del(path, { abortSignal: AbortSignal.timeout(5_000) }); },
};
