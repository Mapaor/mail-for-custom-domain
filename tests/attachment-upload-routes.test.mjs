import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as crypto from 'node:crypto';
import ts from 'typescript';

function load(path, mocks, env = {}) {
  const filename = fileURLToPath(new URL(`../${path}`, import.meta.url));
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename,
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, Buffer, Response, Request, ReadableStream, AbortSignal, AbortController, setTimeout, clearTimeout, process: { env }, console: { error() {} },
    require(name) { if (!(name in mocks)) throw new Error(`Unexpected import: ${name}`); return mocks[name]; },
  }, { filename });
  return exports;
}

const owner = '11111111-1111-4111-8111-111111111111';
const other = '99999999-9999-4999-8999-999999999999';
const id = '44444444-4444-4444-8444-444444444444';
const bytes = Buffer.from('private fixture');
const checksum = crypto.createHash('sha256').update(bytes).digest('hex');
const cloudflare = {
  STORAGE_METHOD: 'cloudflare', CLOUDFLARE_R2_ACCOUNT_ID: 'server-account', CLOUDFLARE_R2_BUCKET: 'private-bucket',
  CLOUDFLARE_R2_ACCESS_KEY_ID: 'server-key', CLOUDFLARE_R2_SECRET_ACCESS_KEY: 'server-secret',
  CLOUDFLARE_INGRESS_URL: 'https://worker.example.test', CLOUDFLARE_INGRESS_SHARED_SECRET: 'server-ingress-secret',
};

function harness({ env = {}, authenticated = true, sessionOwner = owner, provider = 'vercel-blob', state = 'staged' } = {}) {
  const calls = { transactions: [], reads: [], tokens: [], auth: 0 };
  const row = { id, user_id: owner, path: `mail/${owner}/${id}`, storage_method: provider, state,
    filename: 'fixture.txt', size: bytes.length, content_type: 'text/plain', checksum, content_id: null, disposition: 'attachment' };
  const policy = load('src/lib/mail/attachment-policy.ts', {
    'server-only': {}, '@/lib/email-attachments': { DEFAULT_EMAIL_ATTACHMENT_BYTES: 4 * 1024 * 1024 },
  }, env);
  const sql = (strings, ...values) => ({ query: strings.join('?').replace(/\s+/g, ' '), values });
  sql.transaction = async statements => {
    calls.transactions.push(statements);
    assert.match(statements[0].query, /mail_lock/);
    const mutation = statements[1];
    if (!mutation.values.includes(owner)) return [[], []];
    if (mutation.query.includes("SET state = 'ready'")) row.state = 'ready';
    return [[], [{ ...row }]];
  };
  const attachments = load('src/lib/mail/attachments.ts', {
    'server-only': {}, 'node:crypto': crypto, '@/lib/neon/server': { sql },
    '@/lib/email-attachments': { MAX_EMAIL_ATTACHMENT_COUNT: 10 },
    '@/lib/mail/attachment-policy': policy,
    '@/lib/mail/attachment-storage': { attachmentStorage: async method => ({
      read: async path => {
        calls.reads.push({ method, path });
        return { size: bytes.length, contentType: 'text/plain', stream: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }) };
      },
    }) },
  }, env);
  const mocks = {
    '@/lib/auth/server': { auth: { getSession: async () => { calls.auth++; return { data: authenticated ? { user: { id: sessionOwner } } : null }; } } },
    '@/lib/mail/attachments': attachments,
    '@/lib/mail/attachment-policy': policy,
    '@vercel/blob/client': { handleUpload: async ({ body, onBeforeGenerateToken }) => {
      // Only the SDK boundary is mocked; real owner/path/provider/policy checks run.
      // This does not test the SDK's signed completion-callback authentication.
      assert.equal(body.type, 'blob.generate-client-token');
      const options = await onBeforeGenerateToken(body.payload.pathname, body.payload.clientPayload);
      calls.tokens.push(options);
      return { clientToken: 'mock-private-blob-token' };
    } },
  };
  const upload = load('src/app/api/mail/attachments/upload/route.ts', mocks, env);
  const reserve = load('src/app/api/mail/attachments/route.ts', mocks, env);
  const complete = load('src/app/api/mail/attachments/[id]/complete/route.ts', mocks, env);
  const request = body => new Request('https://mail.example.test/api/mail/attachments/upload', { method: 'POST', body: JSON.stringify(body) });
  return {
    calls, row,
    upload: (pathname = row.path, attachmentId = id) => upload.POST(request({ type: 'blob.generate-client-token', payload: { pathname, clientPayload: JSON.stringify({ id: attachmentId }) } })),
    reserve: () => reserve.POST(request({ filename: 'fixture.txt', contentType: 'text/plain', size: bytes.length, checksum })),
    complete: () => complete.POST(request({}), { params: Promise.resolve({ id }) }),
  };
}

test('Blob upload route retains exact reservation constraints and a five-minute create-only token', async () => {
  const h = harness();
  const before = Date.now();
  const response = await h.upload();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(h.calls.tokens.length, 1);
  const token = h.calls.tokens[0];
  assert.equal(token.allowOverwrite, false);
  assert.equal(token.addRandomSuffix, false);
  assert.deepEqual(Array.from(token.allowedContentTypes), ['text/plain']);
  assert.equal(token.maximumSizeInBytes, bytes.length);
  assert.ok(token.validUntil >= before + 5 * 60 * 1000);
  assert.ok(token.validUntil <= Date.now() + 5 * 60 * 1000);
  assert.deepEqual(JSON.parse(token.tokenPayload), { owner, id, pathname: h.row.path });
  assert.equal(h.calls.reads.length, 0);
});

test('upload route denies unauthenticated, foreign-owner, forged-path, ready and R2 reservations without issuing tokens', async () => {
  const cases = [
    [{ authenticated: false }, undefined, 401],
    [{ sessionOwner: other }, undefined, 404],
    [{}, 'mail/forged/key', 403],
    [{ state: 'ready' }, undefined, 403],
    [{ provider: 'cloudflare' }, undefined, 409],
  ];
  for (const [options, path, status] of cases) {
    const h = harness(options);
    assert.equal((await h.upload(path)).status, status);
    assert.equal(h.calls.tokens.length, 0);
    assert.equal(h.calls.reads.length, 0);
  }
});

for (const env of [cloudflare, { ...cloudflare, CLOUDFLARE_R2_SECRET_ACCESS_KEY: '' }, { STORAGE_METHOD: 'unknown' }]) {
  test(`new reservation and upload authorization fail closed for ${env.STORAGE_METHOD} (${env.CLOUDFLARE_R2_SECRET_ACCESS_KEY ? 'configured' : 'missing'})`, async () => {
    const h = harness({ env });
    for (const response of [await h.reserve(), await h.upload()]) {
      assert.equal(response.status, 500);
      const body = await response.text();
      assert.equal(body, '{"error":"Attachment operation failed"}');
      for (const value of Object.values(cloudflare).filter(value => value.startsWith('server-'))) assert.ok(!body.includes(value));
    }
    assert.equal(h.calls.transactions.length, 0);
    assert.equal(h.calls.tokens.length, 0);
    assert.equal(h.calls.reads.length, 0);
  });
}

test('completion route requires a session and the reservation owner before any storage read', async () => {
  for (const [options, status] of [[{ authenticated: false }, 401], [{ sessionOwner: other }, 404]]) {
    const h = harness(options);
    assert.equal((await h.complete()).status, status);
    assert.equal(h.calls.reads.length, 0);
    assert.equal(h.calls.tokens.length, 0);
  }
});

test('completion remains provider-aware and idempotent without enabling new uploads in Cloudflare mode', async () => {
  for (const provider of ['vercel-blob', 'cloudflare']) {
    const h = harness({ env: cloudflare, provider });
    for (let retry = 0; retry < 2; retry++) {
      const response = await h.complete();
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const body = await response.json();
      assert.equal(body.attachment.id, id);
      assert.equal(body.attachment.checksum, checksum);
      assert.equal(body.attachment.path, undefined);
      assert.equal(body.attachment.storage_method, undefined);
      assert.equal(h.calls.reads.at(-1).method, provider);
      assert.equal(h.calls.reads.at(-1).path, h.row.path);
    }
    assert.equal(h.calls.tokens.length, 0);
  }
});
