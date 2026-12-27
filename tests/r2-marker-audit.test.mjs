import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const code = ts.transpileModule(fs.readFileSync(new URL('../src/lib/mail/r2-marker-audit.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const paths = [1, 2, 3].map(n => `outgoing-fenced/v1/00000000-0000-4000-8000-00000000000${n}`);
const epoch = 'preview-v1';
const lease = '11111111-1111-4111-8111-111111111111';
function harness({ page = paths, states = ['retired', 'missing', 'unexpected'], failedHead = -1, repairFails = false, elapsed = 0 } = {}) {
  const calls = { inspected: [], repaired: [], finished: [] };
  let now = 0;
  const mocks = {
    'server-only': {}, 'node:crypto': { randomUUID: () => lease },
    '@/lib/mail/r2-upload-store': {
      async claimR2MarkerAudit(...args) { assert.deepEqual(args, [epoch, lease]); return page === null ? null : { paths: page }; },
      async finishR2MarkerAudit(...args) { calls.finished.push(args); },
    },
    '@/lib/mail/storage-cloudflare-r2': {
      async inspectR2Retirement(path, bucketEpoch) {
        assert.equal(bucketEpoch, epoch);
        const index = calls.inspected.length;
        calls.inspected.push(path); now += elapsed;
        if (index === failedHead) throw new Error('private provider diagnostic');
        return states[index];
      },
      async retireR2Upload(path, bucketEpoch) {
        assert.equal(bucketEpoch, epoch); calls.repaired.push(path);
        if (repairFails) throw new Error('private provider diagnostic');
      },
    },
  };
  const exports = {};
  vm.runInNewContext(code, { exports, Date: { now: () => now },
    require(name) { assert.ok(name in mocks); return mocks[name]; },
  });
  return { api: exports, calls };
}
const plain = value => JSON.parse(JSON.stringify(value));
test('marker audit inspects only registry keys, repairs missing markers and preserves incident counts', async () => {
  const h = harness();
  assert.deepEqual(plain(await h.api.auditR2Markers(epoch)), { scanned: 3, missing: 1, unexpected: 1, failed: 0, busy: false });
  assert.deepEqual(h.calls.inspected, paths);
  assert.deepEqual(h.calls.repaired, [paths[1]], 'Never overwrite unexpected content');
  assert.deepEqual(plain(h.calls.finished[0]), [epoch, lease, { lastPath: paths[2], scanned: 3, missing: 1, unexpected: 1, complete: false }]);
});
test('ambiguous repair remains an operator-visible incident instead of erasing the audit evidence', async () => {
  const h = harness({ page: [paths[0]], states: ['missing'], repairFails: true });
  assert.deepEqual(plain(await h.api.auditR2Markers(epoch)), { scanned: 1, missing: 1, unexpected: 0, failed: 1, busy: false });
  assert.equal(h.calls.finished[0][2].missing, 1);
});
test('failed inspection checkpoints only the inspected prefix and retains the failed key for retry', async () => {
  const h = harness({ states: ['retired'], failedHead: 1 });
  const result = await h.api.auditR2Markers(epoch);
  assert.equal(result.scanned, 1);
  assert.equal(result.failed, 1);
  assert.equal(h.calls.finished[0][2].lastPath, paths[0]);
});
test('audit only completes after an empty granted page; busy claims do not finish', async () => {
  const empty = harness({ page: [] });
  assert.equal((await empty.api.auditR2Markers(epoch)).scanned, 0);
  assert.equal(empty.calls.finished[0][2].complete, true);
  const busy = harness({ page: null });
  assert.equal((await busy.api.auditR2Markers(epoch)).busy, true);
  assert.equal(busy.calls.finished.length, 0);
});
test('audit reserves provider deadline headroom and persists partial progress', async () => {
  const h = harness({ elapsed: 26000 });
  assert.equal((await h.api.auditR2Markers(epoch)).scanned, 1);
  assert.equal(h.calls.finished[0][2].complete, false);
});
