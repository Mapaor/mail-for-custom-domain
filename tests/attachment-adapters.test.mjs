import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(file, mocks, env = {}, globals = {}) {
  const filename = fileURLToPath(new URL(`../src/lib/mail/${file}`, import.meta.url));
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, fileName: filename,
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, AbortSignal, ...globals, process: { env },
    require(name) { if (!(name in mocks)) throw new Error(`Unexpected import: ${name}`); return mocks[name]; } });
  return exports;
}

const env = { CLOUDFLARE_R2_ACCOUNT_ID: 'example', CLOUDFLARE_R2_BUCKET: 'private',
  CLOUDFLARE_R2_ACCESS_KEY_ID: 'key', CLOUDFLARE_R2_SECRET_ACCESS_KEY: 'secret',
  CLOUDFLARE_UPLOAD_BUCKET_EPOCH: 'epoch-1' };

test('Blob adapter retains private create-only writes and private reads/deletes', async () => {
  const calls = [];
  const adapter = load('storage-vercel-blob.ts', { 'server-only': {}, '@vercel/blob': {
    get: async (...args) => { calls.push(['get', ...args]); return { statusCode: 200,
      blob: { size: 3, contentType: 'text/plain' }, stream: 'stream' }; },
    put: async (...args) => { calls.push(['put', ...args]); },
    del: async (...args) => { calls.push(['del', ...args]); },
  } }).vercelBlobStorage;
  await adapter.write('mail/opaque', Buffer.from('abc'), 'text/plain');
  assert.equal(calls[0][3].allowOverwrite, false);
  assert.equal(calls[0][3].access, 'private');
  assert.equal(calls[0][3].addRandomSuffix, false);
  assert.equal((await adapter.read('mail/opaque')).contentType, 'text/plain');
  assert.equal(calls[1][2].useCache, false);
  await adapter.delete('mail/opaque');
  assert.equal(calls[2][0], 'del');
});

test('R2 adapter uses private S3 endpoint, create-only writes, reads and idempotent deletes', async () => {
  const calls = [];
  class S3Client { constructor(config) { calls.push(['client', config]); } async send(command) {
    calls.push(['send', command]);
    if (command.kind === 'get') return { ContentLength: 3, ContentType: 'text/plain',
      Body: { transformToWebStream: () => 'stream' } };
  } }
  const command = kind => class { constructor(input) { this.kind = kind; this.input = input; } };
  const adapter = load('storage-cloudflare-r2.ts', { 'server-only': {}, '@aws-sdk/client-s3': {
    S3Client, GetObjectCommand: command('get'), HeadObjectCommand: command('head'),
    PutObjectCommand: command('put'), DeleteObjectCommand: command('delete'),
  } }, env).cloudflareR2Storage;
  await adapter.write('attachments/opaque', Buffer.from('abc'), 'text/plain');
  assert.equal(calls[0][1].endpoint, 'https://example.r2.cloudflarestorage.com');
  assert.equal(calls[1][1].input.IfNoneMatch, '*');
  assert.equal(calls[1][1].input.Bucket, 'private');
  assert.equal(calls[1][1].input.ContentLength, 3);
  assert.equal((await adapter.read('attachments/opaque')).size, 3);
  await adapter.delete('attachments/opaque');
  assert.equal(calls.at(-1)[1].kind, 'delete');
  assert.equal(calls.at(-1)[1].input.Key, 'attachments/opaque');
});

const fencedPath = 'outgoing-fenced/v1/44444444-4444-4444-8444-444444444444';

function fencedAdapter(overrides = {}, globals = {}, head = () => ({ ContentLength: 0,
  ContentType: 'application/octet-stream', Metadata: { protocol: 'r2-fenced-v1', state: 'retired' } })) {
  const calls = [];
  const clients = [];
  class S3Client {
    constructor(config) { clients.push(config); }
    async send(command, options) {
      calls.push({ ...command, options });
      if (command.kind === 'head') return head();
      if (command.kind === 'get') return { ContentLength: 0, ContentType: 'application/octet-stream',
        Metadata: { protocol: 'r2-fenced-v1', state: 'retired' }, Body: { transformToWebStream: () => 'marker-stream' } };
    }
  }
  const command = kind => class { constructor(input) { this.kind = kind; this.input = input; } };
  return { calls, clients, ...load('storage-cloudflare-r2.ts', { 'server-only': {}, '@aws-sdk/client-s3': {
    S3Client, GetObjectCommand: command('get'), HeadObjectCommand: command('head'),
    PutObjectCommand: command('put'), DeleteObjectCommand: command('delete'),
  } }, { ...env, ...overrides }, globals) };
}

test('fenced retirement is an unconditional zero-byte marker PUT without HEAD or deletion', async () => {
  const durations = [];
  const h = fencedAdapter({}, { AbortSignal: { timeout(ms) {
    durations.push(ms); return AbortSignal.timeout(ms);
  } } });
  await h.retireR2Upload(fencedPath, 'epoch-1');
  await h.retireR2Upload(fencedPath, 'epoch-1'); // Safe concurrent/crash retry.
  assert.equal(h.calls.length, 2);
  assert.deepEqual(durations, [15_000, 15_000]);
  for (const { kind, input, options } of h.calls) {
    assert.equal(kind, 'put');
    assert.equal(input.Key, fencedPath);
    assert.equal(input.Bucket, 'private');
    assert.equal(input.Body.byteLength, 0);
    assert.equal(Object.prototype.toString.call(input.Body), '[object Uint8Array]');
    assert.equal(input.ContentLength, 0);
    assert.equal(input.ContentType, 'application/octet-stream');
    assert.deepEqual(JSON.parse(JSON.stringify(input.Metadata)), { protocol: 'r2-fenced-v1', state: 'retired' });
    assert.equal('IfNoneMatch' in input, false);
    assert.ok(options.abortSignal instanceof AbortSignal);
    assert.doesNotMatch(JSON.stringify(input), /secret|filename|owner|token|checksum/);
  }
});

test('generic R2 deletion refuses the whole fenced namespace even on legacy misdispatch', async () => {
  const h = fencedAdapter();
  for (const path of [fencedPath, 'outgoing-fenced/v2/future', 'outgoing-fenced/not-a-uuid']) {
    await assert.rejects(h.cloudflareR2Storage.delete(path), /require retirement/);
  }
  assert.equal(h.calls.length, 0);
});

test('fenced reads/writes and retirement fail closed on missing/wrong epoch or malformed key', async () => {
  const h = fencedAdapter();
  for (const epoch of [undefined, '', 'old-epoch', 'epoch-1\n']) {
    await assert.rejects(h.retireR2Upload(fencedPath, epoch), /contract unavailable/);
    await assert.rejects(h.cloudflareR2Storage.read(fencedPath, { bucketEpoch: epoch }), /contract unavailable/);
    await assert.rejects(h.cloudflareR2Storage.write(fencedPath, Buffer.alloc(0), 'text/plain', epoch), /contract unavailable/);
  }
  for (const path of ['mail/opaque', `${fencedPath}/extra`, 'outgoing-fenced/v1/not-a-uuid', `outgoing-fenced/v2/${fencedPath.split('/').at(-1)}`]) {
    await assert.rejects(h.retireR2Upload(path, 'epoch-1'), /contract unavailable/);
  }
  await assert.rejects(fencedAdapter({ CLOUDFLARE_UPLOAD_BUCKET_EPOCH: undefined }).retireR2Upload(fencedPath, 'epoch-1'), /contract unavailable/);
  await assert.rejects(fencedAdapter({ CLOUDFLARE_UPLOAD_BUCKET_EPOCH: 'epoch-1\n' }).retireR2Upload(fencedPath, 'epoch-1\n'), /contract unavailable/);
  assert.equal(h.calls.length, 0);
});

test('R2 GET exposes marker metadata and propagates caller abort; normal fenced writes remain create-only', async () => {
  const h = fencedAdapter();
  const signal = AbortSignal.timeout(1000);
  const object = await h.cloudflareR2Storage.read(fencedPath, { bucketEpoch: 'epoch-1', signal });
  assert.equal(object.retired, true);
  assert.equal(object.stream, 'marker-stream');
  assert.equal(h.calls[0].options.abortSignal, signal);
  await h.cloudflareR2Storage.write(fencedPath, Buffer.from('abc'), 'text/plain', 'epoch-1');
  assert.equal(h.calls[1].input.IfNoneMatch, '*');
  assert.equal(h.calls[1].input.Metadata, undefined);
});

test('retirement inspection uses only a private HEAD with a five-second deadline for an exact marker', async () => {
  const durations = [];
  const h = fencedAdapter({}, { AbortSignal: { timeout(ms) {
    durations.push(ms); return AbortSignal.timeout(ms);
  } } });
  assert.equal(await h.inspectR2Retirement(fencedPath, 'epoch-1'), 'retired');
  assert.deepEqual(durations, [5_000]);
  assert.equal(h.clients[0].endpoint, 'https://example.r2.cloudflarestorage.com');
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].kind, 'head');
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0].input)), { Bucket: 'private', Key: fencedPath });
  assert.ok(h.calls[0].options.abortSignal instanceof AbortSignal);
});

test('retirement inspection reports only named missing-object errors as missing without repair', async () => {
  for (const name of ['NotFound', 'NoSuchKey']) {
    const h = fencedAdapter({}, {}, async () => { throw Object.assign(new Error('Missing'), { name }); });
    assert.equal(await h.inspectR2Retirement(fencedPath, 'epoch-1'), 'missing');
    assert.deepEqual(h.calls.map(call => call.kind), ['head']);
  }
});

test('retirement inspection treats live bytes and malformed markers as unexpected without mutation', async () => {
  const marker = { ContentLength: 0, ContentType: 'application/octet-stream',
    Metadata: { protocol: 'r2-fenced-v1', state: 'retired' } };
  const unexpected = [
    { ...marker, ContentLength: 1 },
    { ...marker, ContentLength: undefined },
    { ...marker, ContentLength: '0' },
    { ...marker, ContentType: undefined },
    { ...marker, ContentType: 'text/plain' },
    { ...marker, ContentType: 'application/octet-stream; charset=utf-8' },
    { ...marker, Metadata: undefined },
    { ...marker, Metadata: {} },
    { ...marker, Metadata: { protocol: 'legacy-v1', state: 'retired' } },
    { ...marker, Metadata: { protocol: 'r2-fenced-v1', state: 'admitted' } },
    { ...marker, Metadata: { state: 'retired' } },
    { ...marker, Metadata: { protocol: 'r2-fenced-v1' } },
  ];
  for (const object of unexpected) {
    const h = fencedAdapter({}, {}, () => object);
    assert.equal(await h.inspectR2Retirement(fencedPath, 'epoch-1'), 'unexpected');
    assert.deepEqual(h.calls.map(call => call.kind), ['head']);
  }
});

test('retirement inspection validates the configured epoch and strict fenced path before creating a client', async () => {
  const h = fencedAdapter();
  for (const epoch of [undefined, '', 'old-epoch', 'epoch-1\n']) {
    await assert.rejects(h.inspectR2Retirement(fencedPath, epoch), /contract unavailable/);
  }
  for (const path of ['mail/opaque', `${fencedPath}/extra`, 'outgoing-fenced/v1/not-a-uuid',
    `outgoing-fenced/v2/${fencedPath.split('/').at(-1)}`]) {
    await assert.rejects(h.inspectR2Retirement(path, 'epoch-1'), /contract unavailable/);
  }
  const unconfigured = fencedAdapter({ CLOUDFLARE_UPLOAD_BUCKET_EPOCH: undefined });
  await assert.rejects(unconfigured.inspectR2Retirement(fencedPath, 'epoch-1'), /contract unavailable/);
  assert.equal(unconfigured.clients.length, 0);
  assert.equal(h.clients.length, 0);
  assert.equal(h.calls.length, 0);
});

test('retirement inspection propagates provider failures rather than treating them as a missing key', async () => {
  for (const name of ['AccessDenied', 'TimeoutError', 'AbortError', 'UnknownError']) {
    const error = Object.assign(new Error('Provider unavailable'), { name, $metadata: { httpStatusCode: 404 } });
    const h = fencedAdapter({}, {}, async () => { throw error; });
    await assert.rejects(h.inspectR2Retirement(fencedPath, 'epoch-1'), actual => actual === error);
    assert.deepEqual(h.calls.map(call => call.kind), ['head']);
  }
  const noCredentials = fencedAdapter({ CLOUDFLARE_R2_SECRET_ACCESS_KEY: undefined });
  await assert.rejects(noCredentials.inspectR2Retirement(fencedPath, 'epoch-1'), /credentials are missing/);
  assert.equal(noCredentials.clients.length, 0);
});

test('R2 adapter fails closed without server credentials', async () => {
  const adapter = load('storage-cloudflare-r2.ts', { 'server-only': {}, '@aws-sdk/client-s3': {} }).cloudflareR2Storage;
  await assert.rejects(adapter.read('attachments/opaque'), /credentials are missing/);
});
