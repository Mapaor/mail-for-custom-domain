import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash, createHmac, webcrypto } from 'node:crypto';
import ts from 'typescript';

const { outputText } = ts.transpileModule(fs.readFileSync(new URL('../src/lib/mail/r2-service-auth.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const api = {};
vm.runInNewContext(outputText, { exports: api, crypto: webcrypto, Headers, URL, TextEncoder, Uint8Array });
const input = { secret: 's'.repeat(32), method: 'POST', path: '/api/internal/r2-conformance/admit',
  body: JSON.stringify({ version: 1, uploadId: 'opaque', token: 'not-a-service-secret' }),
  audience: 'https://preview.example.test', timestamp: 1800000000,
  requestId: '11111111-1111-4111-8111-111111111111' };
const verify = (headers, changes = {}) => api.verifyR2ServiceRequest({ ...input, headers, now: input.timestamp, ...changes });

test('WebCrypto signing matches the exact versioned canonical HMAC wire format', async () => {
  const headers = await api.signR2ServiceRequest(input);
  const canonical = JSON.stringify([1, 'POST', input.path, input.audience, String(input.timestamp), input.requestId,
    createHash('sha256').update(input.body, 'utf8').digest('hex')]);
  assert.equal(headers.get('x-r2-signature'), createHmac('sha256', input.secret).update(canonical, 'utf8').digest('hex'));
  assert.deepEqual([...headers.keys()].sort(), ['x-r2-audience', 'x-r2-request-id', 'x-r2-signature', 'x-r2-timestamp', 'x-r2-version']);
  assert.equal(headers.get('x-r2-version'), '1');
  assert.equal(headers.get('x-r2-timestamp'), String(input.timestamp));
  assert.equal(headers.get('x-r2-request-id'), input.requestId);
  assert.equal(headers.get('x-r2-audience'), input.audience);
  assert.equal(await verify(headers), true);
  assert.equal(await verify(headers, { method: 'post' }), true);
  assert.equal(headers.has('authorization'), false);
  assert.equal([...headers.values()].some(value => value.includes(input.secret)), false);
});

test('permits only fixed admission and cleanup paths and binds signatures to the exact path', async () => {
  assert.equal(api.R2_ADMISSION_PATH, '/api/internal/r2-conformance/admit');
  assert.equal(api.R2_CLEANUP_PATH, '/api/internal/r2-conformance/cleanup');
  const body = JSON.stringify({ version: 1, epoch: 'isolated-preview-v1', audience: input.audience });
  const cleanup = { ...input, path: api.R2_CLEANUP_PATH, body };
  const headers = await api.signR2ServiceRequest(cleanup);
  const canonical = JSON.stringify([1, 'POST', cleanup.path, cleanup.audience, String(cleanup.timestamp), cleanup.requestId,
    createHash('sha256').update(body, 'utf8').digest('hex')]);
  assert.equal(headers.get('x-r2-signature'), createHmac('sha256', cleanup.secret).update(canonical, 'utf8').digest('hex'));
  assert.equal(await verify(headers, { path: cleanup.path, body }), true);
  assert.equal(await verify(headers, { body }), false);
  assert.equal(await verify(await api.signR2ServiceRequest({ ...input, body }), { path: cleanup.path, body }), false);
  assert.equal(await verify(headers, { path: cleanup.path, body: `${body} ` }), false);
  for (const path of ['/arbitrary', '/api/internal/r2-conformance/other', `${cleanup.path}/`, `${cleanup.path}?`,
    `${cleanup.path}?epoch=client`, `${cleanup.path}#fragment`, '/api/internal/r2-conformance/%63leanup',
    `https://other.example.test${cleanup.path}`]) {
    await assert.rejects(api.signR2ServiceRequest({ ...cleanup, path }), /Invalid R2 service request/);
    assert.equal(await verify(headers, { path, body }), false);
  }
});

test('sign defaults generate a fresh UUID and integer seconds; the 60-second skew is inclusive', async () => {
  const headers = await api.signR2ServiceRequest({ ...input, timestamp: undefined, requestId: undefined });
  const now = Math.floor(Date.now() / 1000);
  assert.match(headers.get('x-r2-request-id'), /^[0-9a-f-]{36}$/);
  assert.ok(Math.abs(Number(headers.get('x-r2-timestamp')) - now) <= 1);
  assert.equal(await api.verifyR2ServiceRequest({ ...input, headers, now }), true);
  const signed = await api.signR2ServiceRequest(input);
  for (const skew of [-60, 60]) assert.equal(await verify(signed, { now: input.timestamp + skew }), true);
  for (const skew of [-61, 61]) assert.equal(await verify(signed, { now: input.timestamp + skew }), false);
});

test('body, method, path, audience and secret tampering fail closed', async () => {
  const headers = await api.signR2ServiceRequest(input);
  for (const changes of [
    { body: `${input.body} ` }, { body: input.body.replace('opaque', 'changed') }, { method: 'PUT' },
    { path: `${input.path}?x=1` }, { path: `${input.path}/` }, { path: 'https://other.test' + input.path },
    { path: '/api/internal/r2-conformance/%61dmit' }, { audience: 'https://other.example.test' },
    { audience: `${input.audience}/` }, { secret: 'x'.repeat(32) },
  ]) assert.equal(await verify(headers, changes), false, JSON.stringify(changes));
});

test('rejects unknown service headers, duplicate values, malformed version, UUID, timestamp and signature', async () => {
  const signed = await api.signR2ServiceRequest(input);
  const variants = [
    ['x-r2-version', '2'], ['x-r2-version', '01'], ['x-r2-timestamp', `0${input.timestamp}`],
    ['x-r2-timestamp', '-1'], ['x-r2-timestamp', '1.5'], ['x-r2-timestamp', '1e9'],
    ['x-r2-timestamp', '9999999999999'], ['x-r2-request-id', 'not-a-uuid'],
    ['x-r2-request-id', '11111111-1111-0111-8111-111111111111'], ['x-r2-audience', `${input.audience}, ${input.audience}`],
    ['x-r2-signature', signed.get('x-r2-signature').toUpperCase()], ['x-r2-signature', 'a'.repeat(63)],
    ['x-r2-signature', 'g'.repeat(64)], ['x-r2-unknown', '1'],
  ];
  for (const [name, value] of variants) {
    const headers = new Headers(signed); headers.set(name, value);
    assert.equal(await verify(headers), false, `${name}: ${value}`);
  }
  for (const name of signed.keys()) {
    const missing = new Headers(signed); missing.delete(name);
    assert.equal(await verify(missing), false, `missing ${name}`);
    const duplicate = new Headers(signed); duplicate.append(name, signed.get(name));
    assert.equal(await verify(duplicate), false, `duplicate ${name}`);
  }
  for (const now of [NaN, Infinity, -1, input.timestamp + 0.5]) assert.equal(await verify(signed, { now }), false);
});

test('validates minimum UTF-8 secret bytes, fixed HTTPS audience/path, body cap and signing inputs', async () => {
  const signed = await api.signR2ServiceRequest(input);
  for (const changes of [
    { secret: '' }, { secret: 's'.repeat(31) }, { secret: null }, { body: 'a'.repeat(16385) },
    { body: 'é'.repeat(8193) }, { audience: 'http://preview.example.test' },
    { audience: 'https://user:pass@preview.example.test' }, { audience: `${input.audience}/` },
    { audience: `${input.audience}?a=b` }, { path: '/not-admission' }, { method: 'POST\n' },
    { timestamp: null }, { timestamp: -1 }, { timestamp: 1.5 }, { timestamp: NaN }, { timestamp: 1000000000000 },
        { requestId: null },
    { requestId: `${input.requestId}\n` }, { requestId: input.requestId.toUpperCase().replace('4111', '4AAA') },
  ]) {
    await assert.rejects(api.signR2ServiceRequest({ ...input, ...changes }), /Invalid R2 service request/);
    if (!('timestamp' in changes) && !('requestId' in changes)) assert.equal(await verify(signed, changes), false);
  }
  const unicode = { ...input, secret: 'é'.repeat(16), body: 'a'.repeat(16384) };
  const headers = await api.signR2ServiceRequest(unicode);
  assert.equal(await api.verifyR2ServiceRequest({ ...unicode, headers, now: input.timestamp }), true);
});
