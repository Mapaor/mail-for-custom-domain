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

function load({ sql, blob = {}, r2 = {}, limit = 20 * 1024 * 1024, store = {}, retirement = {}, globals = {} }) {
  const exports = {};
  const mocks = {
    'server-only': {}, 'node:crypto': crypto, '@/lib/neon/server': { sql },
    './r2-upload-store': store,
    './storage-cloudflare-r2': {
      assertR2UploadLocation(path, epoch) {
        assert.equal(epoch, 'epoch-1');
        assert.match(path, /^outgoing-fenced\/v1\/[\da-f-]{36}$/);
      }, ...retirement,
    },
    '@/lib/email-attachments': { MAX_EMAIL_ATTACHMENT_COUNT: 10 },
    '@/lib/mail/attachment-policy': { getEmailAttachmentPolicy: () => ({ maxOutgoingBytes: limit, storageMethod: 'vercel-blob' }) },
    '@/lib/mail/attachment-storage': { attachmentStorage: async method => {
      if (method === 'vercel-blob') return blob;
      if (method === 'cloudflare') return r2;
      throw new Error('Unknown attachment storage provider');
    } },
  };
  vm.runInNewContext(outputText, {
    exports, Buffer, Response, AbortSignal, AbortController, ReadableStream, setTimeout, clearTimeout, ...globals,
    require(name) { if (!(name in mocks)) throw new Error(`Unexpected import: ${name}`); return mocks[name]; },
  });
  return exports;
}

function attachmentHarness({ blobBytes = bytes, allowOwner = true, provider = 'vercel-blob', contentType = 'text/plain', limit,
  reportedSize = blobBytes.length, state = 'staged', beforeReady, readError, protocol, epoch,
  retired = false, streamFactory, readFactory, store, globals } = {}) {
  const calls = { transactions: [], blobGet: [], blobPut: [], blobDelete: [] };
  const row = { id: attachment, user_id: owner, filename: 'fixture.txt', content_type: 'text/plain', size: bytes.length, checksum,
    content_id: null, disposition: 'attachment',
    path: protocol === 'r2-fenced-v1' ? `outgoing-fenced/v1/${attachment}` : `mail/${owner}/${attachment}`,
    storage_method: provider, state, storage_protocol: protocol, bucket_epoch: epoch };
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
      else if (query.includes('SELECT a.*')) rows = allowOwner ? [row] : [];
      else throw new Error(`Unexpected SQL: ${query}`);
      return Promise.resolve(rows).then(resolve, reject);
    } };
  };
  tag.transaction = async queries => {
    const query = queries[1].query;
    calls.transactions.push(queries);
    if (query.includes('WITH reused AS')) return [[], [row]];
    if (query.includes("SET state = 'ready'")) {
      if (beforeReady && !beforeReady()) return [[], []];
      row.state = 'ready';
      return [[], [{ ...row }]];
    }
    if (query.includes('UPDATE public.mail_attachments a SET created_at')) {
      const allowed = allowOwner && queries[1].values.includes(owner);
      return [[], allowed ? [row] : []];
    }
    throw new Error(`Unexpected transaction: ${query}`);
  };

  const storage = {
    write: async (...args) => { calls.blobPut.push(args); },
    read: async (...args) => {
      calls.blobGet.push(args);
      if (readFactory) return readFactory(...args);
      if (readError?.()) throw new Error('Storage unavailable');
      const streamBytes = blobBytes;
      return contentType === null ? null : { size: reportedSize, contentType, retired,
        stream: streamFactory ? streamFactory() : new ReadableStream({ start(controller) { controller.enqueue(streamBytes); controller.close(); } }) };
    },
    delete: async path => { calls.blobDelete.push(path); },
  };
  return { api: load({ sql: tag, blob: provider === 'vercel-blob' ? storage : {},
    r2: provider === 'cloudflare' ? storage : {}, limit, store, globals }), calls, row };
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

test('reservation honors a supplied future 20 MiB ceiling and budgets 40 MiB staged', async () => {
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

test('Cloudflare and unknown modes fail closed even with all credentials configured', () => {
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
  assert.throws(() => getPolicy({ ...cloudflareEnv, CLOUDFLARE_INGRESS_SHARED_SECRET: '' }), /not implemented/);
  assert.throws(() => getPolicy(cloudflareEnv), /not implemented/);
  assert.throws(() => getPolicy({ STORAGE_METHOD: 'other' }), /Invalid STORAGE_METHOD/);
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
  assert.equal(h.calls.blobGet[0][0], h.row.path);
  assert.match(h.calls.transactions.at(-1)[1].query, /SET state = 'ready'/);
});

test('incomplete or corrupt uploads stay unready and fail completion', async () => {
  const wrongBytes = attachmentHarness({ blobBytes: Buffer.from('corrupt') });
  await assert.rejects(wrongBytes.api.completeAttachment(owner, attachment), error => error.status === 409);
  assert.equal(wrongBytes.calls.transactions.some(tx => tx[1].query.includes("SET state = 'ready'")), false);

  for (const contentType of ['image/png', null]) {
    const invalid = attachmentHarness({ contentType });
    await assert.rejects(invalid.api.completeAttachment(owner, attachment), error => error.status === 409);
  }

  const incomplete = attachmentHarness({ allowOwner: false });
  await assert.rejects(incomplete.api.completeAttachment(owner, attachment), error => error.status === 404);
  assert.equal(incomplete.calls.blobGet.length, 0);
});

test('historical R2 attachment completes by its stored provider with the same checksum checks', async () => {
  const h = attachmentHarness({ provider: 'cloudflare' });
  assert.equal((await h.api.completeAttachment(owner, attachment)).id, attachment);
  assert.equal(h.calls.blobGet.length, 1);
  const corrupt = attachmentHarness({ provider: 'cloudflare', blobBytes: Buffer.from('corrupt') });
  await assert.rejects(corrupt.api.completeAttachment(owner, attachment), error => error.status === 409);
});

test('frozen send attempts can load historical R2 bytes above the current compose limit', async () => {
  const h = attachmentHarness({ provider: 'cloudflare', limit: 4 });
  await assert.rejects(h.api.loadAttachments(owner, [attachment]), error => error.status === 413);
  const [file] = await h.api.loadAttachments(owner, [attachment], true);
  assert.equal(file.bytes.toString(), bytes.toString());
  assert.equal(h.calls.blobGet.length, 1);
});

test('cleanup dispatches each queued path by its persisted provider, including after account deletion', async () => {
  const removed = [];
  const sql = async (strings, ...values) => {
    const query = strings.join('?').replace(/\s+/g, ' ');
    if (query.includes('SELECT DISTINCT a.user_id')) return [];
    if (query.includes('SELECT q.path')) return [
      { path: 'mail/old', storage_method: 'vercel-blob' },
      { path: 'attachments/old', storage_method: 'cloudflare' },
    ];
    if (query.includes('DELETE FROM public.mail_cleanup')) { removed.push(values[0]); return []; }
    throw new Error(`Unexpected SQL: ${query}`);
  };
  const deleted = [];
  const api = load({ sql, blob: { delete: async path => deleted.push(`blob:${path}`) },
    r2: { delete: async path => deleted.push(`r2:${path}`) } });
  assert.deepEqual(JSON.parse(JSON.stringify(await api.cleanupAttachments())), { deleted: 2, failed: 0 });
  assert.deepEqual(deleted, ['blob:mail/old', 'r2:attachments/old']);
  assert.deepEqual(removed, ['mail/old', 'attachments/old']);
});

test('schema backfills provider metadata and every cleanup producer carries it', () => {
  const schema = fs.readFileSync(fileURLToPath(new URL('../database-setup.sql', import.meta.url)), 'utf8');
  assert.match(schema, /UPDATE public\.mail_attachments SET storage_method = 'vercel-blob' WHERE storage_method IS NULL/);
  assert.match(schema, /UPDATE public\.mail_cleanup SET storage_method = 'vercel-blob' WHERE storage_method IS NULL/);
  assert.equal((schema.match(/INSERT INTO public\.mail_cleanup\(path,storage_method\)/g) ?? []).length, 3);
  assert.match(schema, /SELECT path,storage_method FROM public\.mail_attachments WHERE user_id = OLD\.id/);
});

for (const provider of ['vercel-blob', 'cloudflare']) {
  test(`${provider} completion rejects same-length corruption and short/overlong streams`, async () => {
    const corrupt = Buffer.from(bytes);
    corrupt[0] ^= 1;
    for (const blobBytes of [corrupt, bytes.subarray(1), Buffer.concat([bytes, Buffer.from('!')])]) {
      const h = attachmentHarness({ provider, blobBytes, reportedSize: bytes.length });
      await assert.rejects(h.api.completeAttachment(owner, attachment), error => error.status === 409);
      assert.equal(h.row.state, 'staged');
      assert.equal(h.calls.transactions.some(tx => tx[1].query.includes("SET state = 'ready'")), false);
    }
  });

  test(`${provider} completion is retryable after outage and duplicate/concurrent calls are idempotent`, async () => {
    let unavailable = true;
    const h = attachmentHarness({ provider, readError: () => unavailable });
    await assert.rejects(h.api.completeAttachment(owner, attachment), /Storage unavailable/);
    assert.equal(h.row.state, 'staged');
    unavailable = false;
    const results = await Promise.all([
      h.api.completeAttachment(owner, attachment), h.api.completeAttachment(owner, attachment),
    ]);
    assert.ok(results.every(result => result.id === attachment));
    assert.equal(h.row.state, 'ready');
    assert.equal((await h.api.completeAttachment(owner, attachment)).checksum, checksum);
    await assert.rejects(h.api.authorizeClientUpload(owner, attachment, h.row.path), error => error.status === 403);
    assert.equal(h.calls.blobPut.length, 0, 'completion never repairs/replaces immutable bytes');
  });

  test(`${provider} completion cannot resurrect metadata removed by cleanup/account deletion during verification`, async () => {
    const h = attachmentHarness({ provider, beforeReady: () => false });
    await assert.rejects(h.api.completeAttachment(owner, attachment), error => error.status === 409);
    assert.equal(h.row.state, 'staged');
    assert.equal(h.calls.blobGet.length, 1);
    for (const tx of h.calls.transactions) assert.match(tx[0].query, /public\.mail_lock/);
    assert.match(h.calls.transactions.at(-1)[1].query, /NOT EXISTS .*public\.mail_cleanup/);
    assert.equal(h.calls.blobPut.length, 0);
  });

  test(`${provider} missing objects and wrong content types remain staged`, async () => {
    for (const contentType of [null, 'image/png', '']) {
      const h = attachmentHarness({ provider, contentType });
      await assert.rejects(h.api.completeAttachment(owner, attachment), error => error.status === 409);
      assert.equal(h.row.state, 'staged');
    }
  });
}

test('reservation preserves owner lock, provider, terminal cleanup exclusion and both unreferenced quotas', async () => {
  const h = attachmentHarness();
  await h.api.reserveAttachment(owner, { filename: 'fixture.txt', contentType: 'text/plain', size: bytes.length, checksum });
  const [lock, mutation] = h.calls.transactions[0];
  assert.match(lock.query, /public\.mail_lock/);
  assert.deepEqual(lock.values, [owner]);
  assert.ok(mutation.values.includes('vercel-blob'));
  assert.ok(mutation.values.includes(40));
  assert.ok(mutation.values.includes(40 * 1024 * 1024));
  assert.match(mutation.query, /NOT EXISTS .*public\.mail_cleanup/);
  assert.match(mutation.query, /NOT EXISTS .*public\.email_attachments/);
  assert.match(mutation.query, /NOT EXISTS .*public\.mail_send_attachments/);
  assert.match(mutation.query, /count\(\*\) FROM public\.mail_r2_charges WHERE user_id = \?::uuid/);
  assert.match(mutation.query, /sum\(size\),0\) FROM public\.mail_r2_charges WHERE user_id = \?::uuid/);
  assert.match(mutation.query, /candidate\.storage_protocol = 'legacy-v1'/);
  assert.equal(h.calls.blobPut.length, 0);
  assert.equal(h.calls.blobGet.length, 0);
});

test('R2 cleanup failure keeps durable work and never falls back to Blob', async () => {
  let failures = 0;
  let attempts = 0;
  let removed = false;
  const sql = async (strings, ...values) => {
    const query = strings.join('?').replace(/\s+/g, ' ');
    if (query.includes('SELECT DISTINCT a.user_id')) return [];
    if (query.includes('SELECT q.path')) return removed ? [] : [{ path: 'mail/opaque', storage_method: 'cloudflare' }];
    if (query.includes('UPDATE public.mail_cleanup')) { failures++; return []; }
    if (query.includes('DELETE FROM public.mail_cleanup')) { assert.equal(values[0], 'mail/opaque'); removed = true; return []; }
    throw new Error(`Unexpected SQL: ${query}`);
  };
  const api = load({ sql, blob: { delete: async () => assert.fail('Must not route by path or current Blob policy') },
    r2: { delete: async () => { if (++attempts === 1) throw new Error('R2 unavailable'); } } });
  assert.deepEqual(JSON.parse(JSON.stringify(await api.cleanupAttachments())), { deleted: 0, failed: 1 });
  assert.equal(failures, 1);
  assert.equal(removed, false);
  assert.deepEqual(JSON.parse(JSON.stringify(await api.cleanupAttachments())), { deleted: 1, failed: 0 });
  assert.equal(removed, true);
});

test('cleanup records a failed private Blob deletion for retry', async () => {
  const calls = { failureRecorded: false };
  const sql = async (strings, ...values) => {
    const query = strings.join('?').replace(/\s+/g, ' ');
    if (query.includes('SELECT DISTINCT a.user_id')) return [];
    if (query.includes('SELECT q.path')) return [{ path: 'mail/expired/object', storage_method: 'vercel-blob' }];
    if (query.includes('UPDATE public.mail_cleanup')) { calls.failureRecorded = true; return []; }
    throw new Error(`Unexpected SQL: ${query} ${values}`);
  };
  sql.transaction = async () => [];
  const api = load({ sql, blob: { delete: async () => { throw new Error('mock blob outage'); } } });
  assert.deepEqual(JSON.parse(JSON.stringify(await api.cleanupAttachments())), { deleted: 0, failed: 1 });
  assert.equal(calls.failureRecorded, true);
});

function fencedHarness(options = {}) {
  const events = [];
  let terminal = false;
  let activeLease;
  let h;
  const store = {
    async claimR2Verification(user, id, lease) {
      assert.equal(user, owner); assert.equal(id, attachment);
      assert.match(lease, /^[\da-f-]{36}$/);
      activeLease = lease;
      events.push(['claim', lease]);
      if (options.claimError) throw new Error(options.claimError);
      return { ...h.row, ...options.contract };
    },
    async finishR2Verification(user, id, lease) {
      assert.equal(user, owner); assert.equal(id, attachment);
      assert.equal(lease, activeLease);
      events.push(['finish', lease]);
      if (terminal) throw new Error('unavailable');
      h.row.state = 'ready';
      return { ...h.row, filename: 'committed.txt' };
    },
    async releaseR2Verification(user, id, lease) {
      assert.equal(user, owner); assert.equal(id, attachment);
      assert.equal(lease, activeLease);
      events.push(['release', lease]);
    },
  };
  h = attachmentHarness({ provider: 'cloudflare', protocol: 'r2-fenced-v1', epoch: 'epoch-1', ...options, store });
  return { ...h, events, terminate: () => { terminal = true; } };
}

test('fenced completion leases verification and streams chunks without Buffer.from/concat', async () => {
  const h = fencedHarness({ globals: { Buffer: {
    from() { assert.fail('Verification must not copy/collect chunks'); },
    concat() { assert.fail('Verification must not concatenate bytes'); },
  } }, streamFactory: () => new ReadableStream({ start(c) {
    c.enqueue(bytes.subarray(0, 4)); c.enqueue(bytes.subarray(4)); c.close();
  } }) });
  const result = await h.api.completeAttachment(owner, attachment);
  assert.equal(result.filename, 'committed.txt', 'Return final committed metadata');
  assert.deepEqual(h.events.map(event => event[0]), ['claim', 'finish', 'release']);
  assert.equal(h.calls.transactions.length, 1, 'Only owner lookup uses the generic transaction');
  assert.equal(h.calls.blobGet[0][1].bucketEpoch, 'epoch-1');
  assert.ok(h.calls.blobGet[0][1].signal instanceof AbortSignal);
  assert.equal(h.calls.blobPut.length, 0);
});

test('fenced completion rejects marker, epoch mismatch and corrupt streams, releasing its lease', async () => {
  const corrupt = Buffer.from(bytes); corrupt[0] ^= 1;
  for (const options of [{ retired: true }, { blobBytes: corrupt },
    { blobBytes: bytes.subarray(1), reportedSize: bytes.length },
    { blobBytes: Buffer.concat([bytes, Buffer.from('!')]), reportedSize: bytes.length },
    { contentType: 'image/png' }, { contract: { bucket_epoch: 'old-epoch' } }]) {
    const h = fencedHarness(options);
    await assert.rejects(h.api.completeAttachment(owner, attachment), error => error.status === 409);
    assert.equal(h.row.state, 'staged');
    assert.deepEqual(h.events.map(event => event[0]), ['claim', 'release']);
  }
  const wrongEpoch = fencedHarness({ epoch: 'old-epoch' });
  await assert.rejects(wrongEpoch.api.completeAttachment(owner, attachment), error => error.status === 409);
  assert.equal(wrongEpoch.calls.blobGet.length, 0);
  assert.equal(wrongEpoch.events.length, 0);
});

test('only store-admitted/verified uploads can complete and retirement wins the final race', async () => {
  for (const state of ['reserved', 'issued', 'retiring', 'retired']) {
    const h = fencedHarness({ claimError: `unavailable:${state}` });
    await assert.rejects(h.api.completeAttachment(owner, attachment), /unavailable/);
    assert.equal(h.calls.blobGet.length, 0);
    assert.deepEqual(h.events.map(event => event[0]), ['claim', 'release']);
  }
  let h;
  h = fencedHarness({ streamFactory: () => new ReadableStream({ start(c) {
    h.terminate(); c.enqueue(bytes); c.close();
  } }) });
  await assert.rejects(h.api.completeAttachment(owner, attachment), /unavailable/);
  assert.equal(h.row.state, 'staged');
  assert.deepEqual(h.events.map(event => event[0]), ['claim', 'finish', 'release']);
});

test('fenced duplicate completion stays immutable and loading still returns Buffer bytes', async () => {
  const h = fencedHarness();
  await h.api.completeAttachment(owner, attachment);
  await h.api.completeAttachment(owner, attachment);
  assert.equal(h.calls.blobPut.length, 0);
  const [loaded] = await h.api.loadAttachments(owner, [attachment]);
  assert.ok(Buffer.isBuffer(loaded.bytes));
  assert.deepEqual(loaded.bytes, bytes);
  assert.equal(h.events.filter(event => event[0] === 'release').length, 2);
});

test('fenced/unknown contracts never receive Blob upload authorization or generic completion', async () => {
  for (const options of [{ provider: 'cloudflare', protocol: 'r2-fenced-v1', epoch: 'epoch-1' },
    { protocol: 'future-v2' }, { protocol: null }]) {
    const h = attachmentHarness(options);
    await assert.rejects(h.api.authorizeClientUpload(owner, attachment, h.row.path));
    if (options.protocol !== 'r2-fenced-v1') {
      await assert.rejects(h.api.completeAttachment(owner, attachment), error => error.status === 409);
      await assert.rejects(h.api.resolveAttachmentMetadata(owner, [attachment]), error => error.status === 409);
    }
    assert.equal(h.calls.blobGet.length, 0);
    assert.equal(h.calls.blobPut.length, 0);
  }
});

test('fenced loading and downloads reject markers, unknown protocols and wrong epochs', async () => {
  for (const options of [{ retired: true }, { epoch: 'old-epoch' }, { protocol: 'future-v2' },
    { contentType: 'image/png' }, { reportedSize: 0 }]) {
    const h = fencedHarness(options);
    await assert.rejects(h.api.loadAttachments(owner, [attachment]), error => error.status === 409);
    await assert.rejects(h.api.downloadEmailAttachment(owner, attachment, { id: attachment }), error => error.status === 409);
    if (options.epoch || options.protocol) assert.equal(h.calls.blobGet.length, 0);
  }
  const h = fencedHarness();
  const response = await h.api.downloadEmailAttachment(owner, attachment, { id: attachment });
  assert.equal(response.headers.get('content-length'), String(bytes.length));
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  assert.equal(h.events.length, 0, 'Immutable downloads do not reverify/lease the full body');
});

test('generic cleanup excludes fenced work in SQL and refuses misdispatched fenced or unknown rows', async () => {
  const updates = [];
  const sql = async (strings, ...values) => {
    const query = strings.join('?');
    if (query.includes('SELECT DISTINCT')) return [];
    if (query.includes('SELECT q.path')) {
      assert.match(query, /q\.storage_protocol = 'legacy-v1'/);
      return [
        { path: `outgoing-fenced/v1/${attachment}`, storage_method: 'cloudflare', storage_protocol: 'r2-fenced-v1' },
        { path: `outgoing-fenced/v1/${owner}`, storage_method: 'cloudflare', storage_protocol: 'legacy-v1' },
        { path: 'mail/unknown', storage_method: 'vercel-blob', storage_protocol: 'future-v2' },
      ];
    }
    if (query.includes('UPDATE public.mail_cleanup')) { updates.push(values); return []; }
    assert.fail(`Unexpected SQL: ${query}`);
  };
  const forbidden = { delete: async () => assert.fail('Must not delete fenced/unknown work') };
  const api = load({ sql, r2: forbidden, blob: forbidden });
  assert.deepEqual(JSON.parse(JSON.stringify(await api.cleanupAttachments())), { deleted: 0, failed: 3 });
  assert.equal(updates.length, 3);
});

test('bounded verifier cancels an idle read without waiting for faulty reader.cancel', async () => {
  const delays = [];
  let cancelled = 0;
  const h = fencedHarness({ globals: {
    setTimeout(fn, ms) { delays.push(ms); return setTimeout(fn, ms === 10_000 ? 1 : ms); }, clearTimeout,
  }, streamFactory: () => new ReadableStream({
    pull() { return new Promise(() => {}); },
    cancel() { cancelled++; return new Promise(() => {}); },
  }) });
  await assert.rejects(h.api.completeAttachment(owner, attachment), error => error.status === 504);
  assert.ok(delays.includes(10_000));
  assert.equal(cancelled, 1);
  assert.deepEqual(h.events.map(event => event[0]), ['claim', 'release']);
});

test('verification enforces the total deadline even if chunks resolve without yielding to timers', async () => {
  let now = 0;
  const h = fencedHarness({ globals: { Date: { now: () => now } },
    streamFactory: () => new ReadableStream({ start(c) {
      now = 60_001;
      c.enqueue(bytes); c.close();
    } }) });
  await assert.rejects(h.api.completeAttachment(owner, attachment), error => error.status === 504);
  assert.deepEqual(h.events.map(event => event[0]), ['claim', 'release']);
});

test('GET timeout aborts the request and cancels a late stream without awaiting faulty cancellation', async () => {
  let signal;
  let cancelled = 0;
  const h = fencedHarness({ globals: {
    setTimeout(fn, ms) { assert.ok(ms > 59_000 && ms <= 60_000); return setTimeout(fn, 1); }, clearTimeout,
  }, readFactory: async (_path, options) => {
    signal = options.signal;
    await new Promise(resolve => setTimeout(resolve, 20));
    return { size: bytes.length, contentType: 'text/plain', stream: new ReadableStream({
      cancel() { cancelled++; return new Promise(() => {}); },
    }) };
  } });
  await assert.rejects(h.api.completeAttachment(owner, attachment), error => error.status === 504);
  assert.equal(signal.aborted, true);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(cancelled, 1);
  assert.equal(h.row.state, 'staged');
});

test('empty fenced attachments verify, but identical zero-byte retirement markers never do', async () => {
  for (const retired of [false, true]) {
    const h = fencedHarness({ blobBytes: Buffer.alloc(0), contentType: 'application/octet-stream', retired });
    h.row.size = 0;
    h.row.checksum = crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex');
    h.row.content_type = 'application/octet-stream';
    if (retired) {
      await assert.rejects(h.api.completeAttachment(owner, attachment), error => error.status === 409);
      assert.equal(h.row.state, 'staged');
    } else {
      const result = await h.api.completeAttachment(owner, attachment);
      assert.equal(result.size, 0);
      assert.equal(h.row.state, 'ready');
    }
  }
});

test('legacy completion also discards chunks rather than buffering and retains its two transactions', async () => {
  const h = attachmentHarness({ globals: { Buffer: {
    from() { assert.fail('Legacy verification must not collect chunks'); },
    concat() { assert.fail('Legacy verification must not concatenate bytes'); },
  } } });
  assert.equal((await h.api.completeAttachment(owner, attachment)).checksum, checksum);
  assert.equal(h.calls.transactions.length, 2);
});
