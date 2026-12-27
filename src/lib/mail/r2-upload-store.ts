import 'server-only';
import { sql } from '@/lib/neon/server';

export class R2UploadError extends Error {
  constructor(message = 'dependency_unavailable', public status = 503) { super(message); }
}
export type R2ReservationInput = { filename: string; contentType: string; size: number; checksum: string };
export interface R2UploadRow {
  id: string; path: string; size: number; filename: string; content_type: string; checksum: string;
  storage_method: 'cloudflare'; storage_protocol: 'r2-fenced-v1'; bucket_epoch: string;
  expires_at?: string; admission_id?: string;
}
const errors: Record<string, number> = {
  invalid_metadata: 400, invalid_token: 401, invalid_context: 403, unavailable: 409,
  expired: 410, too_large: 413, invalid_type: 415, capacity: 429, busy: 429, dependency_unavailable: 503,
};
function uuid(value: string) {
  if (typeof value !== 'string' || value.length !== 36 || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) {
    throw new R2UploadError('invalid_metadata', 400);
  }
}
function context(value: { epoch: string; audience: string }) {
  if (!value || ![value.epoch, value.audience].every(v => typeof v === 'string' && !/[\r\n]/.test(v) && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(v))) {
    throw new R2UploadError('invalid_context', 403);
  }
}
function hash(value: string) {
  if (typeof value !== 'string' || value.length !== 64 || !/^[a-f\d]{64}$/i.test(value)) throw new R2UploadError('invalid_token', 401);
  return value.toLowerCase();
}
function contentType(value: string, fallback = true) {
  if (typeof value !== 'string' || value.length > 1000) throw new R2UploadError('invalid_type', 415);
  const normalized = value.split(';', 1)[0].trim().toLowerCase();
  if (/^[a-z\d!#$&^_.+-]+\/[a-z\d!#$&^_.+-]+$/.test(normalized)) return normalized;
  if (!fallback) throw new R2UploadError('invalid_type', 415);
  return 'application/octet-stream';
}
async function run<T>(query: PromiseLike<unknown>): Promise<T> {
  let rows: { result?: unknown }[];
  try { rows = await query as typeof rows; } catch { throw new R2UploadError(); }
  const result = rows?.[0]?.result;
  if (!result || typeof result !== 'object') throw new R2UploadError();
  if ('error' in result) {
    const code = typeof result.error === 'string' && Object.hasOwn(errors, result.error) ? result.error : 'dependency_unavailable';
    throw new R2UploadError(code, errors[code]);
  }
  return result as T;
}
async function record(query: PromiseLike<unknown>): Promise<R2UploadRow> {
  const row = await run<R2UploadRow>(query);
  if (!Number.isSafeInteger(Number(row.size)) || Number(row.size) < 0 ||
      typeof row.id !== 'string' || typeof row.path !== 'string' ||
      row.storage_method !== 'cloudflare' || row.storage_protocol !== 'r2-fenced-v1' ||
      typeof row.bucket_epoch !== 'string' || typeof row.filename !== 'string' ||
      typeof row.content_type !== 'string' || typeof row.checksum !== 'string') throw new R2UploadError();
  try { uuid(row.id); if (row.admission_id !== undefined) uuid(row.admission_id); } catch { throw new R2UploadError(); }
  if (row.path.length !== 55 || !/^outgoing-fenced\/v1\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(row.path)) throw new R2UploadError();
  // Project explicitly: never leak ledger owner, token hash, or lease bookkeeping.
  return { id: row.id, path: row.path, size: Number(row.size), filename: row.filename,
    content_type: row.content_type, checksum: row.checksum, storage_method: row.storage_method,
    storage_protocol: row.storage_protocol, bucket_epoch: row.bucket_epoch,
    ...(row.expires_at !== undefined ? { expires_at: row.expires_at } : {}),
    ...(row.admission_id !== undefined ? { admission_id: row.admission_id } : {}) };
}
export async function reserveR2Upload(owner: string, input: R2ReservationInput, contract: { epoch: string; audience: string }) {
  uuid(owner); context(contract);
  if (!input || typeof input.filename !== 'string' || input.filename.length > 10000 ||
      !Number.isSafeInteger(input.size) || input.size < 0 || typeof input.checksum !== 'string' || input.checksum.length !== 64 || !/^[a-f\d]{64}$/i.test(input.checksum)) {
    throw new R2UploadError('invalid_metadata', 400);
  }
  if (input.size > 4 * 1024 * 1024) throw new R2UploadError('too_large', 413);
  const filename = input.filename.replace(/[\u0000-\u001f\u007f"\\/]/g, '_').trim().slice(0, 200).toWellFormed() || 'attachment';
  const type = contentType(input.contentType);
  return record(sql`SELECT public.mail_r2_reserve(${owner}::uuid,${filename},${type},${input.size}::bigint,${input.checksum.toLowerCase()},${contract.epoch},${contract.audience}) AS result`);
}
export async function issueR2Upload(owner: string, id: string, tokenHash: string) {
  uuid(owner); uuid(id); const digest = hash(tokenHash);
  const row = await record(sql`SELECT public.mail_r2_issue(${owner}::uuid,${id}::uuid,${digest}) AS result`);
  if (typeof row.expires_at !== 'string') throw new R2UploadError();
  return row as R2UploadRow & { expires_at: string };
}
export async function admitR2Upload(id: string, tokenHash: string, type: string, contract: { epoch: string; audience: string }) {
  uuid(id); context(contract); const digest = hash(tokenHash); const normalized = contentType(type, false);
  const row = await record(sql`SELECT public.mail_r2_admit(${id}::uuid,${digest},${normalized},${contract.epoch},${contract.audience}) AS result`);
  if (typeof row.admission_id !== 'string') throw new R2UploadError();
  return row as R2UploadRow & { admission_id: string };
}
export async function claimR2Verification(owner: string, id: string, leaseId: string) {
  uuid(owner); uuid(id); uuid(leaseId);
  return record(sql`SELECT public.mail_r2_claim_verification(${owner}::uuid,${id}::uuid,${leaseId}::uuid) AS result`);
}
export async function finishR2Verification(owner: string, id: string, leaseId: string) {
  uuid(owner); uuid(id); uuid(leaseId);
  return record(sql`SELECT public.mail_r2_finish_verification(${owner}::uuid,${id}::uuid,${leaseId}::uuid) AS result`);
}
export async function releaseR2Verification(owner: string, id: string, leaseId: string): Promise<void> {
  uuid(owner); uuid(id); uuid(leaseId);
  await run(sql`SELECT public.mail_r2_release_verification(${owner}::uuid,${id}::uuid,${leaseId}::uuid) AS result`);
}
export async function cancelR2Upload(owner: string, id: string): Promise<void> {
  uuid(owner); uuid(id);
  await run(sql`SELECT public.mail_r2_cancel(${owner}::uuid,${id}::uuid) AS result`);
}
export async function recoverR2Uploads(): Promise<void> {
  await run(sql`SELECT public.mail_r2_recover() AS result`);
}
export async function listR2Retirements(limit = 100): Promise<{ path: string; bucket_epoch: string }[]> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new R2UploadError('invalid_metadata', 400);
  const result = await run<{ rows: { path: string; bucket_epoch: string }[] }>(sql`SELECT jsonb_build_object('rows',coalesce(jsonb_agg(x),'[]'::jsonb)) AS result FROM (
    SELECT q.path,q.bucket_epoch FROM public.mail_cleanup q
    JOIN public.mail_r2_uploads u ON u.path = q.path AND u.bucket_epoch = q.bucket_epoch
    WHERE q.storage_protocol = 'r2-fenced-v1' AND u.state = 'retiring' AND q.next_attempt_at <= clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM public.mail_attachments a WHERE a.path = q.path)
    ORDER BY q.next_attempt_at,q.path LIMIT ${limit}
  ) x`);
  if (!Array.isArray(result.rows)) throw new R2UploadError();
  return result.rows.map(row => ({ path: row.path, bucket_epoch: row.bucket_epoch }));
}
function retirement(path: string, epoch: string) {
  if (typeof path !== 'string' || path.length !== 55 || !/^outgoing-fenced\/v1\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(path)) throw new R2UploadError('invalid_metadata', 400);
  context({ epoch, audience: 'retirement' });
}
export async function confirmR2Retired(path: string, epoch: string): Promise<void> {
  retirement(path, epoch);
  await run(sql`SELECT public.mail_r2_confirm_retired(${path},${epoch}) AS result`);
}
export async function failR2Retirement(path: string, epoch: string): Promise<void> {
  retirement(path, epoch);
  await run(sql`SELECT public.mail_r2_fail_retirement(${path},${epoch}) AS result`);
}
export type R2MarkerAuditResult = { lastPath?: string; scanned: number; missing: number; unexpected: number; complete: boolean };
export interface R2UploadHealth {
  activeObjects: number; unreferencedBytes: number; pendingRetirements: number; oldestPendingSeconds: number;
  markerSlots: number; confirmedMarkers: number; missingMarkers: number; unexpectedMarkers: number;
  lastAuditCompletedAt: string | null;
}
export async function claimR2MarkerAudit(epoch: string, leaseId: string): Promise<{ paths: string[] } | null> {
  context({ epoch, audience: 'marker-audit' }); uuid(leaseId);
  const result = await run<{ busy?: boolean; paths?: unknown }>(sql`SELECT public.mail_r2_claim_audit(${epoch},${leaseId}::uuid) AS result`);
  if (result.busy === true) return null;
  if (!Array.isArray(result.paths) || result.paths.length > 100) throw new R2UploadError();
  const paths: string[] = [];
  for (const path of result.paths) {
    try { retirement(path, epoch); } catch { throw new R2UploadError(); }
    if (paths.length && paths[paths.length - 1] >= path) throw new R2UploadError();
    paths.push(path);
  }
  return { paths };
}
export async function finishR2MarkerAudit(epoch: string, leaseId: string, result: R2MarkerAuditResult): Promise<void> {
  context({ epoch, audience: 'marker-audit' }); uuid(leaseId);
  if (!result || typeof result !== 'object' || Array.isArray(result) ||
      ![result.scanned, result.missing, result.unexpected].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 100) ||
      result.missing + result.unexpected > result.scanned || typeof result.complete !== 'boolean' ||
      (result.scanned === 0 && result.lastPath !== undefined) || (result.scanned > 0 && result.lastPath === undefined) ||
      (result.complete && result.scanned !== 0)) throw new R2UploadError('invalid_metadata', 400);
  if (result.lastPath !== undefined) retirement(result.lastPath, epoch);
  await run(sql`SELECT public.mail_r2_finish_audit(${epoch},${leaseId}::uuid,${result.lastPath ?? null},${result.scanned}::integer,${result.missing}::integer,${result.unexpected}::integer,${result.complete}) AS result`);
}
export async function getR2UploadHealth(epoch: string): Promise<R2UploadHealth> {
  context({ epoch, audience: 'marker-audit' });
  const row = await run<Record<string, unknown>>(sql`SELECT public.mail_r2_health(${epoch}) AS result`);
  const count = (value: unknown) => {
    if ((typeof value !== 'number' && typeof value !== 'string') || !Number.isSafeInteger(Number(value)) || Number(value) < 0 || value === '') throw new R2UploadError();
    return Number(value);
  };
  if (row.lastAuditCompletedAt !== null && (typeof row.lastAuditCompletedAt !== 'string' || !Number.isFinite(Date.parse(row.lastAuditCompletedAt)))) throw new R2UploadError();
  return { activeObjects: count(row.activeObjects), unreferencedBytes: count(row.unreferencedBytes),
    pendingRetirements: count(row.pendingRetirements), oldestPendingSeconds: count(row.oldestPendingSeconds),
    markerSlots: count(row.markerSlots), confirmedMarkers: count(row.confirmedMarkers),
    missingMarkers: count(row.missingMarkers), unexpectedMarkers: count(row.unexpectedMarkers),
    lastAuditCompletedAt: row.lastAuditCompletedAt };
}
export async function getR2UploadStatus(owner: string, id: string): Promise<{ id: string; state: string; size: number; filename: string }> {
  uuid(owner); uuid(id);
  const row = await run<{ id: string; state: string; size: number; filename: string }>(sql`SELECT coalesce((
    SELECT jsonb_build_object('id',id,'state',state,'size',size,'filename',filename)
    FROM public.mail_r2_uploads WHERE user_id = ${owner}::uuid AND id = ${id}::uuid
  ),jsonb_build_object('error','unavailable')) AS result`);
  return { id: row.id, state: row.state, size: Number(row.size), filename: row.filename };
}
