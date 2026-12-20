import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as crypto from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';

const shared = 'https://mail.example.test/api/webhooks/incomingMail';
const token = 'AbCdEf01234567_-';
const current = `${shared}/${token}`;
const secretError = `Provider secret failure: token=${token}`;

function load(relativePath, mocks = {}) {
  const filename = fileURLToPath(new URL(relativePath, import.meta.url));
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, URL, Request, Response,
    process: { env: { NEXT_PUBLIC_SITE_URL: 'https://mail.example.test/' } },
    require(name) {
      if (!Object.hasOwn(mocks, name)) throw new Error(`Unexpected import: ${name}`);
      return mocks[name];
    },
  }, { filename });
  return exports;
}

function setup(options = {}) {
  const calls = { auth: 0, sql: [], list: 0, find: [], ensure: [] };
  const profiles = options.profiles ?? ['alice'];
  const records = (options.rules ?? [['alice', shared]]).map(([alias, destination], index) => ({
    id: `record-${index}`, type: 'TXT', name: 'example.test', ttl: 3600,
    content: `"forward-email=${alias}:${destination}"`,
  }));
  const failures = new Map(options.failures ?? []);
  const sql = async (strings, ...values) => {
    const query = strings.join('?').replace(/\s+/g, ' ');
    calls.sql.push({ query, values });
    if (query.startsWith('SELECT role FROM public.profiles')) {
      assert.deepEqual(values, ['admin-id']);
      return [{ role: options.role ?? 'admin' }];
    }
    if (query === 'SELECT alias FROM public.profiles ORDER BY alias') {
      return profiles.map(alias => ({ alias }));
    }
    if (query.startsWith('SELECT w.token FROM public.mail_webhook_endpoints')) {
      calls.find.push(values[0]);
      return (options.provisioned ?? profiles).includes(values[0]) ? [{ token }] : [];
    }
    throw new Error(`Unexpected SQL: ${query}`);
  };
  const endpoints = load('../src/lib/mail/webhook-endpoints.ts', {
    'server-only': {}, 'node:crypto': crypto, '@/lib/neon/server': { sql },
  });
  const api = load('../src/app/api/admin/webhooks/reconcile/route.ts', {
    '@/lib/auth/server': {
      auth: { getSession: async () => {
        calls.auth += 1;
        return { data: options.unauthenticated ? null : { user: { id: 'admin-id' } } };
      } },
    },
    '@/lib/neon/server': { sql },
    '@/lib/forward-email-rules': load('../src/lib/forward-email-rules.ts'),
    '@/lib/mail/webhook-endpoints': endpoints,
    '@/lib/cloudflare': {
      listForwardEmailDNS: async () => {
        calls.list += 1;
        return options.dnsFailure ? { success: false, error: secretError } : { success: true, records };
      },
      ensureForwardEmailAlias: async alias => {
        calls.ensure.push(alias);
        const failure = failures.get(alias);
        if (failure === 'throw') throw new Error(secretError);
        if (failure === 'return') return { success: false, error: secretError };
        // Simulate the DNS service committing a successful write for the next request.
        const record = records.find(record => record.content.includes(`=${alias}:`));
        assert.ok(record, `Unexpected reconciliation of ${alias}`);
        record.content = `"forward-email=${alias}:${current}"`;
        return { success: true, record: { ...record, token, providerDetail: secretError } };
      },
    },
  });
  assert.equal(typeof api.POST, 'function');
  return {
    calls, records, failures,
    invoke: (origin = 'https://mail.example.test') => api.POST(new Request('https://mail.example.test/api/admin/webhooks/reconcile', {
      method: 'POST', headers: origin === null ? {} : { origin },
    })),
  };
}

async function result(response, status, expected) {
  assert.equal(response.status, status);
  const text = await response.text();
  assert.equal(text.includes(token), false, 'Response must not disclose routing tokens');
  assert.equal(text.includes(secretError), false, 'Response must not disclose provider errors');
  assert.equal(text.includes(shared), false, 'Response must not disclose webhook URLs');
  assert.deepEqual(JSON.parse(text), expected);
}

test('unauthenticated reconciliation returns 401 before database or DNS access', async () => {
  const h = setup({ unauthenticated: true });
  await result(await h.invoke(), 401, { error: 'Unauthorized' });
  assert.equal(h.calls.auth, 1);
  assert.equal(h.calls.sql.length, 0);
  assert.equal(h.calls.list, 0);
  assert.deepEqual(h.calls.ensure, []);
});

test('non-admin reconciliation returns 403 before DNS access', async () => {
  const h = setup({ role: 'user' });
  await result(await h.invoke(), 403, { error: 'Forbidden' });
  assert.equal(h.calls.sql.length, 1);
  assert.equal(h.calls.list, 0);
  assert.deepEqual(h.calls.ensure, []);
});

test('cross-origin reconciliation returns 403 before authentication or side effects', async () => {
  const h = setup();
  await result(await h.invoke('https://attacker.test'), 403, { error: 'Forbidden' });
  assert.equal(h.calls.auth, 0);
  assert.equal(h.calls.sql.length, 0);
  assert.equal(h.calls.list, 0);
  assert.deepEqual(h.calls.ensure, []);
});

test('DNS list failure returns a sanitized 502 without enumerating profiles', async () => {
  const h = setup({ dnsFailure: true });
  await result(await h.invoke(), 502, { error: 'Unable to list DNS rules' });
  assert.equal(h.calls.list, 1);
  assert.equal(h.calls.sql.length, 1);
  assert.deepEqual(h.calls.find, []);
  assert.deepEqual(h.calls.ensure, []);
});

test('reconciliation iterates only profiles and skips profiles lacking DNS rules', async () => {
  const h = setup({
    profiles: ['alice', 'missing'],
    rules: [['alice', shared], ['dns-only', shared]],
    provisioned: [],
  });
  const dnsOnly = structuredClone(h.records[1]);
  const response = await h.invoke();
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  await result(response, 200, { success: true, results: [
    { alias: 'alice', status: 'reconciled' },
    { alias: 'missing', status: 'skipped_no_dns_rule' },
  ] });
  assert.deepEqual(h.calls.find, ['alice']);
  assert.deepEqual(h.calls.ensure, ['alice']);
  assert.deepEqual(h.records[1], dnsOnly, 'DNS-only alias must remain untouched');
});

test('already-current alias skips reconciliation despite external forwarding destinations', async () => {
  const h = setup({ rules: [
    ['alice', current], ['alice', 'archive@external.test'],
    ['alice', 'https://third-party.test/api/webhooks/incomingMail'],
  ] });
  await result(await h.invoke(), 200, { success: true, results: [{ alias: 'alice', status: 'already_reconciled' }] });
  assert.deepEqual(h.calls.find, ['alice']);
  assert.deepEqual(h.calls.ensure, []);
});

test('current URL plus stale app destination still requires reconciliation', async () => {
  const h = setup({ rules: [['alice', current], ['alice', shared]] });
  await result(await h.invoke(), 200, { success: true, results: [{ alias: 'alice', status: 'reconciled' }] });
  assert.deepEqual(h.calls.ensure, ['alice']);
});

test('mixed success and returned/thrown failures yield sanitized 207 and continue processing', async () => {
  const h = setup({
    profiles: ['alice', 'bob', 'carol', 'dave'],
    rules: ['alice', 'bob', 'carol', 'dave'].map(alias => [alias, shared]),
    failures: [['bob', 'return'], ['carol', 'throw']],
  });
  const response = await h.invoke();
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  await result(response, 207, { success: false, results: [
    { alias: 'alice', status: 'reconciled' },
    { alias: 'bob', status: 'failed' },
    { alias: 'carol', status: 'failed' },
    { alias: 'dave', status: 'reconciled' },
  ] });
  assert.deepEqual(h.calls.ensure, ['alice', 'bob', 'carol', 'dave']);
});

test('rerun continues failed work and skips aliases made current by the prior run', async () => {
  const h = setup({
    profiles: ['alice', 'bob'], rules: [['alice', shared], ['bob', shared]],
    failures: [['bob', 'return']],
  });
  await result(await h.invoke(), 207, { success: false, results: [
    { alias: 'alice', status: 'reconciled' }, { alias: 'bob', status: 'failed' },
  ] });
  h.failures.clear();
  h.calls.ensure.length = 0;
  await result(await h.invoke(), 200, { success: true, results: [
    { alias: 'alice', status: 'already_reconciled' }, { alias: 'bob', status: 'reconciled' },
  ] });
  assert.deepEqual(h.calls.ensure, ['bob']);
  assert.equal(h.calls.list, 2);
});
