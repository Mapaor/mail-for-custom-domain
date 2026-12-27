import 'server-only';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { AttachmentStorage } from './attachment-storage';

// Private R2 S3 endpoint; never expose this client or its credentials to the browser.
function client() {
  const accountId = process.env.CLOUDFLARE_R2_ACCOUNT_ID;
  const bucket = process.env.CLOUDFLARE_R2_BUCKET;
  const accessKeyId = process.env.CLOUDFLARE_R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY;
  if (!accountId || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error('Cloudflare R2 attachment credentials are missing');
  }
  return { bucket, s3: new S3Client({ region: 'auto', endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey } }) };
}

export const cloudflareR2Storage: AttachmentStorage = {
  async read(path) {
    const { bucket, s3 } = client();
    try {
      const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: path }),
        { abortSignal: AbortSignal.timeout(60_000) });
      if (!object.Body || object.ContentLength === undefined) throw new Error('Incomplete R2 attachment response');
      return { stream: object.Body.transformToWebStream() as ReadableStream<Uint8Array>,
        size: object.ContentLength, contentType: object.ContentType };
    } catch (error) {
      if (error && typeof error === 'object' && 'name' in error &&
          (error.name === 'NoSuchKey' || error.name === 'NotFound')) return null;
      throw error;
    }
  },
  async write(path, bytes, contentType) {
    const { bucket, s3 } = client();
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: path, Body: bytes,
      ContentLength: bytes.length, ContentType: contentType, IfNoneMatch: '*' }),
    { abortSignal: AbortSignal.timeout(60_000) });
  },
  async delete(path) {
    const { bucket, s3 } = client();
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: path }),
      { abortSignal: AbortSignal.timeout(5_000) });
  },
};
