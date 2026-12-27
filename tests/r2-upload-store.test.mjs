import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/lib/mail/r2-upload-store.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const owner = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const objectId = '33333333-3333-4333-8333-333333333333';
const lease = '44444444-4444-4444-8444-444444444444';
const path = `outgoing-fenced/v1/${objectId}`;
const checksum = 'ab'.repeat(32);
const contract = { epoch: 'preview-1', audience: 'preview-app' };
const input = { filename: 'test.txt', contentType: 'text/plain', size: 7, checksum };
const row = { id, path, filename: 'test.txt', content_type: 'text/plain', size: '7', checksum,
  storage_method: 'cloudflare', storage_protocol: 'r2-fenced-v1', bucket_epoch: contract.epoch };
function load(respond = () => [{ result: row }]) {
  const calls = [];
  const sql = async (strings, ...values) => {
    const call = { query: strings.join('?').replace(/\s+/g, ' '), values };
    calls.push(call);
    return respond(call, calls.length);
  };
  const exports = {};
  vm.runInNewContext(outputText, { exports, require(name) {
    if (name === 'server-only') return {};
    if (name === '@/lib/neon/server') return { sql };
    throw new Error(`Unexpected import: ${name}`);
  } });
  return { api: exports, calls };
}
const error = (status, code) => e => e.status === status && e.message === code;

test('reservation sanitizes metadata and parameterizes the persisted Preview contract', async () => {
  const h = load();
  const result = await h.api.reserveR2Upload(owner, { ...input, filename: ' "a/b\\c\n ', contentType: ' TEXT/PLAIN; charset=utf-8', checksum: checksum.toUpperCase() }, contract);
  assert.equal(result.size, 7);
  assert.equal(result.path, path);
  assert.match(h.calls[0].query, /SELECT public\.mail_r2_reserve\(/);
  assert.deepEqual(h.calls[0].values, [owner, '_a_b_c_', 'text/plain', 7, checksum, contract.epoch, contract.audience]);
  assert.equal(h.calls[0].query.includes(owner), false);
});

test('zero and inclusive 4 MiB are accepted; larger and malformed metadata never reach SQL', async () => {
  const h = load();
  await h.api.reserveR2Upload(owner, { ...input, size: 0 }, contract);
  await h.api.reserveR2Upload(owner, { ...input, size: 4 * 1024 * 1024 }, contract);
  for (const update of [{ size: -1 }, { size: 1.5 }, { checksum: 'secret' }, { filename: null }, { contentType: null }]) {
    await assert.rejects(h.api.reserveR2Upload(owner, { ...input, ...update }, contract), e => e.status === 400 || e.status === 415);
  }
  await assert.rejects(h.api.reserveR2Upload(owner, { ...input, size: 4194305 }, contract), error(413, 'too_large'));
  assert.equal(h.calls.length, 2);
});

test('validates all UUID inputs, token digests, epochs and audience before SQL', async () => {
  const h = load();
  const invalid = [
    () => h.api.reserveR2Upload('no-owner', input, contract),
    () => h.api.reserveR2Upload(owner, input, { ...contract, epoch: '' }),
    () => h.api.issueR2Upload(owner, 'invalid', checksum),
    () => h.api.issueR2Upload(owner, `${id}\n`, checksum),
    () => h.api.issueR2Upload(owner, id, `${checksum}\n`),
    () => h.api.reserveR2Upload(owner, { ...input, checksum: `${checksum}\n` }, contract),
    () => h.api.reserveR2Upload(owner, input, { ...contract, epoch: 'preview\n' }),
    () => h.api.admitR2Upload(id, checksum, 'not-a-type', contract),
    () => h.api.issueR2Upload(owner, id, 'plaintext-token'),
    () => h.api.admitR2Upload(id, checksum, 'text/plain', { ...contract, audience: 'bad\ncontext' }),
    () => h.api.claimR2Verification(owner, id, 'invalid'),
    () => h.api.finishR2Verification(owner, id, 'invalid'),
    () => h.api.releaseR2Verification(owner, id, 'invalid'),
    () => h.api.cancelR2Upload(owner, 'invalid'),
    () => h.api.getR2UploadStatus('invalid', id),
    () => h.api.confirmR2Retired('mail/legacy', contract.epoch),
    () => h.api.failR2Retirement(path, ''),
    () => h.api.listR2Retirements(101),
  ];
  for (const call of invalid) await assert.rejects(call(), e => e instanceof h.api.R2UploadError);
  assert.equal(h.calls.length, 0);
});

test('one-use issue/admission return trusted fields without private ledger data', async () => {
  const h = load(call => [{ result: { ...row, expires_at: '2026-12-27T12:05:00Z',
    ...(call.query.includes('mail_r2_admit') ? { admission_id: lease } : {}),
    user_id: owner, token_hash: 'DO NOT EXPOSE', lease_id: lease } }]);
  const issued = await h.api.issueR2Upload(owner, id, checksum.toUpperCase());
  const admitted = await h.api.admitR2Upload(id, checksum, 'TEXT/PLAIN; charset=utf-8', contract);
  assert.equal(issued.expires_at, '2026-12-27T12:05:00Z');
  assert.equal(admitted.admission_id, lease);
  assert.equal('token_hash' in admitted, false);
  assert.equal('user_id' in admitted, false);
  assert.equal('lease_id' in admitted, false);
  assert.deepEqual(h.calls[0].values, [owner, id, checksum]);
  assert.deepEqual(h.calls[1].values, [id, checksum, 'text/plain', contract.epoch, contract.audience]);
});

test('maps every lifecycle operation to its SQL authority with no storage/mode import', async () => {
  const h = load();
  await h.api.claimR2Verification(owner, id, lease);
  await h.api.finishR2Verification(owner, id, lease);
  await h.api.releaseR2Verification(owner, id, lease);
  await h.api.cancelR2Upload(owner, id);
  await h.api.recoverR2Uploads();
  await h.api.confirmR2Retired(path, contract.epoch);
  await h.api.failR2Retirement(path, contract.epoch);
  for (const [index, name] of ['claim_verification', 'finish_verification', 'release_verification', 'cancel', 'recover', 'confirm_retired', 'fail_retirement'].entries()) {
    assert.ok(h.calls[index].query.includes(`public.mail_r2_${name}(`));
  }
  assert.deepEqual(h.calls[0].values, [owner, id, lease]);
  assert.equal(h.calls[4].values.length, 0);
  assert.deepEqual(h.calls[5].values, [path, contract.epoch]);
  assert.doesNotMatch(source, /from ['"].*(?:attachments|attachment-storage|attachment-policy)['"]|process\.env/);
});

test('only allowlisted bounded SQL codes propagate; SQL exceptions never leak secrets', async () => {
  for (const [code, status] of Object.entries({ invalid_metadata: 400, invalid_token: 401, invalid_context: 403,
    unavailable: 409, expired: 410, too_large: 413, invalid_type: 415, capacity: 429, busy: 429, dependency_unavailable: 503 })) {
    const h = load(() => [{ result: { error: code, status: 200, token_hash: 'private' } }]);
    await assert.rejects(h.api.issueR2Upload(owner, id, checksum), error(status, code));
    assert.equal(h.calls.length, 1);
  }
  for (const respond of [() => [], () => [{ result: null }], () => [{ result: { error: 'secret/key/token', status: 403 } }], () => { throw new Error('postgres://secret'); }]) {
    const h = load(respond);
    await assert.rejects(h.api.issueR2Upload(owner, id, checksum), error(503, 'dependency_unavailable'));
    assert.equal(h.calls.length, 1, 'no automatic retries of a one-use operation');
  }
});

test('rejects malformed trusted metadata rather than issuing an incomplete contract', async () => {
  for (const update of [{ id: 'bad' }, { path: `mail/${owner}/${id}` }, { size: '-1' }, { storage_protocol: 'legacy-v1' }, { storage_method: 'vercel-blob' }, { admission_id: 'bad' }]) {
    const h = load(() => [{ result: { ...row, ...update } }]);
    await assert.rejects(h.api.claimR2Verification(owner, id, lease), error(503, 'dependency_unavailable'));
  }
});

test('retirement listing is protocol-specific, due, terminal, bounded and excludes live attachments', async () => {
  const h = load(() => [{ result: { rows: [{ path, bucket_epoch: contract.epoch, token_hash: 'secret' }] } }]);
  const rows = await h.api.listR2Retirements();
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['bucket_epoch', 'path']);
  assert.match(h.calls[0].query, /q\.storage_protocol = 'r2-fenced-v1'/);
  assert.match(h.calls[0].query, /u\.state = 'retiring'/);
  assert.match(h.calls[0].query, /q\.next_attempt_at <= clock_timestamp\(\)/);
  assert.match(h.calls[0].query, /NOT EXISTS \(SELECT 1 FROM public\.mail_attachments/);
  assert.deepEqual(h.calls[0].values, [100]);
});

test('status is owner-scoped and explicitly redacted', async () => {
  const h = load(() => [{ result: { id, state: 'admitted', size: '7', filename: 'test.txt', path, checksum, token_hash: 'secret' } }]);
  const status = await h.api.getR2UploadStatus(owner, id);
  assert.deepEqual(Object.keys(status).sort(), ['filename', 'id', 'size', 'state']);
  assert.equal(status.size, 7);
  assert.deepEqual(h.calls[0].values, [owner, id]);
  assert.doesNotMatch(h.calls[0].query, /token_hash|checksum|path/);
  assert.match(h.calls[0].query, /SELECT coalesce\(\( SELECT jsonb_build_object/);
  assert.match(h.calls[0].query, /\),jsonb_build_object\('error','unavailable'\)\) AS result/);
});

test('missing, wrong-owner and compacted status rows return the same safe unavailable error', async () => {
  for (const reason of ['missing', 'wrong-owner', 'compacted']) {
    const h = load(call => {
      assert.match(call.query, /WHERE user_id = \?::uuid AND id = \?::uuid/);
      assert.match(call.query, /SELECT coalesce\(\(/);
      assert.match(call.query, /jsonb_build_object\('error','unavailable'\)/);
      // Model the SQL fallback when the owner-scoped subquery has no row.
      return [{ result: { error: 'unavailable' } }];
    });
    await assert.rejects(h.api.getR2UploadStatus(owner, id), e => {
      assert.ok(e instanceof h.api.R2UploadError, reason);
      assert.equal(e.status, 409);
      assert.equal(e.message, 'unavailable');
      assert.deepEqual(Object.keys(e), ['status']);
      return true;
    });
    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.calls[0].values, [owner, id]);
    assert.doesNotMatch(h.calls[0].query, /token_hash|checksum|path|state\s*=\s*'retired'/);
  }
});

test('status database failures remain generic dependency errors rather than unavailable', async () => {
  const h = load(() => { throw new Error(`postgres://private/${path}/${checksum}`); });
  await assert.rejects(h.api.getR2UploadStatus(owner, id), error(503, 'dependency_unavailable'));
});

test('audit claim returns only the bounded path list and parameterizes epoch and lease', async () => {
  const h = load(() => [{ result: { paths: [path], lease_id: lease, cursor: path, token_hash: 'private' } }]);
  const page = await h.api.claimR2MarkerAudit(contract.epoch, lease);
  assert.deepEqual(Object.keys(page), ['paths']);
  assert.deepEqual([...page.paths], [path]);
  assert.match(h.calls[0].query, /SELECT public\.mail_r2_claim_audit\(/);
  assert.deepEqual(h.calls[0].values, [contract.epoch, lease]);
});

test('audit empty page is a granted page, while busy or not-due returns null', async () => {
  for (const busy of [true, false]) {
    const h = load(() => [{ result: busy ? { busy: true } : { paths: [] } }]);
    const page = await h.api.claimR2MarkerAudit(contract.epoch, lease);
    if (busy) assert.equal(page, null);
    else assert.equal(page.paths.length, 0);
    assert.equal(h.calls.length, 1);
  }
});

test('audit claims reject oversized, unordered, duplicate and non-fenced authority results', async () => {
  const nextPath = 'outgoing-fenced/v1/55555555-5555-4555-8555-555555555555';
  for (const result of [{}, { paths: 'private' }, { paths: Array(101).fill(path) }, { paths: [`mail/${owner}/${id}`] },
    { paths: [null] }, { paths: [path, path] }, { paths: [nextPath, path] }]) {
    const h = load(() => [{ result }]);
    await assert.rejects(h.api.claimR2MarkerAudit(contract.epoch, lease), error(503, 'dependency_unavailable'));
  }
});

test('audit finish parameterizes partial progress, no-progress timeouts and empty-page completion', async () => {
  const h = load(() => [{ result: { ok: true } }]);
  await h.api.finishR2MarkerAudit(contract.epoch, lease, { lastPath: path, scanned: 1, missing: 1, unexpected: 0, complete: false });
  await h.api.finishR2MarkerAudit(contract.epoch, lease, { scanned: 0, missing: 0, unexpected: 0, complete: false });
  await h.api.finishR2MarkerAudit(contract.epoch, lease, { scanned: 0, missing: 0, unexpected: 0, complete: true });
  assert.match(h.calls[0].query, /SELECT public\.mail_r2_finish_audit\(/);
  assert.deepEqual(h.calls[0].values, [contract.epoch, lease, path, 1, 1, 0, false]);
  assert.deepEqual(h.calls[1].values, [contract.epoch, lease, null, 0, 0, 0, false]);
  assert.deepEqual(h.calls[2].values, [contract.epoch, lease, null, 0, 0, 0, true]);
});

test('audit finish validates bounded progress and cannot complete a nonempty page', async () => {
  const h = load();
  const base = { lastPath: path, scanned: 1, missing: 0, unexpected: 0, complete: false };
  for (const result of [null, { ...base, scanned: -1 }, { ...base, scanned: 101 }, { ...base, scanned: 1.5 },
    { ...base, missing: -1 }, { ...base, missing: 2 }, { ...base, missing: 1, unexpected: 1 },
    { ...base, unexpected: NaN }, { ...base, complete: 'false' }, { ...base, complete: true },
    { ...base, lastPath: undefined }, { ...base, lastPath: 'private/key' }, { ...base, scanned: 0 }]) {
    await assert.rejects(h.api.finishR2MarkerAudit(contract.epoch, lease, result), error(400, 'invalid_metadata'));
  }
  assert.equal(h.calls.length, 0);
});

test('stale or expired audit finishes propagate only bounded unavailable without retries', async () => {
  const h = load(() => [{ result: { error: 'unavailable', lease_id: lease, path } }]);
  await assert.rejects(h.api.finishR2MarkerAudit(contract.epoch, lease, { lastPath: path, scanned: 1, missing: 0, unexpected: 0, complete: false }), error(409, 'unavailable'));
  assert.equal(h.calls.length, 1);
});

const health = { activeObjects: '3', unreferencedBytes: '123', pendingRetirements: '2', oldestPendingSeconds: '901',
  markerSlots: '8', confirmedMarkers: '5', missingMarkers: '1', unexpectedMarkers: '2', lastAuditCompletedAt: '2026-12-27T12:00:00+00:00' };

test('upload health returns only numeric aggregates and completion timestamp, never private fields', async () => {
  const h = load(() => [{ result: { ...health, path, checksum, user_id: owner, cursor: path, lease_id: lease, token_hash: 'private' } }]);
  const result = await h.api.getR2UploadHealth(contract.epoch);
  assert.deepEqual(Object.keys(result), Object.keys(health));
  for (const key of Object.keys(health).filter(key => key !== 'lastAuditCompletedAt')) assert.equal(result[key], Number(health[key]));
  assert.equal(result.lastAuditCompletedAt, health.lastAuditCompletedAt);
  assert.match(h.calls[0].query, /SELECT public\.mail_r2_health\(/);
  assert.deepEqual(h.calls[0].values, [contract.epoch]);
  assert.doesNotMatch(h.calls[0].query, /path|checksum|token|user_id|lease/);
});

test('health supports an empty epoch with no completed audit and rejects malformed dependency values', async () => {
  const empty = Object.fromEntries(Object.keys(health).map(key => [key, key === 'lastAuditCompletedAt' ? null : 0]));
  const h = load(() => [{ result: empty }]);
  const result = await h.api.getR2UploadHealth(contract.epoch);
  assert.equal(result.lastAuditCompletedAt, null);
  assert.equal(result.markerSlots, 0);
  for (const update of [{ activeObjects: -1 }, { missingMarkers: 'private' }, { markerSlots: null },
    { unreferencedBytes: Number.MAX_SAFE_INTEGER + 1 }, { lastAuditCompletedAt: path }, { lastAuditCompletedAt: undefined }]) {
    const bad = load(() => [{ result: { ...health, ...update } }]);
    await assert.rejects(bad.api.getR2UploadHealth(contract.epoch), error(503, 'dependency_unavailable'));
  }
});

test('audit and health epoch/lease validation and dependency failures never echo payloads', async () => {
  const h = load();
  const progress = { scanned: 0, missing: 0, unexpected: 0, complete: true };
  for (const epoch of ['', 'preview\n', 'bad key', 'x'.repeat(201)]) {
    await assert.rejects(h.api.claimR2MarkerAudit(epoch, lease), error(403, 'invalid_context'));
    await assert.rejects(h.api.finishR2MarkerAudit(epoch, lease, progress), error(403, 'invalid_context'));
    await assert.rejects(h.api.getR2UploadHealth(epoch), error(403, 'invalid_context'));
  }
  await assert.rejects(h.api.claimR2MarkerAudit(contract.epoch, 'not-a-uuid'), error(400, 'invalid_metadata'));
  await assert.rejects(h.api.finishR2MarkerAudit(contract.epoch, 'not-a-uuid', progress), error(400, 'invalid_metadata'));
  assert.equal(h.calls.length, 0);
  const failing = load(() => { throw new Error(`private/provider/${path}/${checksum}`); });
  await assert.rejects(failing.api.claimR2MarkerAudit(contract.epoch, lease), error(503, 'dependency_unavailable'));
  await assert.rejects(failing.api.finishR2MarkerAudit(contract.epoch, lease, progress), error(503, 'dependency_unavailable'));
  await assert.rejects(failing.api.getR2UploadHealth(contract.epoch), error(503, 'dependency_unavailable'));
});
