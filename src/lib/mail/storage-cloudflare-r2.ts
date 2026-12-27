import 'server-only';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { AttachmentStorage } from './attachment-storage';

const FENCED_PREFIX = 'outgoing-fenced/';

export function assertR2UploadLocation(path: string, epoch: string | undefined): void {
  const configured = process.env.CLOUDFLARE_UPLOAD_BUCKET_EPOCH;
  if (typeof epoch !== 'string' || /[\r\n]/.test(epoch) || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(epoch) ||
      epoch !== configured || typeof path !== 'string' || path.length !== 55 ||
      !/^outgoing-fenced\/v1\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(path)) {
    throw new Error('R2 attachment storage contract unavailable');
  }
}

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
  async read(path, options) {
    if (path.startsWith(FENCED_PREFIX)) assertR2UploadLocation(path, options?.bucketEpoch);
    const { bucket, s3 } = client();
    try {
      const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: path }),
        { abortSignal: options?.signal ?? AbortSignal.timeout(60_000) });
      if (!object.Body || object.ContentLength === undefined) throw new Error('Incomplete R2 attachment response');
      return { stream: object.Body.transformToWebStream() as ReadableStream<Uint8Array>,
        size: object.ContentLength, contentType: object.ContentType,
        retired: object.Metadata?.protocol === 'r2-fenced-v1' && object.Metadata?.state === 'retired' };
    } catch (error) {
      if (error && typeof error === 'object' && 'name' in error &&
          (error.name === 'NoSuchKey' || error.name === 'NotFound')) return null;
      throw error;
    }
  },
  async write(path, bytes, contentType, bucketEpoch) {
    if (path.startsWith(FENCED_PREFIX)) assertR2UploadLocation(path, bucketEpoch);
    const { bucket, s3 } = client();
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: path, Body: bytes,
      ContentLength: bytes.length, ContentType: contentType, IfNoneMatch: '*' }),
    { abortSignal: AbortSignal.timeout(60_000) });
  },
  async delete(path) {
    // Defense in depth: even a misdispatched legacy queue must not reopen a key.
    if (path.startsWith(FENCED_PREFIX)) throw new Error('Fenced R2 attachments require retirement');
    const { bucket, s3 } = client();
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: path }),
      { abortSignal: AbortSignal.timeout(5_000) });
  },
};

// Not part of generic storage: this is the only unconditional fenced replacement.
export async function retireR2Upload(path: string, epoch: string): Promise<void> {
  assertR2UploadLocation(path, epoch);
  const { bucket, s3 } = client();
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: path, Body: new Uint8Array(0),
    ContentLength: 0, ContentType: 'application/octet-stream',
    Metadata: { protocol: 'r2-fenced-v1', state: 'retired' } }),
  { abortSignal: AbortSignal.timeout(15_000) });
}

// Registry-driven audit only; full-bucket orphan inventory is deferred. A missing
// object never authorizes repair without the caller's terminal DB authority check.
export async function inspectR2Retirement(path: string, epoch: string): Promise<'retired' | 'missing' | 'unexpected'> {
  assertR2UploadLocation(path, epoch);
  const { bucket, s3 } = client();
  try {
    const object = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: path }),
      { abortSignal: AbortSignal.timeout(5_000) });
    return object.ContentLength === 0 && object.ContentType === 'application/octet-stream' &&
      object.Metadata?.protocol === 'r2-fenced-v1' && object.Metadata?.state === 'retired'
      ? 'retired' : 'unexpected';
  } catch (error) {
    if (error && typeof error === 'object' && 'name' in error &&
        (error.name === 'NoSuchKey' || error.name === 'NotFound')) return 'missing';
    throw error;
  }
}
