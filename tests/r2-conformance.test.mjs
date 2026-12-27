import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as nodeCrypto from 'node:crypto';
import ts from 'typescript';

function load(relative, mocks = {}, env = {}) {
  const filename = new URL(`../${relative}`, import.meta.url);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, Buffer, Response, Request, Headers, URL, Uint8Array,
    TextEncoder, TextDecoder, ReadableStream, AbortController, AbortSignal, setTimeout, clearTimeout,
    crypto: nodeCrypto.webcrypto, process: { env },
    require(name) { if (!(name in mocks)) throw new Error(`Unexpected import ${name}`); return mocks[name]; },
  });
  return exports;
}
const owner = '11111111-1111-4111-8111-111111111111';
const id = '44444444-4444-4444-8444-444444444444';
const key = 'outgoing-fenced/v1/55555555-5555-4555-8555-555555555555';
const admission = '66666666-6666-4666-8666-666666666666';
const app = 'https://preview.fisica.cat';
const env = {
  VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_URL: 'mail-preview.vercel.app', VERCEL_DEPLOYMENT_ID: 'dpl_fixture',
  R2_UPLOAD_CONFORMANCE_ENABLED: 'true', R2_UPLOAD_CONFORMANCE_TEST_OWNERS: owner,
  NEON_DATABASE_URL: 'postgresql://fixture:private-db@preview.example.neon.tech/mail',
  R2_UPLOAD_CONFORMANCE_DATABASE_HOST: 'preview.example.neon.tech', R2_UPLOAD_CONFORMANCE_BUCKET: 'mail-preview',
  CLOUDFLARE_R2_BUCKET: 'mail-preview', CLOUDFLARE_R2_ACCOUNT_ID: 'private-account',
  CLOUDFLARE_R2_ACCESS_KEY_ID: 'private-access-key', CLOUDFLARE_R2_SECRET_ACCESS_KEY: 'private-r2-secret',
  CLOUDFLARE_UPLOAD_URL: 'https://preview-upload.example.workers.dev', CLOUDFLARE_UPLOAD_BUCKET_EPOCH: 'preview-v1',
  CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS: app, CLOUDFLARE_UPLOAD_SERVICE_SECRET: 'private-service-secret-'.repeat(3),
};
const service = load('src/lib/mail/r2-service-auth.ts');
class R2UploadError extends Error { constructor(message, status) { super(message); this.status = status; } }
class AttachmentError extends Error { constructor(message, status) { super(message); this.status = status; } }
function harness(overrides = {}, options = {}) {
  const calls = { auth: 0, sql: [], reserve: [], issue: [], admit: [], complete: [], cancel: [], cleanup: 0 };
  let state = 'reserved';
  let tokenHash;
  const row = { id, path: key, size: 3, filename: 'fixture.txt', content_type: 'text/plain', checksum: 'a'.repeat(64),
    storage_method: 'cloudflare', storage_protocol: 'r2-fenced-v1', bucket_epoch: 'preview-v1' };
  const api = load('src/lib/mail/r2-conformance.ts', {
    'server-only': {}, 'node:crypto': nodeCrypto,
    '@/lib/auth/server': { auth: { async getSession() { calls.auth++; return options.unauthenticated ? { data: null } : { data: { user: { id: options.owner ?? owner } } }; } } },
    '@/lib/neon/server': { sql: async (strings, ...values) => {
      calls.sql.push({ query: strings.join('?'), values });
      if (options.dbFailure) throw new Error('private database connection string');
      if (strings.join('').includes('SELECT u.user_id')) return [{ user_id: owner, role: options.role ?? 'admin' }];
      return strings.join('').includes('SELECT role') ? [{ role: options.role ?? 'admin' }] : options.foreign ? [] : [{ id }];
    } },
    '@/lib/mail/attachments': { AttachmentError,
      async completeAttachment(...args) { calls.complete.push(args); return row; },
      async cleanupR2Uploads() { calls.cleanup++; return { retired: 1, failed: 0 }; },
    },
    '@/lib/mail/r2-service-auth': service,
    '@/lib/mail/r2-marker-audit': { async auditR2Markers() { return { scanned: 0, missing: 0, unexpected: 0, failed: 0, busy: true }; } },
    '@/lib/mail/r2-upload-store': { R2UploadError,
      async reserveR2Upload(...args) { calls.reserve.push(args); return row; },
      async issueR2Upload(...args) {
        calls.issue.push(args);
        if (state !== 'reserved') throw new R2UploadError('unavailable', 409);
        state = 'issued'; tokenHash = args[2]; return { ...row, expires_at: new Date(Date.now() + 300000).toISOString() };
      },
      async admitR2Upload(...args) {
        calls.admit.push(args);
        if (args[1] !== tokenHash) throw new R2UploadError('invalid_token', 401);
        if (state !== 'issued') throw new R2UploadError('unavailable', 409);
        state = 'admitted'; return { ...row, admission_id: admission };
      },
      async cancelR2Upload(...args) { calls.cancel.push(args); },
      async getR2UploadStatus() { return { id, state, size: row.size, filename: row.filename }; },
      async getR2UploadHealth() { return { activeObjects: 1, pendingRetirements: 0, missingMarkers: 0 }; },
    },
  }, { ...env, ...overrides });
  const request = (body, headers = {}) => new Request(`${app}/api/internal/r2-conformance`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: app, ...headers }, body: JSON.stringify(body),
  });
  return { api, calls, request };
}

for (const overrides of [
  { VERCEL_ENV: 'production' }, { VERCEL_ENV: 'production', R2_UPLOAD_CONFORMANCE_ENABLED: 'false' },
  { VERCEL: undefined }, { VERCEL_ENV: 'development' }, { VERCEL_DEPLOYMENT_ID: undefined },
  { R2_UPLOAD_CONFORMANCE_ENABLED: undefined }, { STORAGE_METHOD: 'cloudflare' },
  { CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS: '*' }, { CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS: 'https://mail-preview.vercel.app' },
  { CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS: `${app},https://second-preview.fisica.cat` },
  { CLOUDFLARE_UPLOAD_URL: 'https://worker.example.test/path' },
  { R2_UPLOAD_CONFORMANCE_DATABASE_HOST: 'production.example.neon.tech' }, { R2_UPLOAD_CONFORMANCE_BUCKET: 'production' },
]) {
  test(`conformance denies unsafe deployment/resource configuration ${JSON.stringify(Object.keys(overrides))} before auth/DB`, async () => {
    const h = harness(overrides);
    const response = await h.api.handleR2ConformanceAction(h.request({ action: 'cleanup' }));
    assert.equal(response.status, 404);
    assert.equal(h.calls.auth, 0);
    assert.equal(h.calls.sql.length, 0);
    assert.equal(h.calls.cleanup, 0);
  });
}


test('canonical Preview alias is independent of deployment URL but rejects non-alias request origins', async () => {
  const h = harness({ VERCEL_URL: 'another-deployment.vercel.app' });
  const response = await h.api.handleR2ConformanceAction(h.request({ action: 'cleanup' }));
  assert.equal(response.status, 200);
  assert.equal(h.calls.cleanup, 1);
  assert.equal(h.api.r2ConformanceContext().appOrigin, app);
  const directDeployment = new Request('https://another-deployment.vercel.app/api/internal/r2-conformance', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://another-deployment.vercel.app' },
    body: JSON.stringify({ action: 'cleanup' }),
  });
  assert.equal((await h.api.handleR2ConformanceAction(directDeployment)).status, 403);
  assert.equal(h.calls.cleanup, 1);
});

test('conformance requires same-origin synthetic admin session', async () => {
  for (const [options, headers, expected] of [
    [{}, { origin: 'https://evil.example.test' }, 403],
    [{}, { 'sec-fetch-site': 'cross-site' }, 403],
    [{ unauthenticated: true }, {}, 401], [{ role: 'user' }, {}, 403],
    [{ owner: '99999999-9999-4999-8999-999999999999' }, {}, 403],
  ]) {
    const h = harness({}, options);
    assert.equal((await h.api.handleR2ConformanceAction(h.request({ action: 'cleanup' }, headers))).status, expected);
    assert.equal(h.calls.cleanup, 0);
  }
});

test('conformance reserve returns no key/provider/secret and rejects storage overrides', async () => {
  const h = harness();
  const body = { action: 'reserve', filename: 'fixture.txt', contentType: 'text/plain', size: 3, checksum: 'a'.repeat(64) };
  const response = await h.api.handleR2ConformanceAction(h.request(body));
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { attachment: { id, filename: 'fixture.txt', size: 3, contentType: 'text/plain' } });
  assert.equal(h.calls.reserve[0][0], owner);
  assert.equal(h.calls.reserve[0][2].epoch, 'preview-v1');
  for (const extra of [{ key }, { provider: 'cloudflare' }, { maxBytes: 20971520 }]) {
    assert.equal((await h.api.handleR2ConformanceAction(h.request({ ...body, ...extra }))).status, 400);
  }
  assert.equal(h.calls.reserve.length, 1);
});

test('owner/context lookup precedes token issuance and completion', async () => {
  const h = harness({}, { foreign: true });
  for (const action of ['authorize', 'complete', 'cancel', 'status']) {
    assert.equal((await h.api.handleR2ConformanceAction(h.request({ action, id }))).status, 409);
  }
  assert.equal(h.calls.issue.length, 0);
  assert.equal(h.calls.complete.length, 0);
  assert.equal(h.calls.cancel.length, 0);
});

test('one token is hashed server-side and only one signed Worker admission can receive a write grant', async () => {
  const h = harness();
  const issued = await h.api.handleR2ConformanceAction(h.request({ action: 'authorize', id }));
  assert.equal(issued.status, 200);
  const { upload } = await issued.json();
  assert.match(upload.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(upload.url, `${env.CLOUDFLARE_UPLOAD_URL}/v1/uploads/${id}`);
  assert.equal(h.calls.issue[0][2], nodeCrypto.createHash('sha256').update(upload.token).digest('hex'));
  assert.equal(JSON.stringify(upload).includes(key), false);
  const body = JSON.stringify({ version: 1, uploadId: id, token: upload.token, contentType: 'text/plain', epoch: 'preview-v1', audience: app });
  const headers = await service.signR2ServiceRequest({ secret: env.CLOUDFLARE_UPLOAD_SERVICE_SECRET,
    method: 'POST', path: service.R2_ADMISSION_PATH, body, audience: app });
  headers.set('content-type', 'application/json');
  const request = () => new Request(app + service.R2_ADMISSION_PATH, { method: 'POST', headers, body });
  const admitted = await h.api.handleR2ConformanceService(request(), 'admit');
  assert.equal(admitted.status, 200);
  assert.deepEqual(await admitted.json(), { version: 1, uploadId: id, admissionId: admission, key, size: 3,
    contentType: 'text/plain', checksum: 'a'.repeat(64), epoch: 'preview-v1', audience: app });
  assert.equal((await h.api.handleR2ConformanceService(request(), 'admit')).status, 409);
  assert.equal((await h.api.handleR2ConformanceAction(h.request({ action: 'authorize', id }))).status, 409);
  assert.equal(h.calls.auth, 2, 'Service admission does not accept browser session authentication');
});

test('admission rejects browser authentication and forged service signatures before store calls', async () => {
  for (const headers of [{}, { cookie: 'session=private-cookie' }, { authorization: 'Bearer private-token' }, { 'x-r2-signature': 'a'.repeat(64) }]) {
    const h = harness();
    const response = await h.api.handleR2ConformanceService(new Request(app + service.R2_ADMISSION_PATH, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ token: 'secret' }),
    }), 'admit');
    assert.ok([401, 403].includes(response.status));
    assert.equal(h.calls.admit.length, 0);
    assert.equal(h.calls.auth, 0);
  }
});

test('signed cleanup is fixed-context, service-only, and does not authorize uploads', async () => {
  const h = harness();
  const body = JSON.stringify({ version: 1, epoch: 'preview-v1', audience: app });
  const headers = await service.signR2ServiceRequest({ secret: env.CLOUDFLARE_UPLOAD_SERVICE_SECRET,
    method: 'POST', path: service.R2_CLEANUP_PATH, body, audience: app });
  headers.set('content-type', 'application/json');
  const response = await h.api.handleR2ConformanceService(new Request(app + service.R2_CLEANUP_PATH, { method: 'POST', headers, body }), 'cleanup');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { retired: 1, failed: 0 });
  assert.equal(h.calls.cleanup, 1);
  assert.equal(h.calls.auth, 0);
  assert.equal(h.calls.admit.length, 0);
});

test('admission rechecks current synthetic-owner admin eligibility after token issuance', async () => {
  const options = {};
  const h = harness({}, options);
  const { upload } = await (await h.api.handleR2ConformanceAction(h.request({ action: 'authorize', id }))).json();
  options.role = 'user';
  const body = JSON.stringify({ version: 1, uploadId: id, token: upload.token, contentType: 'text/plain', epoch: 'preview-v1', audience: app });
  const headers = await service.signR2ServiceRequest({ secret: env.CLOUDFLARE_UPLOAD_SERVICE_SECRET,
    method: 'POST', path: service.R2_ADMISSION_PATH, body, audience: app });
  headers.set('content-type', 'application/json');
  assert.equal((await h.api.handleR2ConformanceService(new Request(app + service.R2_ADMISSION_PATH, { method: 'POST', headers, body }), 'admit')).status, 403);
  assert.equal(h.calls.admit.length, 0);
});

test('issuance kill switch blocks only new work, not cleanup, verification, or health', async () => {
  const h = harness({ R2_UPLOAD_ISSUANCE_DISABLED: 'true' });
  assert.equal((await h.api.handleR2ConformanceAction(h.request({ action: 'authorize', id }))).status, 429);
  assert.equal((await h.api.handleR2ConformanceAction(h.request({ action: 'complete', id }))).status, 200);
  assert.equal((await h.api.handleR2ConformanceAction(h.request({ action: 'cleanup' }))).status, 200);
  const response = await h.api.handleR2ConformanceAction(h.request({ action: 'health' }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { health: { activeObjects: 1, pendingRetirements: 0, missingMarkers: 0 } });
  assert.equal(h.calls.issue.length, 0);
});

test('bounded JSON rejects malformed, oversized, unknown action and unexpected fields', async () => {
  const h = harness();
  for (const body of ['{', '[]', JSON.stringify({ action: 'cleanup', extra: true }), JSON.stringify({ action: 'bad', id }), ' '.repeat(16385)]) {
    const response = await h.api.handleR2ConformanceAction(new Request(`${app}/api/internal/r2-conformance`, {
      method: 'POST', headers: { origin: app, 'content-type': 'application/json' }, body,
    }));
    assert.ok([400, 413].includes(response.status));
  }
  assert.equal(h.calls.cleanup, 0);
});

test('dependency failures redact credentials and private provider messages', async () => {
  const h = harness({}, { dbFailure: true });
  const response = await h.api.handleR2ConformanceAction(h.request({ action: 'cleanup' }));
  assert.equal(response.status, 503);
  assert.equal(await response.text(), '{"error":"dependency_unavailable"}');
});

test('build preflight rejects any Production conformance flag before enabling routes', () => {
  const mocks = { 'next-intl/plugin': { default: () => value => value } };
  for (const flag of ['true', 'false']) {
    assert.throws(() => load('next.config.ts', mocks, { VERCEL_ENV: 'production', R2_UPLOAD_CONFORMANCE_ENABLED: flag }), /forbidden/);
  }
  assert.doesNotThrow(() => load('next.config.ts', mocks, { VERCEL_ENV: 'preview', R2_UPLOAD_CONFORMANCE_ENABLED: 'true' }));
});

test('production conformance flag is invalid even when set to false; Blob default remains unchanged', () => {
  for (const flag of ['true', 'false']) {
    const api = load('src/lib/mail/attachment-policy.ts', { 'server-only': {},
      '@/lib/email-attachments': { DEFAULT_EMAIL_ATTACHMENT_BYTES: 4194304 },
    }, { VERCEL_ENV: 'production', R2_UPLOAD_CONFORMANCE_ENABLED: flag });
    assert.match(api.storageConfiguration().error, /forbidden/);
    assert.throws(() => api.getEmailAttachmentPolicy(), /forbidden/);
  }
  const api = load('src/lib/mail/attachment-policy.ts', { 'server-only': {},
    '@/lib/email-attachments': { DEFAULT_EMAIL_ATTACHMENT_BYTES: 4194304 },
  });
  assert.equal(api.getEmailAttachmentPolicy().storageMethod, 'vercel-blob');
});
