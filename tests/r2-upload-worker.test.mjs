import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';
import ts from 'typescript';

function load(path, imports = {}) {
  const { outputText } = ts.transpileModule(fs.readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, crypto: webcrypto, Headers, Request, Response, URL, TextEncoder, TextDecoder,
    Uint8Array, ArrayBuffer, ReadableStream, WritableStream, AbortController, setTimeout, clearTimeout,
    require(name) { if (!(name in imports)) throw new Error(`Unexpected import: ${name}`); return imports[name]; } });
  return exports;
}
const auth = load('../src/lib/mail/r2-service-auth.ts');
const { createUploadWorker, default: defaultWorker } = load('../workers/r2-upload/src/index.ts', { '../../../src/lib/mail/r2-service-auth': auth });
const id = '11111111-1111-4111-8111-111111111111';
const admissionId = '22222222-2222-4222-8222-222222222222';
const objectId = '33333333-3333-4333-8333-333333333333';
const origin = 'https://reviewed-preview.example.test';
const workerOrigin = 'https://isolated-upload.example.test';
const endpoint = `${workerOrigin}/v1/uploads/${id}`;
const secret = 's'.repeat(32);
const token = 'A'.repeat(43);
const bytes = value => new TextEncoder().encode(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate) {
  for (let i = 0; i < 1000; i++) {
      if (predicate()) return;
      // Yield a timer turn as well as microtasks so WebCrypto's thread-pool callbacks can run.
      await new Promise(resolve => setTimeout(resolve, 1));
    }
  assert.fail('Expected stream checkpoint was not reached');
}
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function fakeClock() {
  const timers = new Map(); let id = 0;
  return { timers, setTimeout(callback, ms) { const key = ++id; timers.set(key, { callback, ms }); return key; },
    clearTimeout(key) { timers.delete(key); },
    fire(ms) { const entry = [...timers].find(([, timer]) => timer.ms === ms); assert.ok(entry, `No active ${ms}ms timer`);
      timers.delete(entry[0]); entry[1].callback(); } };
}
// Real Web Streams/backpressure with fixed-length accounting; not evidence about Cloudflare's implementation.
function fixedLength(length) {
  let count = 0;
  return new TransformStream({ transform(chunk, controller) {
    count += chunk.byteLength; if (count > length) throw new Error('overlong fixed stream'); controller.enqueue(chunk);
  }, flush() { if (count !== length) throw new Error('short fixed stream'); } });
}
function source(chunks, { holdEOF = false, error = false } = {}) {
  let controller; let index = 0;
  const state = { reads: 0, cancelled: false };
  state.stream = new ReadableStream({ start(c) { controller = c; }, pull(c) {
    state.reads++;
    if (index < chunks.length) { c.enqueue(chunks[index++]); return; }
    if (error) c.error(new Error('sensitive upstream error'));
    else if (!holdEOF) c.close();
  }, cancel() { state.cancelled = true; } }, { highWaterMark: 0 });
  state.close = () => controller.close();
  state.push = chunk => controller.enqueue(chunk);
  return state;
}
function request({ body = bytes('abc'), method = 'PUT', url = endpoint, headers = {}, signal } = {}) {
  const h = new Headers({ origin, authorization: `Bearer ${token}`, 'content-type': 'text/plain' });
  for (const [name, value] of Object.entries(headers)) { if (value === null) h.delete(name); else h.set(name, value); }
  return new Request(url, { method, headers: h, ...(body === null ? {} : { body, duplex: 'half' }), signal });
}
function preflight(headers = {}, extra = {}) {
  return request({ body: null, method: 'OPTIONS', headers: { authorization: null, 'content-type': null,
    'access-control-request-method': 'PUT', 'access-control-request-headers': 'Authorization, Content-Type', ...headers }, ...extra });
}
function harness(options = {}) {
  const clock = fakeClock();
  const expected = options.expected ?? bytes('abc');
  const grant = { version: 1, uploadId: id, admissionId, key: `outgoing-fenced/v1/${objectId}`, size: expected.length,
    contentType: 'text/plain', checksum: hash(expected), epoch: 'isolated-preview-v1', audience: origin, ...options.grant };
  const calls = { admissions: [], puts: [], committed: [], forwarded: [], fixedLengths: [], appConsumed: false, fetchAborted: false };
  const env = { UPLOAD_APP_ORIGIN: origin, UPLOAD_AUDIENCE: origin, ENVIRONMENT: 'preview',
    CLOUDFLARE_UPLOAD_SERVICE_SECRET: secret, CLOUDFLARE_UPLOAD_BUCKET_EPOCH: grant.epoch,
    CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS: origin,
    UPLOAD_BUCKET: { async put(key, body, opts) {
      calls.puts.push({ key, body, options: opts });
      if (options.put) return options.put({ key, body, options: opts, calls });
      if (options.conflict) return null;
      const chunks = [];
      if (body instanceof ArrayBuffer) chunks.push(new Uint8Array(body));
      else {
        const reader = body.getReader();
        try { while (true) { const next = await reader.read(); if (next.done) break;
          calls.forwarded.push(next.value); chunks.push(next.value); } }
        finally { reader.releaseLock(); }
      }
      const actual = Buffer.concat(chunks);
      if (hash(actual) !== opts.sha256) throw new Error('R2 checksum mismatch (not a stable provider error code)');
      calls.committed.push(actual);
      return { key };
    } }, ...options.env };
  const worker = createUploadWorker({ setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    createFixedLengthStream(length) { calls.fixedLengths.push(length); return fixedLength(length); },
    async fetch(url, init) {
      calls.admissions.push({ url, ...init });
      assert.equal(url, origin + auth.R2_ADMISSION_PATH);
      assert.equal(init.redirect, 'error'); assert.equal(init.method, 'POST'); assert.equal(init.credentials, 'omit');
      init.signal.addEventListener('abort', () => { calls.fetchAborted = true; });
      assert.equal(await auth.verifyR2ServiceRequest({ secret, method: init.method, path: auth.R2_ADMISSION_PATH,
        body: init.body, headers: init.headers, audience: origin }), true);
      assert.equal(init.headers.get('content-type'), 'application/json');
      assert.equal(init.headers.has('authorization'), false);
      assert.equal(init.body, JSON.stringify({ version: 1, uploadId: id, token, contentType: 'text/plain',
        epoch: env.CLOUDFLARE_UPLOAD_BUCKET_EPOCH, audience: origin }));
      if (options.admit) return options.admit({ url, init, calls, grant });
      if (calls.appConsumed) return Response.json({ error: 'never expose this service message' }, { status: 409 });
      calls.appConsumed = true;
      return Response.json(grant);
    }, ...options.dependencies });
  return { worker, calls, env, grant, clock, run: req => worker.fetch(req ?? request(), env) };
}
function scheduledHarness(options = {}) {
  const cleanupCalls = [];
  const h = harness({ env: options.env, dependencies: { async fetch(url, init) {
    cleanupCalls.push({ url, ...init });
    return options.fetch ? options.fetch(url, init) : new Response(null, { status: 204 });
  } } });
  return { ...h, cleanupCalls, scheduled: controller => h.worker.scheduled(controller ?? { cron: '* * * * *' }, h.env) };
}
async function expectStatus(h, req, status, admissions = 0, puts = 0) {
  const response = await h.run(req);
  assert.equal(response.status, status);
  assert.equal(h.calls.admissions.length, admissions);
  assert.equal(h.calls.puts.length, puts);
  assert.equal(response.headers.get('vary'), 'Origin');
  assert.equal(response.headers.get('access-control-allow-credentials'), null);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const text = await response.text();
  assert.ok(text.length < 100);
  for (const value of [token, secret, h.grant.key, admissionId]) assert.equal(text.includes(value), false);
  if (status !== 204) assert.doesNotThrow(() => JSON.parse(text));
  assert.equal(h.clock.timers.size, 0);
  return response;
}

test('optional Preview protection bypass is forwarded only on server-to-server admission and recovery', async () => {
  const bypass = 'private-preview-protection-token';
  const h = harness({ env: { VERCEL_AUTOMATION_BYPASS_SECRET: bypass } });
  const response = await h.run();
  assert.equal(response.status, 200);
  assert.equal(h.calls.admissions[0].headers.get('x-vercel-protection-bypass'), bypass);
  assert.equal(h.calls.admissions[0].body.includes(bypass), false);
  assert.equal((await response.text()).includes(bypass), false);
  const cron = scheduledHarness({ env: { VERCEL_AUTOMATION_BYPASS_SECRET: bypass } });
  await cron.scheduled();
  assert.equal(cron.cleanupCalls[0].headers.get('x-vercel-protection-bypass'), bypass);
  for (const bad of ['', 'bad\r\nheader']) {
    const denied = harness({ env: { VERCEL_AUTOMATION_BYPASS_SECRET: bad } });
    assert.equal((await denied.run()).status, 503);
    assert.equal(denied.calls.admissions.length, 0);
  }
});

test('default scheduled handler signs only the fixed cleanup envelope, independent of event parameters', async () => {
  assert.equal(typeof defaultWorker.scheduled, 'function');
  const responseBody = source([], { holdEOF: true });
  const appOrigin = 'https://fixed-preview-service.example.test';
  const h = scheduledHarness({ env: { UPLOAD_APP_ORIGIN: appOrigin },
    fetch() { return new Response(responseBody.stream, { status: 200 }); } });
  await h.scheduled({ cron: '* * * * *', url: 'https://client.example.test/other?key=client',
    epoch: 'client-epoch', audience: 'https://client.example.test', body: { key: 'client' } });
  assert.equal(h.cleanupCalls.length, 1);
  const call = h.cleanupCalls[0];
  assert.equal(call.url, appOrigin + '/api/internal/r2-conformance/cleanup');
  assert.equal(call.method, 'POST'); assert.equal(call.redirect, 'error'); assert.equal(call.credentials, 'omit');
  assert.equal(call.body, JSON.stringify({ version: 1, epoch: h.env.CLOUDFLARE_UPLOAD_BUCKET_EPOCH, audience: origin }));
  assert.equal(call.headers.get('content-type'), 'application/json');
  assert.equal(call.headers.has('authorization'), false); assert.equal(call.headers.has('cookie'), false);
  assert.equal(await auth.verifyR2ServiceRequest({ secret, method: call.method, path: auth.R2_CLEANUP_PATH,
    body: call.body, headers: call.headers, audience: origin }), true);
  assert.equal(await auth.verifyR2ServiceRequest({ secret, method: call.method, path: auth.R2_ADMISSION_PATH,
    body: call.body, headers: call.headers, audience: origin }), false);
  assert.equal(responseBody.reads, 0); assert.equal(responseBody.cancelled, true);
  assert.equal(h.calls.admissions.length, 0); assert.equal(h.calls.puts.length, 0);
  assert.deepEqual(h.calls.fixedLengths, []); assert.equal(h.clock.timers.size, 0);
  assert.equal(call.signal.aborted, false);
  for (const status of [201, 202, 204, 299]) {
    const accepted = scheduledHarness({ fetch() { return new Response(null, { status }); } });
    await accepted.scheduled(); assert.equal(accepted.cleanupCalls.length, 1); assert.equal(accepted.clock.timers.size, 0);
  }
});

test('scheduled cleanup fails closed on the same invalid Preview environment without making calls', async () => {
  for (const env of [{ ENVIRONMENT: 'production' }, { ENVIRONMENT: 'development' }, { ENVIRONMENT: '' },
    { UPLOAD_APP_ORIGIN: `${origin}/` }, { UPLOAD_APP_ORIGIN: 'http://insecure.example.test' }, { UPLOAD_AUDIENCE: '*' },
    { CLOUDFLARE_UPLOAD_SERVICE_SECRET: 's'.repeat(31) }, { CLOUDFLARE_UPLOAD_BUCKET_EPOCH: '' },
    { CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS: '*' }, { UPLOAD_BUCKET: null }]) {
    const h = scheduledHarness({ env });
    await assert.rejects(h.scheduled(), { message: 'r2_cleanup_unavailable' });
    assert.equal(h.cleanupCalls.length, 0); assert.equal(h.calls.puts.length, 0); assert.equal(h.clock.timers.size, 0);
  }
});

test('scheduled cleanup throws only a bounded generic failure for non-2xx or fetch errors without retry', async () => {
  for (const status of [300, 302, 400, 401, 403, 409, 429, 500, 503]) {
    const responseBody = source([bytes(`${secret} ${token} outgoing-fenced/v1/${objectId}`)], { holdEOF: true });
    const h = scheduledHarness({ fetch() { return new Response(responseBody.stream, { status,
      headers: { location: 'https://untrusted.example.test' } }); } });
    await assert.rejects(h.scheduled(), { message: 'r2_cleanup_unavailable' });
    assert.equal(h.cleanupCalls.length, 1); assert.equal(h.cleanupCalls[0].signal.aborted, true);
    assert.equal(responseBody.reads, 0); assert.equal(responseBody.cancelled, true);
    assert.equal(h.calls.puts.length, 0); assert.equal(h.clock.timers.size, 0);
  }
  const h = scheduledHarness({ fetch() { throw new Error(`private upstream failure ${secret} ${token}`); } });
  await assert.rejects(h.scheduled(), error => error.message === 'r2_cleanup_unavailable' && error.cause === undefined);
  assert.equal(h.cleanupCalls.length, 1); assert.equal(h.cleanupCalls[0].signal.aborted, true);
  assert.equal(h.clock.timers.size, 0);
});

test('scheduled cleanup has a deterministic 55-second bound and discards late responses', async () => {
  const gate = deferred(); const late = source([], { holdEOF: true });
  const h = scheduledHarness({ async fetch() { await gate.promise; return new Response(late.stream); } });
  const pending = assert.rejects(h.scheduled(), { message: 'r2_cleanup_unavailable' });
  await until(() => h.cleanupCalls.length === 1);
  assert.deepEqual([...h.clock.timers.values()].map(timer => timer.ms), [55000]);
  h.clock.fire(55000); await pending;
  assert.equal(h.cleanupCalls[0].signal.aborted, true); assert.equal(h.clock.timers.size, 0);
  gate.resolve(); await until(() => late.cancelled);
  assert.equal(late.reads, 0); assert.equal(h.cleanupCalls.length, 1); assert.equal(h.calls.puts.length, 0);
  const signingTimeout = scheduledHarness();
  const signing = assert.rejects(signingTimeout.scheduled(), { message: 'r2_cleanup_unavailable' });
  signingTimeout.clock.fire(55000); await signing; await tick();
  assert.equal(signingTimeout.cleanupCalls.length, 0); assert.equal(signingTimeout.clock.timers.size, 0);
});

test('cleanup is never publicly exposed through Worker fetch, including preflight or scheduler-like paths', async () => {
  for (const path of [auth.R2_CLEANUP_PATH, `${auth.R2_CLEANUP_PATH}?epoch=client`, '/cleanup', '/__scheduled']) {
    for (const method of ['GET', 'POST', 'PUT', 'OPTIONS']) {
      const h = scheduledHarness();
      await expectStatus(h, request({ method, body: null, url: workerOrigin + path }), 403);
      assert.equal(h.cleanupCalls.length, 0);
    }
  }
});

test('admission precedes any body read; one trusted create-only R2 write, bounded response and CORS', { timeout: 3000 }, async () => {
  const gate = deferred(); const src = source([bytes('a'), bytes('bc')]);
  const h = harness({ admit: async ({ grant }) => { await gate.promise; return Response.json(grant); } });
  const pending = h.run(request({ body: src.stream }));
  await until(() => h.calls.admissions.length === 1);
  assert.equal(src.reads, 0); assert.equal(h.calls.puts.length, 0);
  gate.resolve();
  const response = await pending;
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { version: 1, ok: true });
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  assert.equal(response.headers.get('access-control-expose-headers'), null);
  assert.equal(h.calls.puts.length, 1); assert.equal(h.calls.committed[0].toString(), 'abc');
  const put = h.calls.puts[0];
  assert.equal(put.key, h.grant.key); assert.equal(put.options.onlyIf.get('if-none-match'), '*');
  assert.deepEqual([...put.options.onlyIf], [['if-none-match', '*']]);
  assert.equal(put.options.sha256, hash(bytes('abc')));
  assert.equal(put.options.httpMetadata.contentType, 'text/plain');
  assert.deepEqual(Object.keys(put.options).sort(), ['httpMetadata', 'onlyIf', 'sha256']);
  assert.deepEqual(h.calls.fixedLengths, [3]); assert.equal(h.clock.timers.size, 0);
});

test('zero bytes require EOF before put(empty ArrayBuffer), including absent body', async () => {
  for (const body of [null, new Uint8Array(0)]) {
    const h = harness({ expected: bytes('') });
    await expectStatus(h, request({ body }), 200, 1, 1);
    assert.ok(h.calls.puts[0].body instanceof ArrayBuffer);
    assert.equal(h.calls.puts[0].body.byteLength, 0); assert.deepEqual(h.calls.fixedLengths, []);
  }
  const src = source([], { holdEOF: true }); const h = harness({ expected: bytes('') });
  const pending = h.run(request({ body: src.stream }));
  await until(() => src.reads > 0); assert.equal(h.calls.puts.length, 0);
  src.close(); assert.equal((await pending).status, 200); assert.equal(h.calls.puts.length, 1);
  const nonempty = harness({ expected: bytes('') });
  await expectStatus(nonempty, request({ body: bytes('x') }), 413, 1, 0);
});

test('N bytes without EOF forward at most N-1; EOF releases the last byte', async () => {
  const src = source([bytes('abc')], { holdEOF: true }); const h = harness();
  const pending = h.run(request({ body: src.stream }));
  await until(() => h.calls.forwarded.length === 1 && src.reads >= 2);
  assert.equal(Buffer.concat(h.calls.forwarded).toString(), 'ab'); assert.equal(h.calls.committed.length, 0);
  src.close(); assert.equal((await pending).status, 200); assert.equal(h.calls.committed[0].toString(), 'abc');
});

test('late N+1 cancels input, never forwards N bytes and never commits', async () => {
  const src = source([bytes('abc')], { holdEOF: true }); const h = harness();
  const pending = h.run(request({ body: src.stream }));
  await until(() => src.reads >= 2 && h.calls.forwarded.length > 0);
  src.push(bytes('x'));
  assert.equal((await pending).status, 413); assert.equal(src.cancelled, true);
  assert.equal(Buffer.concat(h.calls.forwarded).toString(), 'ab'); assert.equal(h.calls.committed.length, 0);
  assert.equal(h.calls.puts.length, 1); assert.equal(h.clock.timers.size, 0);
});

test('short, absent nonempty, overlong single chunk and short after split chunks cannot commit', async () => {
  for (const chunks of [[], [bytes('ab')], [bytes('abcd')], [bytes('a'), bytes('b')]]) {
    const h = harness(); const src = source(chunks);
    await expectStatus(h, request({ body: src.stream }), 413, 1, 1);
    assert.ok(Buffer.concat(h.calls.forwarded).length < 3); assert.equal(h.calls.committed.length, 0);
  }
  await expectStatus(harness(), request({ body: null }), 413, 1, 1);
});

test('one-byte file withholds its only byte until EOF; empty chunks do not break the gate', async () => {
  const src = source([bytes(''), bytes('a'), bytes('')], { holdEOF: true });
  const h = harness({ expected: bytes('a') }); const pending = h.run(request({ body: src.stream }));
  await until(() => src.reads >= 4); assert.equal(h.calls.forwarded.length, 0);
  src.close(); assert.equal((await pending).status, 200); assert.equal(h.calls.committed[0].toString(), 'a');
});

test('inclusive 4 MiB streams successfully using backpressure', async () => {
  const expected = new Uint8Array(4 * 1024 * 1024).fill(7);
  const chunks = Array.from({ length: 64 }, (_, index) => expected.subarray(index * 65536, (index + 1) * 65536));
  const h = harness({ expected });
  await expectStatus(h, request({ body: source(chunks).stream, headers: { 'content-length': String(expected.length) } }), 200, 1, 1);
  assert.equal(h.calls.committed[0].length, expected.length);
});

test('reserved digest is enforced; unknown R2 errors remain generic 503, not guessed from messages', async () => {
  const h = harness();
  await expectStatus(h, request({ body: bytes('abd') }), 503, 1, 1);
  assert.equal(h.calls.committed.length, 0);
  const broken = harness({ put() { throw new Error('checksum mismatch: ' + token); } });
  await expectStatus(broken, request(), 503, 1, 1);
});

test('conditional null and early R2 failure cancel a pump even when R2 never pulls', async () => {
  for (const opts of [{ conflict: true }, { put() { throw new Error('provider unavailable'); } }]) {
    const src = source([bytes('ab')], { holdEOF: true }); const h = harness(opts);
    await expectStatus(h, request({ body: src.stream }), opts.conflict ? 409 : 503, 1, 1);
    assert.equal(src.cancelled, true); assert.equal(h.calls.committed.length, 0);
  }
});

test('replay authority stays online: app consumes a grant once, even after R2 error or a lost admission', async () => {
  const h = harness();
  await expectStatus(h, request(), 200, 1, 1);
  await expectStatus(h, request(), 409, 2, 1);
  const broken = harness({ conflict: true });
  await expectStatus(broken, request(), 409, 1, 1);
  await expectStatus(broken, request(), 409, 2, 1);
  const lost = harness({ admit({ calls }) { if (calls.appConsumed) return Response.json({}, { status: 409 });
    calls.appConsumed = true; throw new Error('connection lost after atomic admission'); } });
  await expectStatus(lost, request(), 503, 1, 0);
  await expectStatus(lost, request(), 409, 2, 0);
});

test('all bounded admission failures are mapped without exposing app payloads; redirects never followed', async () => {
  for (const status of [401, 403, 409, 410, 413, 415, 422, 429, 301, 302, 400, 404, 500, 503]) {
    const h = harness({ admit() { return new Response('sensitive ' + token, { status, headers: { location: 'https://untrusted.example.test' } }); } });
    await expectStatus(h, request(), [401, 403, 409, 410, 413, 415, 422, 429].includes(status) ? status : 503, 1, 0);
  }
});

test('strictly validates every grant field, unknown fields, namespace, epoch and audience', async () => {
  for (const changes of [
    { version: 2 }, { uploadId: objectId }, { admissionId: 'bad' }, { admissionId: `${admissionId}\n` },
    { key: 'client-key' }, { key: `outgoing-fenced/v1/${objectId}\n` }, { key: `outgoing-fenced/v1/${objectId}/more` },
    { size: -1 }, { size: 1.5 }, { size: '3' }, { size: 4194305 }, { size: null },
    { contentType: 'TEXT/PLAIN' }, { contentType: 'text/plain; charset=utf-8' },
    { checksum: 'g'.repeat(64) }, { checksum: 'AB'.repeat(32) }, { checksum: 'a'.repeat(63) },
    { epoch: 'other' }, { audience: 'https://other.example.test' }, { extra: 'secret' },
  ]) {
    const h = harness({ admit({ grant }) { return Response.json({ ...grant, ...changes }); } });
    await expectStatus(h, request(), 503, 1, 0);
  }
  for (const field of ['version', 'uploadId', 'admissionId', 'key', 'size', 'contentType', 'checksum', 'epoch', 'audience']) {
    const h = harness({ admit({ grant }) { const copy = { ...grant }; delete copy[field]; return Response.json(copy); } });
    await expectStatus(h, request(), 503, 1, 0);
  }
  for (const value of [null, [], 'bad', 1]) {
    await expectStatus(harness({ admit() { return Response.json(value); } }), request(), 503, 1, 0);
  }
});

test('admission response is streamed with a 16 KiB cap, strict UTF-8/JSON and declared length', async () => {
  for (const response of [
    () => new Response('{broken', { headers: { 'content-type': 'application/json' } }),
    () => new Response(new Uint8Array([0xff]), { headers: { 'content-type': 'application/json' } }),
    () => new Response('{}', { headers: { 'content-type': 'text/plain' } }),
    () => new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': '16385' } }),
    () => new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': '3' } }),
    () => new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': '-1' } }),
  ]) await expectStatus(harness({ admit: response }), request(), 503, 1, 0);
  const src = source([new Uint8Array(8192), new Uint8Array(8193)], { holdEOF: true });
  const h = harness({ admit() { return new Response(src.stream, { headers: { 'content-type': 'application/json' } }); } });
  await expectStatus(h, request(), 503, 1, 0); assert.equal(src.cancelled, true);
  const exact = harness({ admit({ grant }) { const json = JSON.stringify(grant); return new Response(json.padEnd(16384, ' '),
    { headers: { 'content-type': 'application/json', 'content-length': '16384' } }); } });
  await expectStatus(exact, request(), 200, 1, 1);
});

test('Origin must exactly equal a reviewed HTTPS origin; errors carry safe CORS only for reviewed origins', async () => {
  for (const value of [null, 'null', '*', 'http://reviewed-preview.example.test', `${origin}/`, `${origin}.evil.test`,
    `${origin}:444`, origin.toUpperCase(), `${origin}, https://other.example.test`]) {
    const h = harness(); const response = await expectStatus(h, request({ headers: { origin: value } }), 403);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  }
  const h = harness(); const response = await expectStatus(h, request({ headers: { authorization: 'Bearer invalid' } }), 401);
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  const other = 'https://second-reviewed.example.test';
  const multiple = harness({ env: { CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS: `${origin}, ${other}` } });
  assert.equal((await multiple.run(preflight({ origin: other }))).headers.get('access-control-allow-origin'), other);
});

test('preflight permits only PUT with a narrow, nonduplicated header subset; never admits', async () => {
  for (const headers of ['Authorization, Content-Type', 'authorization', 'content-type', ' CONTENT-TYPE , AUTHORIZATION ']) {
    const h = harness(); const response = await expectStatus(h, preflight({ 'access-control-request-headers': headers }), 204);
    assert.equal(response.headers.get('access-control-allow-methods'), 'PUT, OPTIONS');
    assert.equal(response.headers.get('access-control-allow-headers'), 'Authorization, Content-Type');
    assert.equal(response.headers.get('access-control-max-age'), '300');
  }
  for (const headers of [
    { 'access-control-request-method': null }, { 'access-control-request-method': 'POST' },
    { 'access-control-request-method': 'put' }, { 'access-control-request-method': 'PUT, DELETE' },
    { 'access-control-request-headers': null }, { 'access-control-request-headers': '' },
    { 'access-control-request-headers': 'authorization, x-client-key' },
    { 'access-control-request-headers': 'authorization, authorization' },
    { 'access-control-request-headers': 'authorization,' }, { 'access-control-request-headers': '*' },
    { authorization: `Bearer ${token}` }, { cookie: 'session=private' }, { 'access-control-request-private-network': 'true' },
  ]) await expectStatus(harness(), preflight(headers), 403);
  await expectStatus(harness(), preflight({}, { body: bytes('x') }), 403);
});

test('method and path schemas, query/client keys, conditions and cookies are rejected before admission', async () => {
  for (const method of ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE']) {
    await expectStatus(harness(), request({ method, body: null }), 403);
  }
  for (const path of ['/v1/uploads', `/v1/uploads/${id}/`, `/v1/uploads/${id}?key=evil`,
    `/v1/uploads/${id}?`, `/v1/uploads/${id}#fragment`, '/v1/uploads/not-uuid',
    `/v1/uploads/%31${id.slice(1)}`, `/v1/uploads/${id.toUpperCase().replace('4111', '4AAA')}`]) {
    await expectStatus(harness(), request({ url: workerOrigin + path }), 403);
  }
  for (const headers of [{ cookie: 'secret' }, { 'if-none-match': '*' }, { 'content-range': 'bytes 0-2/3' },
    { range: 'bytes=0-2' }, { 'if-match': '*' }, { 'content-md5': 'client' }, { digest: 'client' },
    { 'access-control-request-method': 'PUT' }]) await expectStatus(harness(), request({ headers }), 403);
});

test('malformed bearer, noncanonical MIME, encoding and impossible lengths fail before admission', async () => {
  for (const value of [null, 'Basic abc', `bearer ${token}`, `Bearer ${'A'.repeat(42)}`, `Bearer ${'A'.repeat(44)}`,
    `Bearer ${'A'.repeat(42)}B`, `Bearer ${'A'.repeat(42)}=`, `Bearer ${token}, Bearer ${token}`]) {
    await expectStatus(harness(), request({ headers: { authorization: value } }), 401);
  }
  for (const headers of [{ 'content-type': null }, { 'content-type': 'TEXT/PLAIN' },
    { 'content-type': 'text/plain; charset=utf-8' }, { 'content-type': 'text/plain, text/html' },
    { 'content-encoding': 'gzip' }, { 'content-encoding': 'br' }, { 'content-encoding': 'Identity' },
    { 'content-encoding': 'identity, gzip' }]) await expectStatus(harness(), request({ headers }), 415);
  for (const value of ['-1', '1.5', '03', '3, 3', '4194305', '9007199254740993']) {
    await expectStatus(harness(), request({ headers: { 'content-length': value } }), 413);
  }
  await expectStatus(harness(), request({ headers: { 'content-length': '2' } }), 413, 1, 0);
  await expectStatus(harness(), request({ headers: { 'content-length': '3', 'content-encoding': 'identity' } }), 200, 1, 1);
});

test('preview-only configuration fails closed, including preflight; no request can inject bindings or factories', async () => {
  for (const env of [
    { ENVIRONMENT: 'production' }, { ENVIRONMENT: '' }, { ENVIRONMENT: 'development' },
    { UPLOAD_APP_ORIGIN: 'http://app.example.test' }, { UPLOAD_APP_ORIGIN: `${origin}/` },
    { UPLOAD_AUDIENCE: '*' }, { UPLOAD_AUDIENCE: 'http://app.example.test' },
    { CLOUDFLARE_UPLOAD_SERVICE_SECRET: 's'.repeat(31) }, { CLOUDFLARE_UPLOAD_BUCKET_EPOCH: '' },
    { CLOUDFLARE_UPLOAD_BUCKET_EPOCH: 'epoch\n' }, { CLOUDFLARE_UPLOAD_BUCKET_EPOCH: 'a'.repeat(201) },
    { CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS: '*' }, { CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS: `${origin},` },
    { CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS: `${origin},${origin}` },
    { CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS: 'https://user:pass@app.example.test' }, { UPLOAD_BUCKET: null },
  ]) {
    await expectStatus(harness({ env }), request(), 503);
    await expectStatus(harness({ env }), preflight(), 503);
  }
});

test('input stream errors and browser cancellation terminate work without retry or dangling rejection', async () => {
  const h = harness(); const src = source([bytes('ab')], { error: true });
  await expectStatus(h, request({ body: src.stream }), 503, 1, 1);
  assert.equal(h.calls.committed.length, 0);
  const ctrl = new AbortController(); const slow = source([bytes('ab')], { holdEOF: true }); const cancelled = harness();
  const pending = cancelled.run(request({ body: slow.stream, signal: ctrl.signal }));
  await until(() => slow.reads >= 2); ctrl.abort();
  assert.equal((await pending).status, 403); assert.equal(slow.cancelled, true); assert.equal(cancelled.clock.timers.size, 0);
  assert.equal(cancelled.calls.puts.length, 1); assert.equal(cancelled.calls.committed.length, 0);
  const already = new AbortController(); already.abort();
  await expectStatus(harness(), request({ signal: already.signal }), 403);
});

test('admission timeout covers fetch and streaming JSON; cancellation aborts its fetch', async () => {
  for (const phase of ['fetch', 'response']) {
    const stalled = source([], { holdEOF: true });
    const h = harness({ admit() { if (phase === 'fetch') return new Promise(() => {});
      return new Response(stalled.stream, { headers: { 'content-type': 'application/json' } }); } });
    const pending = h.run();
    await until(() => phase === 'fetch' ? h.calls.admissions.length === 1 : stalled.reads > 0);
    h.clock.fire(10000);
    assert.equal((await pending).status, 503); assert.equal(h.calls.puts.length, 0);
    assert.equal(h.calls.fetchAborted, true); assert.equal(h.clock.timers.size, 0);
    if (phase === 'response') assert.equal(stalled.cancelled, true);
  }
  const ctrl = new AbortController(); const h = harness({ admit() { return new Promise(() => {}); } });
  const pending = h.run(request({ signal: ctrl.signal }));
  await until(() => h.calls.admissions.length > 0); ctrl.abort();
  assert.equal((await pending).status, 403); assert.equal(h.calls.fetchAborted, true);
  assert.equal(h.calls.puts.length, 0); assert.equal(h.clock.timers.size, 0);
});

test('late admission responses after timeout are discarded, never used for a write', async () => {
  const gate = deferred(); const late = source([], { holdEOF: true });
  let entered = false;
  const h = harness({ async admit() { entered = true; await gate.promise;
    return new Response(late.stream, { headers: { 'content-type': 'application/json' } }); } });
  const pending = h.run(); await until(() => entered);
  h.clock.fire(10000); assert.equal((await pending).status, 503);
  gate.resolve(); await until(() => late.cancelled);
  assert.equal(late.reads, 0); assert.equal(h.calls.puts.length, 0); assert.equal(h.calls.admissions.length, 1);
  assert.equal(h.clock.timers.size, 0);
});

test('R2 backpressure stops upstream reads; total timeout cancels even a non-pulling provider', async () => {
  const src = source([bytes('a'), bytes('b'), bytes('c')], { holdEOF: true });
  const h = harness({ put() { return new Promise(() => {}); } });
  const pending = h.run(request({ body: src.stream }));
  await until(() => h.calls.puts.length > 0 && src.reads > 0); await tick();
  assert.equal(src.reads, 1); assert.equal(h.calls.committed.length, 0);
  assert.equal([...h.clock.timers.values()].some(timer => timer.ms === 10000), false);
  h.clock.fire(60000);
  assert.equal((await pending).status, 503); assert.equal(src.cancelled, true);
  assert.equal(h.calls.puts.length, 1); assert.equal(h.clock.timers.size, 0);
});

test('idle and total deadlines cover empty read, EOF wait, backpressure, and a whole hung R2 put', async () => {
  for (const expected of [bytes(''), bytes('abc')]) {
    const src = source([], { holdEOF: true }); const h = harness({ expected });
    const pending = h.run(request({ body: src.stream }));
    await until(() => src.reads > 0); h.clock.fire(10000);
    assert.equal((await pending).status, 503); assert.equal(src.cancelled, true);
    assert.equal(h.calls.committed.length, 0); assert.equal(h.clock.timers.size, 0);
  }
  const eof = source([bytes('abc')], { holdEOF: true }); const waiting = harness();
  const pendingEOF = waiting.run(request({ body: eof.stream }));
  await until(() => eof.reads >= 2); waiting.clock.fire(10000);
  assert.equal((await pendingEOF).status, 503); assert.equal(eof.cancelled, true);
  assert.equal(Buffer.concat(waiting.calls.forwarded).toString(), 'ab');
  for (const expected of [bytes(''), bytes('abc')]) {
    const h = harness({ expected, put() { return new Promise(() => {}); } });
    const pending = h.run(request({ body: expected }));
    await until(() => h.calls.puts.length > 0); h.clock.fire(60000);
    assert.equal((await pending).status, 503); assert.equal(h.clock.timers.size, 0); assert.equal(h.calls.puts.length, 1);
  }
  const h = harness({ put: async ({ body }) => { const reader = body.getReader();
    try { while (!(await reader.read()).done) { /* Fully consume but never acknowledge the write. */ } }
    finally { reader.releaseLock(); }
    return new Promise(() => {}); } });
  const pending = h.run(); await until(() => h.calls.puts.length > 0); await tick();
  h.clock.fire(60000); assert.equal((await pending).status, 503); assert.equal(h.clock.timers.size, 0);
});
