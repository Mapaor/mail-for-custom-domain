import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const code = ts.transpileModule(fs.readFileSync(new URL('../src/lib/mail/attachments.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const path = 'outgoing-fenced/v1/44444444-4444-4444-8444-444444444444';
const epoch = 'epoch-1';

function harness({ failPut = 0, failConfirm = 0, failRecord = false, advance = 0 } = {}) {
  const calls = [];
  let charged = true;
  let marker = false;
  let now = 0;
  const check = (key, bucketEpoch) => { assert.equal(key, path); assert.equal(bucketEpoch, epoch); };
  const mocks = {
    'server-only': {}, 'node:crypto': {}, '@/lib/neon/server': {},
    '@/lib/email-attachments': {}, '@/lib/mail/attachment-policy': {},
    '@/lib/mail/attachment-storage': { attachmentStorage: () => assert.fail('Never use generic storage for retirement') },
    './r2-upload-store': {
      async recoverR2Uploads() { calls.push('recover'); },
      async listR2Retirements(limit) {
        assert.equal(limit, 100); calls.push('list');
        return charged ? Array.from({ length: advance ? 100 : 1 }, () => ({ path, bucket_epoch: epoch })) : [];
      },
      async confirmR2Retired(...args) {
        check(...args); calls.push('confirm');
        assert.equal(marker, true, 'Do not release a charge before a successful marker PUT');
        if (failConfirm-- > 0) throw new Error('DB confirmation failed');
        charged = false;
      },
      async failR2Retirement(...args) {
        check(...args); calls.push('fail');
        assert.equal(charged, true);
        assert.equal(args.length, 2, 'Do not pass provider errors/secrets to durable diagnostics');
        if (failRecord) throw new Error('DB unavailable');
      },
    },
    './storage-cloudflare-r2': { async retireR2Upload(...args) {
      check(...args); calls.push('put'); now += advance;
      marker = true; // Simulate even an ambiguous PUT having committed remotely.
      if (failPut-- > 0) throw new Error('Ambiguous provider error containing secret credentials');
    } },
  };
  const exports = {};
  vm.runInNewContext(code, { exports, Date: { now: () => now },
    require(name) { assert.ok(name in mocks, `Unexpected import ${name}`); return mocks[name]; },
  });
  return { api: exports, calls, charged: () => charged };
}

for (const failure of ['failPut', 'failConfirm']) {
  test(`retirement retains durable charge after ${failure} and safely retries marker plus confirmation`, async () => {
    const h = harness({ [failure]: 1 });
    assert.deepEqual(JSON.parse(JSON.stringify(await h.api.cleanupR2Uploads())), { retired: 0, failed: 1 });
    assert.equal(h.charged(), true);
    assert.equal(h.calls.at(-1), 'fail');
    if (failure === 'failPut') assert.equal(h.calls.includes('confirm'), false);
    assert.deepEqual(JSON.parse(JSON.stringify(await h.api.cleanupR2Uploads())), { retired: 1, failed: 0 });
    assert.equal(h.charged(), false);
    assert.equal(h.calls.filter(call => call === 'put').length, 2);
    assert.deepEqual(JSON.parse(JSON.stringify(await h.api.cleanupR2Uploads())), { retired: 0, failed: 0 });
    assert.equal(h.calls.filter(call => call === 'recover').length, 3);
  });
}

test('failure recording outage never releases the retirement charge or hides the failed count', async () => {
  const h = harness({ failPut: 1, failRecord: true });
  assert.deepEqual(JSON.parse(JSON.stringify(await h.api.cleanupR2Uploads())), { retired: 0, failed: 1 });
  assert.equal(h.charged(), true);
});

test('retirement stops starting marker PUTs before the 45-second run budget is exhausted', async () => {
  const h = harness({ advance: 15_000 });
  assert.deepEqual(JSON.parse(JSON.stringify(await h.api.cleanupR2Uploads())), { retired: 3, failed: 0 });
  assert.equal(h.calls.filter(call => call === 'put').length, 3);
  assert.deepEqual(h.calls.slice(0, 2), ['recover', 'list']);
});
