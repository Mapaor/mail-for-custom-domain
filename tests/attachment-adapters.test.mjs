import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(file, mocks, env = {}) {
  const filename = fileURLToPath(new URL(`../src/lib/mail/${file}`, import.meta.url));
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, fileName: filename,
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, AbortSignal, process: { env },
    require(name) { if (!(name in mocks)) throw new Error(`Unexpected import: ${name}`); return mocks[name]; } });
  return exports;
}

const env = { CLOUDFLARE_R2_ACCOUNT_ID: 'example', CLOUDFLARE_R2_BUCKET: 'private',
  CLOUDFLARE_R2_ACCESS_KEY_ID: 'key', CLOUDFLARE_R2_SECRET_ACCESS_KEY: 'secret' };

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
    S3Client, GetObjectCommand: command('get'), PutObjectCommand: command('put'), DeleteObjectCommand: command('delete'),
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

test('R2 adapter fails closed without server credentials', async () => {
  const adapter = load('storage-cloudflare-r2.ts', { 'server-only': {}, '@aws-sdk/client-s3': {} }).cloudflareR2Storage;
  await assert.rejects(adapter.read('attachments/opaque'), /credentials are missing/);
});
