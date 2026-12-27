import { R2_ADMISSION_PATH, R2_CLEANUP_PATH, signR2ServiceRequest } from '../../../src/lib/mail/r2-service-auth';

export interface UploadBucket {
  put(key: string, body: ReadableStream<Uint8Array> | ArrayBuffer, options: {
    onlyIf: Headers; sha256: string; httpMetadata: { contentType: string };
  }): Promise<object | null>;
}
export interface UploadEnv {
  UPLOAD_BUCKET: UploadBucket;
  UPLOAD_APP_ORIGIN: string;
  CLOUDFLARE_UPLOAD_SERVICE_SECRET: string;
  CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS: string;
  CLOUDFLARE_UPLOAD_BUCKET_EPOCH: string;
  UPLOAD_AUDIENCE: string;
  ENVIRONMENT: string;
  VERCEL_AUTOMATION_BYPASS_SECRET?: string;
}
interface FixedStream { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> }
// Module-local declaration, not an ambient Cloudflare global/type package.
declare const FixedLengthStream: { new(length: number): FixedStream };
export interface UploadDependencies {
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  createFixedLengthStream: (length: number) => FixedStream;
  setTimeout: (callback: () => void, milliseconds: number) => unknown;
  clearTimeout: (timer: unknown) => void;
}
interface Grant {
  version: 1; uploadId: string; admissionId: string; key: string; size: number;
  contentType: string; checksum: string; epoch: string; audience: string;
}
const MAX_BYTES = 4 * 1024 * 1024;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const uuid = (value: unknown): value is string => typeof value === 'string' && value.length === 36 && new RegExp(`^${UUID}$`).test(value);
const validType = (value: string) => value.length <= 1000 && !/\s/.test(value) && /^[a-z\d!#$&^_.+-]+\/[a-z\d!#$&^_.+-]+$/.test(value);
const codes: Record<number, string> = { 401: 'invalid_token', 403: 'invalid_context', 409: 'unavailable',
  410: 'expired', 413: 'invalid_length', 415: 'invalid_type', 422: 'invalid_digest', 429: 'capacity', 503: 'dependency_unavailable' };
class UploadError extends Error {
  constructor(readonly status: number) { super(codes[status] ?? codes[503]); }
}
function httpsOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 200) return false;
  try { const url = new URL(value); return url.protocol === 'https:' && url.origin === value; } catch { return false; }
}
function allowedOrigins(env: UploadEnv): string[] {
  const value = env.CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS;
  if (typeof value !== 'string' || value.length > 4096) throw new UploadError(503);
  const origins = value.split(',').map(item => item.trim());
  if (!origins.length || origins.length > 16 || !origins.every(httpsOrigin) || new Set(origins).size !== origins.length) throw new UploadError(503);
  return origins;
}
function validateEnv(env: UploadEnv): void {
  if (env.VERCEL_AUTOMATION_BYPASS_SECRET !== undefined &&
      (typeof env.VERCEL_AUTOMATION_BYPASS_SECRET !== 'string' || !env.VERCEL_AUTOMATION_BYPASS_SECRET ||
       env.VERCEL_AUTOMATION_BYPASS_SECRET.length > 4096 || /[\r\n]/.test(env.VERCEL_AUTOMATION_BYPASS_SECRET))) throw new UploadError(503);
  if (env.ENVIRONMENT !== 'preview' || !httpsOrigin(env.UPLOAD_APP_ORIGIN) || !httpsOrigin(env.UPLOAD_AUDIENCE) ||
      typeof env.CLOUDFLARE_UPLOAD_SERVICE_SECRET !== 'string' || new TextEncoder().encode(env.CLOUDFLARE_UPLOAD_SERVICE_SECRET).length < 32 ||
      typeof env.CLOUDFLARE_UPLOAD_BUCKET_EPOCH !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(env.CLOUDFLARE_UPLOAD_BUCKET_EPOCH) ||
      /\s/.test(env.CLOUDFLARE_UPLOAD_BUCKET_EPOCH) || typeof env.UPLOAD_BUCKET?.put !== 'function') throw new UploadError(503);
}

/** Races all work against cancellation; cleanup is deliberately not awaited (a provider may never settle). */
class Scope {
  readonly controller = new AbortController();
  private readonly failure: Promise<never>;
  private reject!: (error: UploadError) => void;
  private error?: UploadError;
  private readonly cleanups: (() => void)[] = [];
  private readonly timer: unknown;
  private readonly onAbort = () => this.fail(new UploadError(403));
  constructor(private readonly deps: UploadDependencies, private readonly signal: AbortSignal, milliseconds: number) {
    this.failure = new Promise<never>((_, reject) => { this.reject = reject; });
    void this.failure.catch(() => {});
    this.timer = deps.setTimeout(() => this.fail(new UploadError(503)), milliseconds);
    signal.addEventListener('abort', this.onAbort, { once: true });
    if (signal.aborted) this.onAbort();
  }
  add(cleanup: () => void): void { if (this.error) cleanup(); else this.cleanups.push(cleanup); }
  fail(error: UploadError): void {
    if (this.error) return;
    this.error = error;
    this.reject(error);
    this.controller.abort();
    for (const cleanup of this.cleanups) { try { cleanup(); } catch { /* Best effort; no sensitive diagnostics. */ } }
  }
  check(): void { if (this.error) throw this.error; }
  wait<T>(work: Promise<T>): Promise<T> { return Promise.race([work, this.failure]); }
  async read(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<ReadableStreamReadResult<Uint8Array>> {
    const timer = this.deps.setTimeout(() => this.fail(new UploadError(503)), 10000);
    try { return await this.wait(reader.read()); } finally { this.deps.clearTimeout(timer); }
  }
  close(): void { this.deps.clearTimeout(this.timer); this.signal.removeEventListener('abort', this.onAbort); }
}
function cancel(reader: ReadableStreamDefaultReader<Uint8Array>): void { void reader.cancel().catch(() => {}); }
function discard(body: ReadableStream<Uint8Array> | null): void { if (body && !body.locked) void body.cancel().catch(() => {}); }

async function readGrant(response: Response, scope: Scope): Promise<unknown> {
  const length = response.headers.get('content-length');
  if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0].trim() !== 'application/json' ||
      (length !== null && (!/^(0|[1-9][0-9]*)$/.test(length) || Number(length) > 16384)) || !response.body) {
    discard(response.body); throw new UploadError(503);
  }
  const reader = response.body.getReader();
  scope.add(() => cancel(reader));
  const bytes = new Uint8Array(16384);
  let count = 0;
  try {
    while (true) {
      const next = await scope.wait(reader.read());
      if (next.done) break;
      if (!(next.value instanceof Uint8Array) || count + next.value.byteLength > bytes.length) throw new UploadError(503);
      bytes.set(next.value, count); count += next.value.byteLength;
    }
    if (length !== null && Number(length) !== count) throw new UploadError(503);
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, count)));
  } finally { cancel(reader); }
}
function validateGrant(value: unknown, uploadId: string, contentType: string, env: UploadEnv): Grant {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UploadError(503);
  const g = value as Grant;
  const fields = ['version', 'uploadId', 'admissionId', 'key', 'size', 'contentType', 'checksum', 'epoch', 'audience'];
  if (Object.keys(g).length !== fields.length || !fields.every(field => Object.hasOwn(g, field)) ||
      g.version !== 1 || g.uploadId !== uploadId || !uuid(g.uploadId) || !uuid(g.admissionId) ||
      typeof g.key !== 'string' || g.key.length !== 55 || !g.key.startsWith('outgoing-fenced/v1/') || !uuid(g.key.slice(19)) ||
      !Number.isSafeInteger(g.size) || g.size < 0 || g.size > MAX_BYTES || g.contentType !== contentType ||
      typeof g.checksum !== 'string' || g.checksum.length !== 64 || !/^[a-f0-9]{64}$/.test(g.checksum) ||
      g.epoch !== env.CLOUDFLARE_UPLOAD_BUCKET_EPOCH || g.audience !== env.UPLOAD_AUDIENCE) throw new UploadError(503);
  return g;
}
async function admit(request: Request, env: UploadEnv, deps: UploadDependencies, body: string): Promise<unknown> {
  const scope = new Scope(deps, request.signal, 10000);
  try {
    const headers = await scope.wait(signR2ServiceRequest({ secret: env.CLOUDFLARE_UPLOAD_SERVICE_SECRET,
      method: 'POST', path: R2_ADMISSION_PATH, body, audience: env.UPLOAD_AUDIENCE }));
    headers.set('content-type', 'application/json');
    if (env.VERCEL_AUTOMATION_BYPASS_SECRET) headers.set('x-vercel-protection-bypass', env.VERCEL_AUTOMATION_BYPASS_SECRET);
    scope.check();
    const pendingResponse = deps.fetch(env.UPLOAD_APP_ORIGIN + R2_ADMISSION_PATH,
      { method: 'POST', headers, body, redirect: 'error', signal: scope.controller.signal, credentials: 'omit' }).then(response => {
      if (scope.controller.signal.aborted) discard(response.body);
      return response;
    });
    const response = await scope.wait(pendingResponse);
    if (response.status !== 200) {
      discard(response.body);
      throw new UploadError([401, 403, 409, 410, 413, 415, 422, 429].includes(response.status) ? response.status : 503);
    }
    return await readGrant(response, scope);
  } catch (error) {
    const failure = error instanceof UploadError ? error : new UploadError(503);
    scope.fail(failure); throw failure;
  } finally { scope.close(); }
}

async function write(request: Request, grant: Grant, env: UploadEnv, deps: UploadDependencies, scope: Scope): Promise<void> {
  scope.check();
  const reader = (request.body ?? new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } })).getReader();
  scope.add(() => cancel(reader));
  const options = { onlyIf: new Headers({ 'If-None-Match': '*' }), sha256: grant.checksum,
    httpMetadata: { contentType: grant.contentType } };
  const put = async (body: ReadableStream<Uint8Array> | ArrayBuffer) => {
    scope.check();
    // Exactly one attempt. Unknown provider errors (including message text) are not classified as digest failures.
    const result = await scope.wait(env.UPLOAD_BUCKET.put(grant.key, body, options));
    if (result === null) throw new UploadError(409);
    if (!result || typeof result !== 'object') throw new UploadError(503);
  };
  try {
    if (grant.size === 0) {
      if (!(await scope.read(reader)).done) throw new UploadError(413);
      await put(new ArrayBuffer(0));
      return;
    }
    const stream = deps.createFixedLengthStream(grant.size);
    const writer = stream.writable.getWriter();
    scope.add(() => { discard(stream.readable); void writer.abort().catch(() => {}); });
    const pump = async () => {
      let count = 0;
      let finalByte: Uint8Array<ArrayBuffer> | undefined;
      while (true) {
        const next = await scope.read(reader);
        if (next.done) break;
        if (!(next.value instanceof Uint8Array)) throw new UploadError(413);
        const chunk = next.value;
        count += chunk.byteLength;
        if (count > grant.size) throw new UploadError(413);
        const prefix = count === grant.size ? chunk.byteLength - 1 : chunk.byteLength;
        if (prefix > 0) await scope.wait(writer.write(chunk.subarray(0, prefix)));
        if (count === grant.size && chunk.byteLength > 0) finalByte = new Uint8Array([chunk[chunk.byteLength - 1]]);
      }
      if (count !== grant.size || !finalByte) throw new UploadError(413);
      await scope.wait(writer.write(finalByte));
      await scope.wait(writer.close());
    };
    // Each branch immediately cancels its peer on failure; Promise.all observes both rejections.
    const guarded = async (work: () => Promise<void>) => {
      try { await work(); } catch (error) {
        const failure = error instanceof UploadError ? error : new UploadError(503);
        scope.fail(failure); throw failure;
      }
    };
    await Promise.all([guarded(pump), guarded(() => put(stream.readable))]);
  } catch (error) {
    const failure = error instanceof UploadError ? error : new UploadError(503);
    scope.fail(failure); throw failure;
  } finally { cancel(reader); }
}

/** Hooks are trusted construction-time dependencies, never request/env-controlled factories. */
export function createUploadWorker(overrides: Partial<UploadDependencies> = {}) {
  const deps: UploadDependencies = {
    fetch: (input, init) => fetch(input, init),
    createFixedLengthStream: length => new FixedLengthStream(length),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
    ...overrides,
  };
  return {
    async scheduled(_controller: unknown, env: UploadEnv): Promise<void> {
      let scope: Scope | undefined;
      try {
        allowedOrigins(env);
        validateEnv(env);
        scope = new Scope(deps, new AbortController().signal, 55000);
        const body = JSON.stringify({ version: 1, epoch: env.CLOUDFLARE_UPLOAD_BUCKET_EPOCH, audience: env.UPLOAD_AUDIENCE });
        const headers = await scope.wait(signR2ServiceRequest({ secret: env.CLOUDFLARE_UPLOAD_SERVICE_SECRET,
          method: 'POST', path: R2_CLEANUP_PATH, body, audience: env.UPLOAD_AUDIENCE }));
        headers.set('content-type', 'application/json');
        if (env.VERCEL_AUTOMATION_BYPASS_SECRET) headers.set('x-vercel-protection-bypass', env.VERCEL_AUTOMATION_BYPASS_SECRET);
        scope.check();
        const pendingResponse = deps.fetch(env.UPLOAD_APP_ORIGIN + R2_CLEANUP_PATH,
          { method: 'POST', headers, body, redirect: 'error', credentials: 'omit', signal: scope.controller.signal }).then(response => {
          // No response payload is needed, including if fetch resolves after the deadline.
          discard(response.body);
          return response;
        });
        const response = await scope.wait(pendingResponse);
        if (!response.ok) throw new UploadError(503);
      } catch {
        scope?.fail(new UploadError(503));
        throw new Error('r2_cleanup_unavailable');
      } finally { scope?.close(); }
    },
    async fetch(request: Request, env: UploadEnv): Promise<Response> {
      let origin: string | null = null;
      let total: Scope | undefined;
      const respond = (status: number): Response => {
        const headers = new Headers({ 'Vary': 'Origin', 'Cache-Control': 'no-store' });
        if (origin) headers.set('Access-Control-Allow-Origin', origin);
        if (status === 204) {
          headers.set('Access-Control-Allow-Methods', 'PUT, OPTIONS');
          headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
          headers.set('Access-Control-Max-Age', '300');
          return new Response(null, { status, headers });
        }
        headers.set('Content-Type', 'application/json');
        return new Response(JSON.stringify(status === 200 ? { version: 1, ok: true } : { error: codes[status] ?? codes[503] }), { status, headers });
      };
      try {
        const origins = allowedOrigins(env);
        const suppliedOrigin = request.headers.get('origin');
        if (suppliedOrigin !== null && origins.includes(suppliedOrigin)) origin = suppliedOrigin;
        validateEnv(env);
        if (!origin) throw new UploadError(403);
        const url = new URL(request.url);
        const match = new RegExp(`^/v1/uploads/(${UUID})$`).exec(url.pathname);
        if (!match || url.href !== url.origin + url.pathname || !uuid(match[1])) throw new UploadError(403);
        if (request.method === 'OPTIONS') {
          const requested = request.headers.get('access-control-request-headers');
          const headers = requested?.toLowerCase().split(',').map(item => item.trim()) ?? [];
          if (request.headers.get('access-control-request-method') !== 'PUT' || !headers.length || headers.length > 2 ||
              new Set(headers).size !== headers.length || !headers.every(header => ['authorization', 'content-type'].includes(header)) ||
              request.headers.has('authorization') || request.headers.has('cookie') || request.body !== null ||
              request.headers.has('access-control-request-private-network')) throw new UploadError(403);
          return respond(204);
        }
        if (request.method !== 'PUT' || request.headers.has('access-control-request-method') ||
            request.headers.has('access-control-request-headers') || ['cookie', 'content-range', 'range', 'if-match', 'if-none-match',
              'if-modified-since', 'if-unmodified-since', 'digest', 'content-md5', 'x-amz-checksum-sha256'].some(name => request.headers.has(name))) throw new UploadError(403);
        const token = request.headers.get('authorization');
        if (!token || token.length !== 50 || !/^Bearer [A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(token)) throw new UploadError(401);
        const contentType = request.headers.get('content-type') ?? '';
        const encoding = request.headers.get('content-encoding');
        if (!validType(contentType) || (encoding !== null && encoding !== 'identity')) throw new UploadError(415);
        const length = request.headers.get('content-length');
        if (length !== null && (!/^(0|[1-9][0-9]*)$/.test(length) || !Number.isSafeInteger(Number(length)) || Number(length) > MAX_BYTES)) throw new UploadError(413);
        if (request.signal.aborted) throw new UploadError(403);
        // Start conservatively at admission dispatch, so parsing/service latency cannot extend the write deadline.
        total = new Scope(deps, request.signal, 60000);
        const body = JSON.stringify({ version: 1, uploadId: match[1], token: token.slice(7), contentType,
          epoch: env.CLOUDFLARE_UPLOAD_BUCKET_EPOCH, audience: env.UPLOAD_AUDIENCE });
        const value = await total.wait(admit(request, env, deps, body));
        const grant = validateGrant(value, match[1], contentType, env);
        if (length !== null && Number(length) !== grant.size) throw new UploadError(413);
        await write(request, grant, env, deps, total);
        return respond(200);
      } catch (error) {
        total?.fail(error instanceof UploadError ? error : new UploadError(503));
        discard(request.body);
        return respond(error instanceof UploadError ? error.status : 503);
      } finally { total?.close(); }
    },
  };
}
export default createUploadWorker();
