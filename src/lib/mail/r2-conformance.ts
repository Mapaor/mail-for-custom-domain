import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { auth } from '@/lib/auth/server';
import { sql } from '@/lib/neon/server';
import { AttachmentError, cleanupR2Uploads, completeAttachment } from '@/lib/mail/attachments';
import { R2_ADMISSION_PATH, R2_CLEANUP_PATH, verifyR2ServiceRequest } from '@/lib/mail/r2-service-auth';
import { admitR2Upload, cancelR2Upload, getR2UploadHealth, getR2UploadStatus, issueR2Upload, R2UploadError, reserveR2Upload } from '@/lib/mail/r2-upload-store';

import { auditR2Markers } from '@/lib/mail/r2-marker-audit';

const UUID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/;
const PREVIEW_APP_ORIGIN = 'https://preview.fisica.cat';
const noStore = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
export interface R2ConformanceContext {
  epoch: string; audience: string; appOrigin: string; uploadOrigin: string; secret: string; owners: string[];
}
class ConformanceError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
export type R2ConformanceConfigIssue =
  | 'not_preview_deployment'
  | 'conformance_flag_not_enabled'
  | 'invalid_storage_method'
  | 'missing_deployment_identity'
  | 'invalid_deployment_url'
  | 'missing_or_invalid_upload_url'
  | 'upload_url_must_differ_from_app_origin'
  | 'upload_allowed_origins_must_match_preview_origin'
  | 'missing_or_invalid_bucket_epoch'
  | 'missing_or_invalid_service_secret'
  | 'missing_or_invalid_test_owner_ids'
  | 'missing_or_mismatched_preview_database_host'
  | 'missing_or_mismatched_preview_bucket'
  | 'missing_r2_credentials';

export class R2ConformanceConfigError extends Error {
  constructor(readonly issue: R2ConformanceConfigIssue) {
    super(issue);
    this.name = 'R2ConformanceConfigError';
  }
}

function configError(issue: R2ConformanceConfigIssue): never {
  throw new R2ConformanceConfigError(issue);
}
function exactOrigin(value: string | undefined): string {
  if (!value || value.length > 200) configError('missing_or_invalid_upload_url');
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.origin !== value) configError('missing_or_invalid_upload_url');
    return value;
  } catch (error) {
    if (error instanceof R2ConformanceConfigError) throw error;
    return configError('missing_or_invalid_upload_url');
  }
}

/** Platform system settings are trusted configuration, never request headers. */
export function r2ConformanceContext(): R2ConformanceContext {
  const env = process.env;
  if (env.VERCEL !== '1' || env.VERCEL_ENV !== 'preview') configError('not_preview_deployment');
  if (env.R2_UPLOAD_CONFORMANCE_ENABLED !== 'true') configError('conformance_flag_not_enabled');
  if (env.STORAGE_METHOD !== undefined && env.STORAGE_METHOD !== 'vercel-blob') configError('invalid_storage_method');
  if (!env.VERCEL_DEPLOYMENT_ID?.startsWith('dpl_')) configError('missing_deployment_identity');
  if (!env.VERCEL_URL) configError('missing_deployment_identity');
  if (!/^[a-z\d][a-z\d.-]*\.vercel\.app$/.test(env.VERCEL_URL)) configError('invalid_deployment_url');
  const appOrigin = PREVIEW_APP_ORIGIN;
  const uploadOrigin = exactOrigin(env.CLOUDFLARE_UPLOAD_URL);
  if (uploadOrigin === appOrigin) configError('upload_url_must_differ_from_app_origin');
  const rawOrigins = env.CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS;
  const origins = rawOrigins?.split(',').map(value => value.trim());
  if (!origins?.length || origins.length !== 1 || origins[0] !== appOrigin) {
    configError('upload_allowed_origins_must_match_preview_origin');
  }
  const epoch = env.CLOUDFLARE_UPLOAD_BUCKET_EPOCH;
  const secret = env.CLOUDFLARE_UPLOAD_SERVICE_SECRET;
  const owners = env.R2_UPLOAD_CONFORMANCE_TEST_OWNERS?.split(',').map(value => value.trim());
  if (!epoch || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(epoch) || /\s/.test(epoch)) {
    configError('missing_or_invalid_bucket_epoch');
  }
  if (!secret || Buffer.byteLength(secret) < 32 || Buffer.byteLength(secret) > 1024) {
    configError('missing_or_invalid_service_secret');
  }
  if (!owners?.length || owners.length > 20 || !owners.every(owner => UUID.test(owner)) || new Set(owners).size !== owners.length) {
    configError('missing_or_invalid_test_owner_ids');
  }
  // Pin the reviewed test resources separately from the adapter settings. This is
  // a deployment check, not automatic proof that an operator chose a safe branch.
  try {
    const database = new URL(env.NEON_DATABASE_URL || env.DATABASE_URL || '');
    if (!['postgres:', 'postgresql:'].includes(database.protocol) || !database.hostname.endsWith('.neon.tech') ||
        database.hostname !== env.R2_UPLOAD_CONFORMANCE_DATABASE_HOST) {
      configError('missing_or_mismatched_preview_database_host');
    }
  } catch (error) {
    if (error instanceof R2ConformanceConfigError) throw error;
    configError('missing_or_mismatched_preview_database_host');
  }
  if (!env.CLOUDFLARE_R2_BUCKET || env.CLOUDFLARE_R2_BUCKET !== env.R2_UPLOAD_CONFORMANCE_BUCKET) {
    configError('missing_or_mismatched_preview_bucket');
  }
  if (!env.CLOUDFLARE_R2_ACCOUNT_ID || !env.CLOUDFLARE_R2_ACCESS_KEY_ID || !env.CLOUDFLARE_R2_SECRET_ACCESS_KEY) {
    configError('missing_r2_credentials');
  }
  return { epoch, audience: appOrigin, appOrigin, uploadOrigin, secret, owners };
}
export async function requireR2ConformanceActor(request?: Request) {
  const context = r2ConformanceContext();
  if (request) {
    const url = new URL(request.url);
    if (url.origin !== context.appOrigin || request.headers.get('origin') !== context.appOrigin ||
        (request.headers.has('sec-fetch-site') && request.headers.get('sec-fetch-site') !== 'same-origin')) {
      throw new ConformanceError(403, 'invalid_context');
    }
  }
  const { data: session, error } = await auth.getSession();
  if (error || !session?.user || !UUID.test(session.user.id)) throw new ConformanceError(401, 'unauthorized');
  const owner = session.user.id;
  if (!context.owners.includes(owner)) throw new ConformanceError(403, 'invalid_context');
  const rows = await sql`SELECT role FROM public.profiles WHERE id = ${owner}::uuid`;
  if (rows[0]?.role !== 'admin') throw new ConformanceError(403, 'invalid_context');
  return { owner, context };
}

export async function readR2Envelope(request: Request): Promise<{ raw: string; body: Record<string, unknown> }> {
  if (request.headers.get('content-type')?.split(';', 1)[0].trim() !== 'application/json' ||
      (request.headers.get('content-encoding') ?? 'identity') !== 'identity') throw new ConformanceError(415, 'invalid_type');
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^(0|[1-9]\d*)$/.test(declared) || Number(declared) > 16384)) throw new ConformanceError(413, 'too_large');
  if (!request.body) throw new ConformanceError(400, 'invalid_request');
  const reader = request.body.getReader();
  const bytes = new Uint8Array(16384);
  const deadline = Date.now() + 10_000;
  let count = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new ConformanceError(408, 'request_timeout');
      const next = await Promise.race([reader.read(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ConformanceError(408, 'request_timeout')), remaining);
      })]);
      clearTimeout(timer);
      if (next.done) break;
      if (count + next.value.byteLength > bytes.byteLength) throw new ConformanceError(413, 'too_large');
      bytes.set(next.value, count); count += next.value.byteLength;
    }
    if (declared !== null && Number(declared) !== count) throw new ConformanceError(400, 'invalid_request');
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, count));
    const body: unknown = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ConformanceError(400, 'invalid_request');
    return { raw, body: body as Record<string, unknown> };
  } catch (error) {
    if (error instanceof ConformanceError) throw error;
    throw new ConformanceError(400, 'invalid_request');
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch { /* A timed-out read can still be pending. */ }
  }
}
function fields(body: Record<string, unknown>, names: string[]) {
  if (Object.keys(body).length !== names.length || !names.every(name => Object.hasOwn(body, name))) throw new ConformanceError(400, 'invalid_request');
}
function attachment(row: { id: string; filename: string; size: number; content_type: string }) {
  return { id: row.id, filename: row.filename, size: row.size, contentType: row.content_type };
}
export function r2ConformanceResponse(body: unknown, status = 200) { return Response.json(body, { status, headers: noStore }); }
export function r2ConformanceError(error: unknown) {
  if (error instanceof ConformanceError || error instanceof R2UploadError) return r2ConformanceResponse({ error: error.message }, error.status);
  if (error instanceof AttachmentError) return r2ConformanceResponse({ error: 'verification_unavailable' }, error.status);
  // Never log request bodies, token-bearing envelopes, keys, or provider errors.
  return r2ConformanceResponse({ error: 'dependency_unavailable' }, 503);
}
export async function handleR2ConformanceAction(request: Request): Promise<Response> {
  try {
    const { owner, context } = await requireR2ConformanceActor(request);
    const { body } = await readR2Envelope(request);
    if (['reserve', 'authorize'].includes(body.action as string) && process.env.R2_UPLOAD_ISSUANCE_DISABLED === 'true') {
      throw new ConformanceError(429, 'issuance_disabled');
    }
    if (body.action === 'reserve') {
      fields(body, ['action', 'filename', 'contentType', 'size', 'checksum']);
      const row = await reserveR2Upload(owner, { filename: body.filename as string, contentType: body.contentType as string,
        size: body.size as number, checksum: body.checksum as string }, context);
      return r2ConformanceResponse({ attachment: attachment(row) }, 201);
    }
    if (body.action === 'cleanup') {
      fields(body, ['action']);
      const result = await cleanupR2Uploads();
      return r2ConformanceResponse(result, result.failed ? 503 : 200);
    }
    if (body.action === 'audit') {
      fields(body, ['action']);
      const result = await auditR2Markers(context.epoch);
      return r2ConformanceResponse(result, result.failed || result.missing || result.unexpected ? 503 : 200);
    }
    if (body.action === 'health') {
      fields(body, ['action']);
      return r2ConformanceResponse({ health: await getR2UploadHealth(context.epoch) });
    }
    fields(body, ['action', 'id']);
    if (typeof body.id !== 'string' || !UUID.test(body.id)) throw new ConformanceError(400, 'invalid_request');
    if (!['authorize', 'complete', 'cancel', 'status'].includes(body.action as string)) throw new ConformanceError(400, 'invalid_request');
    const contracts = await sql`SELECT id FROM public.mail_r2_uploads
      WHERE id = ${body.id}::uuid AND user_id = ${owner}::uuid
        AND bucket_epoch = ${context.epoch} AND audience = ${context.audience}`;
    if (!contracts.length) throw new ConformanceError(409, 'unavailable');
    if (body.action === 'authorize') {
      const token = randomBytes(32).toString('base64url');
      const row = await issueR2Upload(owner, body.id, createHash('sha256').update(token).digest('hex'));
      if (row.bucket_epoch !== context.epoch) throw new ConformanceError(403, 'invalid_context');
      return r2ConformanceResponse({ upload: { id: row.id, url: `${context.uploadOrigin}/v1/uploads/${row.id}`,
        token, contentType: row.content_type, expiresAt: row.expires_at } });
    }
    if (body.action === 'complete') return r2ConformanceResponse({ attachment: attachment(await completeAttachment(owner, body.id)) });
    if (body.action === 'cancel') {
      await cancelR2Upload(owner, body.id);
      return r2ConformanceResponse({ ok: true });
    }
    if (body.action === 'status') return r2ConformanceResponse({ upload: await getR2UploadStatus(owner, body.id) });
    throw new ConformanceError(400, 'invalid_request');
  } catch (error) { return r2ConformanceError(error); }
}

export async function handleR2ConformanceService(request: Request, kind: 'admit' | 'cleanup'): Promise<Response> {
  try {
    const context = r2ConformanceContext();
    const path = kind === 'admit' ? R2_ADMISSION_PATH : R2_CLEANUP_PATH;
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.origin !== context.appOrigin || url.pathname !== path || url.search ||
        request.headers.has('cookie') || request.headers.has('authorization')) throw new ConformanceError(403, 'invalid_context');
    const { raw, body } = await readR2Envelope(request);
    if (!await verifyR2ServiceRequest({ secret: context.secret, method: 'POST', path,
      body: raw, headers: request.headers, audience: context.audience })) throw new ConformanceError(401, 'unauthorized');
    if (kind === 'cleanup') {
      fields(body, ['version', 'epoch', 'audience']);
      if (body.version !== 1 || body.epoch !== context.epoch || body.audience !== context.audience) throw new ConformanceError(403, 'invalid_context');
      const result = await cleanupR2Uploads();
      // Resume the daily cursor on idle recovery passes. Never compete with a
      // retirement backlog for this invocation's bounded runtime.
      const audit = !result.retired && !result.failed ? await auditR2Markers(context.epoch) : null;
      return r2ConformanceResponse({ ...result, ...(audit ? { audit } : {}) },
        result.failed || (audit && (audit.failed || audit.missing || audit.unexpected)) ? 503 : 200);
    }
    fields(body, ['version', 'uploadId', 'token', 'contentType', 'epoch', 'audience']);
    if (body.version !== 1 || body.epoch !== context.epoch || body.audience !== context.audience) throw new ConformanceError(403, 'invalid_context');
    if (typeof body.uploadId !== 'string' || !UUID.test(body.uploadId) || typeof body.token !== 'string' ||
        !/^[A-Za-z0-9_-]{43}$/.test(body.token) || typeof body.contentType !== 'string' ||
        !/^[a-z\d!#$&^_.+-]+\/[a-z\d!#$&^_.+-]+$/.test(body.contentType)) throw new ConformanceError(400, 'invalid_request');
    const actors = await sql`SELECT u.user_id,p.role FROM public.mail_r2_uploads u
      JOIN public.profiles p ON p.id = u.user_id
      WHERE u.id = ${body.uploadId}::uuid AND u.bucket_epoch = ${context.epoch} AND u.audience = ${context.audience}`;
    if (!actors[0] || actors[0].role !== 'admin' || !context.owners.includes(actors[0].user_id)) {
      throw new ConformanceError(403, 'invalid_context');
    }
    const row = await admitR2Upload(body.uploadId, createHash('sha256').update(body.token).digest('hex'), body.contentType, context);
    return r2ConformanceResponse({ version: 1, uploadId: row.id, admissionId: row.admission_id, key: row.path,
      size: row.size, contentType: row.content_type, checksum: row.checksum, epoch: row.bucket_epoch, audience: context.audience });
  } catch (error) { return r2ConformanceError(error); }
}
