import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import vm from 'node:vm';
import * as crypto from 'node:crypto';
import ts from 'typescript';

const filename = fileURLToPath(new URL('../src/lib/mail/attachments.ts', import.meta.url));
const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename,
});
const owner = '11111111-1111-4111-8111-111111111111';
const otherOwner = '99999999-9999-4999-8999-999999999999';
const attachment = '44444444-4444-4444-8444-444444444444';
const bytes = Buffer.from('fixture bytes');
const checksum = crypto.createHash('sha256').update(bytes).digest('hex');

function load({ sql, blob = {} }) {
  const exports = {};
  const mocks = {
    'server-only': {}, 'node:crypto': crypto, '@/lib/neon/server': { sql },
    '@/lib/email-attachments': { MAX_EMAIL_ATTACHMENT_COUNT: 10 },
    '@/lib/mail/attachment-policy': { getEmailAttachmentPolicy: () => ({ maxOutgoingBytes: 20 * 1024 * 1024 }) },
    '@vercel/blob': blob,
  };
  vm.runInNewContext(outputText, {
    exports, Buffer, Response, AbortSignal, ReadableStream,
    require(name) { if (!(name in mocks)) throw new Error(`Unexpected import: ${name}`); return mocks[name]; },
  });
  return exports;
}

function attachmentHarness({ blobBytes = bytes, allowOwner = true } = {}) {
  const calls = { transactions: [], blobGet: [], blobPut: [], blobDelete: [] };
  const row = { id: attachment, user_id: owner, filename: 'fixture.txt', content_type: 'text/plain', size: bytes.length, checksum,
    content_id: null, disposition: 'attachment', path: `mail/${owner}/${attachment}`, state: 'staged' };
  // Match SQL fragments only to drive this fake DB; these strings are not a product contract.
  // Update the mock freely when the implementation changes, keeping the lifecycle assertions below.
  const tag = (strings, ...values) => {
    const query = strings.join('?').replace(/\s+/g, ' ');
    const statement = { query, values };
    calls.lastQuery = statement;
    return { ...statement, then(resolve, reject) {
      let rows = [];
      if (query.includes('SELECT DISTINCT a.user_id')) rows = [];
      else if (query.includes('SELECT q.path')) rows = [];
      else throw new Error(`Unexpected SQL: ${query}`);
      return Promise.resolve(rows).then(resolve, reject);
    } };
  };
  tag.transaction = async queries => {
    const query = queries[1].query;
    calls.transactions.push(queries);
    if (query.includes('WITH reused AS')) return [[], [row]];
    if (query.includes("SET state = 'ready'")) return [[], [{ ...row, state: 'ready' }]];
    if (query.includes('UPDATE public.mail_attachments a SET created_at')) {
      const allowed = allowOwner && queries[1].values.includes(owner);
      return [[], allowed ? [row] : []];
    }
    throw new Error(`Unexpected transaction: ${query}`);
  };

  const blob = {
    put: async (...args) => { calls.blobPut.push(args); },
    get: async (...args) => {
      calls.blobGet.push(args);
      const streamBytes = blobBytes;
      return { statusCode: 200, blob: { size: streamBytes.length }, stream: new ReadableStream({ start(controller) { controller.enqueue(streamBytes); controller.close(); } }) };
    },
    del: async path => { calls.blobDelete.push(path); },
  };
  return { api: load({ sql: tag, blob }), calls, row };
}

test('attachment reservation validates bounded metadata before issuing database writes', async () => {
  const h = attachmentHarness();
  await assert.rejects(h.api.reserveAttachment(owner, { filename: 'x', contentType: 'text/plain', size: -1, checksum }), /Invalid attachment metadata/);
  await assert.rejects(h.api.reserveAttachment(owner, { filename: 'x', contentType: 'text/plain', size: 1, checksum: 'bad' }), /Invalid attachment metadata/);
  assert.equal(h.calls.transactions.length, 0);
  const reserved = await h.api.reserveAttachment(owner, { filename: 'fixture.txt', contentType: 'TEXT/PLAIN; charset=utf-8', size: bytes.length, checksum });
  assert.equal(reserved.id, attachment);
  assert.equal(reserved.content_type, 'text/plain');
  assert.match(reserved.pathname, new RegExp(`^mail/${owner}/`));
  assert.match(h.calls.transactions[0][1].query, /public\.mail_attachments/);
});

test('reservation accepts 20 MiB, rejects overflow, and budgets 40 MiB staged', async () => {
  const h = attachmentHarness();
  const max = 20 * 1024 * 1024;
  await assert.rejects(h.api.reserveAttachment(owner, { filename: 'large', contentType: 'application/octet-stream', size: max + 1, checksum }), /Invalid attachment metadata/);
  assert.equal(h.calls.transactions.length, 0);
  await h.api.reserveAttachment(owner, { filename: 'large', contentType: 'application/octet-stream', size: max, checksum });
  const query = h.calls.transactions[0][1];
  assert.match(query.query, /coalesce\(sum\(size\),0\).*?\+ \? <= \?/);
  assert.ok(query.values.includes(40 * 1024 * 1024));
});

test('attachment validation accepts the inclusive default or supplied ceiling and enforces the 10-file cap', () => {
  const source = fs.readFileSync(fileURLToPath(new URL('../src/lib/email-attachments.ts', import.meta.url)), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const exports = {};
  vm.runInNewContext(outputText, { exports });
  const defaultMax = 4 * 1024 * 1024;
  const cloudflareMax = 20 * 1024 * 1024;
  assert.equal(exports.DEFAULT_EMAIL_ATTACHMENT_BYTES, defaultMax);
  assert.equal(exports.CLOUDFLARE_EMAIL_ATTACHMENT_BYTES, cloudflareMax);
  assert.equal(exports.validateEmailAttachments([{ size: defaultMax }]), null);
  assert.equal(exports.validateEmailAttachments([{ size: defaultMax + 1 }]), 'too-large');
  assert.equal(exports.validateEmailAttachments([{ size: cloudflareMax }], cloudflareMax), null);
  assert.equal(exports.validateEmailAttachments([{ size: cloudflareMax + 1 }], cloudflareMax), 'too-large');
  assert.equal(exports.validateEmailAttachments(Array.from({ length: 11 }, () => ({ size: 0 }))), 'too-many');
});

test('20 MiB policy requires Cloudflare mode and all storage and ingress settings', () => {
  const policyPath = fileURLToPath(new URL('../src/lib/mail/attachment-policy.ts', import.meta.url));
  const { outputText: policyCode } = ts.transpileModule(fs.readFileSync(policyPath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, fileName: policyPath,
  });
  const cloudflareEnv = {
    STORAGE_METHOD: 'cloudflare',
    CLOUDFLARE_R2_ACCOUNT_ID: 'account',
    CLOUDFLARE_R2_BUCKET: 'mail',
    CLOUDFLARE_R2_ACCESS_KEY_ID: 'key',
    CLOUDFLARE_R2_SECRET_ACCESS_KEY: 'secret',
    CLOUDFLARE_INGRESS_URL: 'https://inbound.example.test',
    CLOUDFLARE_INGRESS_SHARED_SECRET: 'shared-secret',
  };
  function getPolicy(env) {
    const exports = {};
    vm.runInNewContext(policyCode, {
      exports, process: { env },
      require(name) {
        if (name === 'server-only') return {};
        if (name === '@/lib/email-attachments') return {
          DEFAULT_EMAIL_ATTACHMENT_BYTES: 4 * 1024 * 1024,
          CLOUDFLARE_EMAIL_ATTACHMENT_BYTES: 20 * 1024 * 1024,
        };
        throw new Error(`Unexpected import: ${name}`);
      },
    });
    return exports.getEmailAttachmentPolicy();
  }
  assert.equal(getPolicy({}).maxIncomingBytes, 4 * 1024 * 1024);
  assert.equal(getPolicy({ ...cloudflareEnv, STORAGE_METHOD: 'vercel-blob' }).maxOutgoingBytes, 4 * 1024 * 1024);
  assert.equal(getPolicy({ ...cloudflareEnv, CLOUDFLARE_INGRESS_SHARED_SECRET: '' }).maxIncomingBytes, 4 * 1024 * 1024);
  assert.deepEqual(JSON.parse(JSON.stringify(getPolicy(cloudflareEnv))), {
    storageMethod: 'cloudflare', maxIncomingBytes: 20 * 1024 * 1024, maxOutgoingBytes: 20 * 1024 * 1024,
  });
});

test('staged upload authorization requires the owning user and exact reserved path', async () => {
  const h = attachmentHarness();
  await assert.rejects(h.api.authorizeClientUpload(otherOwner, attachment, h.row.path), error => error.status === 404);
  await assert.rejects(h.api.authorizeClientUpload(owner, attachment, 'mail/forged/path'), error => error.status === 403);
  const authorized = await h.api.authorizeClientUpload(owner, attachment, h.row.path);
  assert.equal(authorized.id, attachment);
});

test('completion verifies private Blob size and checksum before marking attachment ready', async () => {
  const h = attachmentHarness();
  const ready = await h.api.completeAttachment(owner, attachment);
  assert.equal(ready.id, attachment);
  assert.equal(ready.filename, 'fixture.txt');
  assert.equal(h.calls.blobGet.length, 1);
  assert.equal(h.calls.blobGet[0][1].access, 'private');
  assert.match(h.calls.transactions.at(-1)[1].query, /SET state = 'ready'/);
});

test('incomplete or corrupt uploads stay unready and fail completion', async () => {
  const wrongBytes = attachmentHarness({ blobBytes: Buffer.from('corrupt') });
  await assert.rejects(wrongBytes.api.completeAttachment(owner, attachment), error => error.status === 409);
  assert.equal(wrongBytes.calls.transactions.some(tx => tx[1].query.includes("SET state = 'ready'")), false);

  const incomplete = attachmentHarness({ allowOwner: false });
  await assert.rejects(incomplete.api.completeAttachment(owner, attachment), error => error.status === 404);
  assert.equal(incomplete.calls.blobGet.length, 0);
});

test('cleanup records a failed private Blob deletion for retry', async () => {
  const calls = { failureRecorded: false };
  const sql = async (strings, ...values) => {
    const query = strings.join('?').replace(/\s+/g, ' ');
    if (query.includes('SELECT DISTINCT a.user_id')) return [];
    if (query.includes('SELECT q.path')) return [{ path: 'mail/expired/object' }];
    if (query.includes('UPDATE public.mail_cleanup')) { calls.failureRecorded = true; return []; }
    throw new Error(`Unexpected SQL: ${query} ${values}`);
  };
  sql.transaction = async () => [];
  const api = load({ sql, blob: { del: async () => { throw new Error('mock blob outage'); } } });
  assert.deepEqual(JSON.parse(JSON.stringify(await api.cleanupAttachments())), { deleted: 0, failed: 1 });
  assert.equal(calls.failureRecorded, true);
});
