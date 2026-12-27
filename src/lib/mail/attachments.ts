import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { sql } from '@/lib/neon/server';
import { MAX_EMAIL_ATTACHMENT_COUNT } from '@/lib/email-attachments';
import { getEmailAttachmentPolicy } from '@/lib/mail/attachment-policy';
import { attachmentStorage, type AttachmentStorageMethod } from '@/lib/mail/attachment-storage';

// Shared owner buffer for abandoned compose uploads and incoming retries;
// per-message limits remain independent and are enforced by consumers/claim.
const MAX_STAGED_ATTACHMENT_COUNT = 40;
const MAX_STAGED_ATTACHMENT_BYTES = 40 * 1024 * 1024;

export interface AttachmentMetadata {
  id: string;
  filename: string;
  content_type: string;
  size: number;
  checksum: string;
  content_id: string | null;
  disposition: string | null;
}
interface StoredAttachment extends AttachmentMetadata { path: string; storage_method: AttachmentStorageMethod; state: 'staged' | 'ready' }
export class AttachmentError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
export function assertAttachmentId(id: string) {
  if (typeof id !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) {
    throw new AttachmentError('Invalid attachment ID');
  }
}
function metadata(row: StoredAttachment): AttachmentMetadata {
  return { id: row.id, filename: row.filename, content_type: row.content_type,
    size: Number(row.size), checksum: row.checksum, content_id: row.content_id, disposition: row.disposition };
}
function cleanFilename(value: string) {
  return value.replace(/[\u0000-\u001f\u007f"\\/]/g, '_').trim().slice(0, 200).toWellFormed() || 'attachment';
}
function cleanContentType(value: string) {
  const type = value.split(';', 1)[0].trim().toLowerCase();
  return /^[a-z\d!#$&^_.+-]+\/[a-z\d!#$&^_.+-]+$/i.test(type) ? type : 'application/octet-stream';
}
export async function readAttachmentRequest(request: Request): Promise<Record<string, unknown>> {
  if (!request.body) throw new AttachmentError('Request body required');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 16 * 1024) throw new AttachmentError('Upload request too large', 413);
      chunks.push(next.value);
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid object');
    return value as Record<string, unknown>;
  } catch { throw new AttachmentError('Invalid JSON body'); }
}
export function attachmentErrorResponse(error: unknown) {
  if (error instanceof AttachmentError) return Response.json({ error: error.message }, { status: error.status });
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  console.error('Attachment operation failed:', typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'UNKNOWN');
  return Response.json({ error: 'Attachment operation failed' }, { status: 500 });
}

interface AttachmentReservationInput {
  filename: string; contentType: string; size: number; checksum: string;
  contentId?: string; disposition?: string;
}
// Reserve before any upload. Paths are immutable, unpredictable, and never reused.
export async function reserveAttachment(owner: string, input: AttachmentReservationInput) {
  const row = await reserveAttachmentRecord(owner, input, false);
  return { ...metadata(row), pathname: row.path };
}
async function reserveAttachmentRecord(owner: string, input: AttachmentReservationInput, reuse: boolean, excludedIds: string[] = []): Promise<StoredAttachment> {
  assertAttachmentId(owner);
  if (!Array.isArray(excludedIds)) throw new AttachmentError('Invalid excluded attachment IDs');
  excludedIds.forEach(assertAttachmentId);
  const policy = getEmailAttachmentPolicy();
  if (typeof input.filename !== 'string' || typeof input.contentType !== 'string' ||
      !Number.isSafeInteger(input.size) || input.size < 0 || input.size > policy.maxOutgoingBytes ||
      typeof input.checksum !== 'string' || !/^[a-f\d]{64}$/i.test(input.checksum) ||
      (input.contentId !== undefined && (typeof input.contentId !== 'string' || input.contentId.length > 998 || /[\r\n\u0000]/.test(input.contentId))) ||
      (input.disposition !== undefined && !['inline', 'attachment'].includes(input.disposition))) {
    throw new AttachmentError('Invalid attachment metadata or size');
  }
  const id = randomUUID();
  const path = `mail/${owner}/${id}`;
  const results = await sql.transaction([
    sql`SELECT public.mail_lock(${owner}::uuid)`,
    sql`WITH reused AS (
      UPDATE public.mail_attachments a SET created_at = now()
      WHERE a.id = (
        SELECT candidate.id FROM public.mail_attachments candidate
        WHERE ${reuse} AND candidate.user_id = ${owner}::uuid
                  AND candidate.storage_method = ${policy.storageMethod}
          AND NOT (candidate.id = ANY(${excludedIds}::uuid[]))
          AND candidate.checksum = ${input.checksum.toLowerCase()} AND candidate.size = ${input.size}
          AND candidate.filename = ${cleanFilename(input.filename)}
          AND candidate.content_type = ${cleanContentType(input.contentType)}
          AND candidate.content_id IS NOT DISTINCT FROM ${input.contentId ?? null}::text
          AND candidate.disposition IS NOT DISTINCT FROM ${input.disposition ?? 'attachment'}::text
          AND NOT EXISTS (SELECT 1 FROM public.mail_cleanup q WHERE q.path = candidate.path)
          AND NOT EXISTS (SELECT 1 FROM public.email_attachments e WHERE e.user_id = candidate.user_id AND e.attachment_id = candidate.id)
          AND NOT EXISTS (SELECT 1 FROM public.mail_send_attachments s WHERE s.user_id = candidate.user_id AND s.attachment_id = candidate.id)
        ORDER BY (candidate.state = 'ready') DESC, candidate.created_at, candidate.id LIMIT 1
      ) RETURNING a.*
    ), inserted AS (
      INSERT INTO public.mail_attachments
      (id,user_id,path,storage_method,size,filename,content_type,checksum,content_id,disposition,state)
      SELECT ${id}::uuid,${owner}::uuid,${path},${policy.storageMethod},${input.size},${cleanFilename(input.filename)},
        ${cleanContentType(input.contentType)},${input.checksum.toLowerCase()},${input.contentId ?? null},${input.disposition ?? 'attachment'},'staged'
      WHERE NOT EXISTS (SELECT 1 FROM reused)
      AND NOT EXISTS (SELECT 1 FROM public.mail_cleanup q WHERE q.path = ${path})
      AND (SELECT count(*) FROM public.mail_attachments a WHERE a.user_id = ${owner}::uuid
        AND NOT EXISTS (SELECT 1 FROM public.email_attachments e WHERE e.attachment_id = a.id AND e.user_id = a.user_id)
        AND NOT EXISTS (SELECT 1 FROM public.mail_send_attachments s WHERE s.attachment_id = a.id AND s.user_id = a.user_id)) < ${MAX_STAGED_ATTACHMENT_COUNT}
      AND (SELECT coalesce(sum(size),0) FROM public.mail_attachments a WHERE a.user_id = ${owner}::uuid
        AND NOT EXISTS (SELECT 1 FROM public.email_attachments e WHERE e.attachment_id = a.id AND e.user_id = a.user_id)
        AND NOT EXISTS (SELECT 1 FROM public.mail_send_attachments s WHERE s.attachment_id = a.id AND s.user_id = a.user_id)) + ${input.size} <= ${MAX_STAGED_ATTACHMENT_BYTES}
      RETURNING *
    ) SELECT * FROM reused UNION ALL SELECT * FROM inserted`,
  ]);
  const row = results[1][0] as StoredAttachment | undefined;
  if (!row) throw new AttachmentError('Unreferenced attachment budget exceeded; wait for cleanup', 413);
  return row;
}

async function claim(owner: string, ids: string[], ready: boolean, enforceCurrentLimit = true): Promise<StoredAttachment[]> {
  assertAttachmentId(owner);
  if (!Array.isArray(ids) || ids.length > MAX_EMAIL_ATTACHMENT_COUNT) {
    throw new AttachmentError('Invalid attachment IDs');
  }
  ids.forEach(assertAttachmentId);
  ids = ids.map(id => id.toLowerCase());
  if (new Set(ids).size !== ids.length) throw new AttachmentError('Duplicate attachment IDs');
  if (!ids.length) return [];
  // Renewal and expiry use the same lock. Once queued, an object cannot be revived.
  const results = await sql.transaction([
    sql`SELECT public.mail_lock(${owner}::uuid)`,
    sql`UPDATE public.mail_attachments a SET created_at = now()
      WHERE a.user_id = ${owner}::uuid AND a.id = ANY(${ids}::uuid[])
      AND (${!ready} OR a.state = 'ready')
      AND NOT EXISTS (SELECT 1 FROM public.mail_cleanup q WHERE q.path = a.path)
      RETURNING a.*`,
  ]);
  const rows = results[1] as StoredAttachment[];
  if (rows.length !== ids.length) throw new AttachmentError('Attachment unavailable', 404);
  if (ready && enforceCurrentLimit &&
      rows.reduce((sum, row) => sum + Number(row.size), 0) > getEmailAttachmentPolicy().maxOutgoingBytes) {
    throw new AttachmentError('Attachment byte budget exceeded', 413);
  }
  return ids.map(id => rows.find(row => row.id === id)!);
}
async function privateBytes(row: StoredAttachment) {
  const blob = await (await attachmentStorage(row.storage_method)).read(row.path);
  if (!blob) throw new AttachmentError('Attachment bytes unavailable', 409);
  if (blob.size !== Number(row.size) || blob.contentType?.split(';', 1)[0].toLowerCase() !== row.content_type) {
    await blob.stream.cancel();
    throw new AttachmentError('Attachment size mismatch', 409);
  }
  const reader = blob.stream.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > Number(row.size)) throw new AttachmentError('Attachment size mismatch', 409);
      chunks.push(Buffer.from(next.value));
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  const bytes = Buffer.concat(chunks);
  if (size !== Number(row.size) || createHash('sha256').update(bytes).digest('hex') !== row.checksum) {
    throw new AttachmentError('Attachment checksum or size mismatch', 409);
  }
  return bytes;
}
export async function completeAttachment(owner: string, id: string) {
  const [row] = await claim(owner, [id], false);
  await privateBytes(row);
  const results = await sql.transaction([
    sql`SELECT public.mail_lock(${owner}::uuid)`,
    sql`UPDATE public.mail_attachments a SET state = 'ready', created_at = now()
      WHERE a.user_id = ${owner}::uuid AND a.id = ${id}::uuid
      AND NOT EXISTS (SELECT 1 FROM public.mail_cleanup q WHERE q.path = a.path) RETURNING a.*`,
  ]);
  if (!results[1][0]) throw new AttachmentError('Attachment expired', 409);
  return metadata(results[1][0] as StoredAttachment);
}
export async function stageAttachment(owner: string, input: {
  filename: string; contentType: string; bytes: Buffer; contentId?: string; disposition?: string;
}, excludedIds: string[] = []): Promise<AttachmentMetadata> {
  if (!Buffer.isBuffer(input.bytes)) throw new AttachmentError('Attachment bytes required');
  // Match and renew under the owner lock BEFORE checking the orphan budget.
  // Staged rows cover a crash before put, an ambiguous put, or failed completion;
  // ready rows cover failed ingestion after the bytes were durably verified.
  const reserved = await reserveAttachmentRecord(owner, { ...input, size: input.bytes.length,
    checksum: createHash('sha256').update(input.bytes).digest('hex') }, true, excludedIds);
  if (reserved.state === 'ready') return metadata(reserved);
  try {
    await (await attachmentStorage(reserved.storage_method)).write(reserved.path, input.bytes, reserved.content_type);
  } catch {
    // Another staging caller (or a previous ambiguous put) may already have
    // written this immutable path. Only a verified private read can accept it.
    return completeAttachment(owner, reserved.id);
  }
  // Failed/ambiguous puts remain staged for durable cleanup, including process crashes.
  return completeAttachment(owner, reserved.id);
}
export async function resolveAttachmentMetadata(owner: string, ids: string[]) {
  return (await claim(owner, ids, true)).map(metadata);
}
// Sending callers must acquire mail_send_attachments holds BEFORE loading bytes.
// Lease renewal protects unreferenced stages against expiry, not explicit message deletion.
export async function loadAttachments(owner: string, ids: string[], frozenAttempt = false) {
  if (frozenAttempt && ids.length) getEmailAttachmentPolicy(); // Fail closed for pending sends with attachments.
  const rows = await claim(owner, ids, true, !frozenAttempt);
  const loaded = [];
  for (const row of rows) loaded.push({ ...metadata(row), bytes: await privateBytes(row) });
  return loaded;
}
export async function authorizeClientUpload(owner: string, id: string, pathname: string) {
  getEmailAttachmentPolicy();
  const [row] = await claim(owner, [id], false);
  if (row.state !== 'staged' || row.path !== pathname) throw new AttachmentError('Upload not authorized', 403);
  return row;
}

export async function downloadEmailAttachment(owner: string, emailId: string, selector: { id: string } | { index: number }, inline = false) {
  assertAttachmentId(emailId);
  if ('id' in selector) assertAttachmentId(selector.id);
  const rows = await sql`SELECT a.* FROM public.mail_attachments a
    JOIN public.email_attachments r ON r.attachment_id = a.id AND r.user_id = a.user_id
    JOIN public.emails e ON e.id = r.email_id AND e.user_id = r.user_id
    WHERE e.user_id = ${owner}::uuid AND e.id = ${emailId}::uuid AND a.state = 'ready'
    AND NOT EXISTS (SELECT 1 FROM public.mail_cleanup q WHERE q.path = a.path)
    ORDER BY a.id`;
  const row = ('id' in selector ? rows.find(row => row.id === selector.id.toLowerCase()) : rows[selector.index]) as StoredAttachment | undefined;
  if (!row) throw new AttachmentError('Attachment not found', 404);
  const blob = await (await attachmentStorage(row.storage_method)).read(row.path);
  if (!blob) throw new AttachmentError('Attachment not found', 404);
  const filename = cleanFilename(row.filename);
  const encoded = encodeURIComponent(filename).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  const type = cleanContentType(row.content_type);
  const disposition = inline && (/^(image\/(png|jpeg|gif|webp|avif))$/.test(type) || type === 'application/pdf') ? 'inline' : 'attachment';
  return new Response(blob.stream, { headers: {
    'Content-Type': type, 'Content-Length': String(row.size),
    'Content-Disposition': `${disposition}; filename="${filename.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encoded}`,
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox", 'Referrer-Policy': 'no-referrer',
  } });
}

export async function cleanupAttachments() {
  const deadline = Date.now() + 45_000;
  const owners = await sql`SELECT DISTINCT a.user_id FROM public.mail_attachments a
    WHERE a.created_at < now() - interval '24 hours'
    AND NOT EXISTS (SELECT 1 FROM public.email_attachments r WHERE r.user_id = a.user_id AND r.attachment_id = a.id)
    AND NOT EXISTS (SELECT 1 FROM public.mail_send_attachments s WHERE s.user_id = a.user_id AND s.attachment_id = a.id)
    LIMIT 100`;
  for (const { user_id: owner } of owners) {
    if (Date.now() >= deadline) break;
    await sql.transaction([
      sql`SELECT public.mail_lock(${owner}::uuid)`,
      sql`WITH expired AS (
        DELETE FROM public.mail_attachments a WHERE a.user_id = ${owner}::uuid
        AND a.created_at < now() - interval '24 hours'
        AND NOT EXISTS (SELECT 1 FROM public.email_attachments r WHERE r.user_id = a.user_id AND r.attachment_id = a.id)
        AND NOT EXISTS (SELECT 1 FROM public.mail_send_attachments s WHERE s.user_id = a.user_id AND s.attachment_id = a.id)
        RETURNING path,storage_method
      ) INSERT INTO public.mail_cleanup(path,storage_method) SELECT path,storage_method FROM expired ON CONFLICT (path) DO NOTHING`,
    ]);
  }
  // A deletion grace period also covers in-flight puts/client tokens when an
  // account is removed during upload. Token lifetime is five minutes, IO one minute.
  const queue = await sql`SELECT q.path,q.storage_method FROM public.mail_cleanup q
    WHERE q.created_at < now() - interval '15 minutes'
    AND NOT EXISTS (SELECT 1 FROM public.mail_attachments a WHERE a.path = q.path)
    ORDER BY q.attempts, q.created_at LIMIT 100`;
  let deleted = 0;
  let failed = 0;
  if (!queue.length) return { deleted, failed };
  // Queue entries are terminal: no attachment metadata and no path reuse. Parallel
  // cron workers may delete twice; deleting a missing object is successful.
  for (const { path, storage_method } of queue) {
    if (Date.now() >= deadline) break;
    try {
      await (await attachmentStorage(storage_method as AttachmentStorageMethod)).delete(path);
      await sql`DELETE FROM public.mail_cleanup WHERE path = ${path}`;
      deleted++;
    } catch {
      await sql`UPDATE public.mail_cleanup SET attempts = attempts + 1,
        last_error = 'Private attachment deletion failed; check provider credentials and availability' WHERE path = ${path}`;
      failed++;
    }
  }
  return { deleted, failed };
}
