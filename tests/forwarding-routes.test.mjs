import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const userId = '11111111-1111-4111-8111-111111111111';
function load(relativePath, mocks, env = {}) {
  const filename = fileURLToPath(new URL(relativePath, import.meta.url));
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename,
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, Response, URL, process: { env }, console: { error() {}, warn() {}, info() {} },
    require(name) { if (!(name in mocks)) throw new Error(`Unexpected import: ${name}`); return mocks[name]; },
  }, { filename });
  return exports;
}

function forwardingHarness({ authenticated = true, profileExists = true, ensureFails = false, dnsFails = false, updateFails = false } = {}) {
  const calls = { profileReads: 0, profileUpdates: 0, ensure: 0, recipients: 0, mx: 0 };
  const profile = { alias: 'alice', email: 'alice@example.test', forward_to: null };
  const client = { from() {
    const builder = {
      select() { return builder; },
      update() { calls.profileUpdates++; return builder; },
      eq() { return builder; },
      single: async () => { calls.profileReads++; return profileExists ? { data: profile, error: null } : { data: null, error: new Error('missing') }; },
      then(resolve, reject) { return Promise.resolve({ error: updateFails ? new Error('mock db outage') : null }).then(resolve, reject); },
    };
    return builder;
  } };
  const mocks = {
    'next/server': { NextResponse: { json: (data, init) => Response.json(data, init) } },
    '@/lib/auth/server': { auth: { getSession: async () => ({ data: authenticated ? { user: { id: userId, email: 'alice@example.test' } } : null }) }, getAuthToken: async () => ({ data: { token: 'mock-user-token' }, error: null }) },
    '@/lib/neon/client': { createAuthedClient: token => { assert.equal(token, 'mock-user-token'); return client; } },
    '@/lib/neon/profiles': { ensureProfileForAuthUser: async () => {} },
    '@/lib/cloudflare': {
      ensureForwardEmailAlias: async () => { calls.ensure++; return ensureFails ? { success: false, error: 'mock DNS failure' } : { success: true }; },
      setForwardEmailAliasRecipients: async () => { calls.recipients++; return dnsFails ? { success: false, error: 'mock DNS update failure' } : { success: true }; },
      ensureForwardEmailMXRecords: async () => { calls.mx++; return { success: true }; }, listForwardEmailDNS: async () => ({ success: true, records: [] }),
    },
    '@/lib/forward-email-rules': { isEmailForwardingTarget: value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), MAX_FORWARD_EMAIL_RECIPIENTS: 5, parseForwardEmailRecords: () => [] },
    '@/lib/alias-invitations': { ALIAS_INVITATION_COOKIE: 'alias-invitation', consumeAliasInvitation: async () => false, hashAliasInvitationToken: value => value },
    '@/lib/neon/server': { sql: async () => [] },
  };
  const api = load('../src/app/api/forwarding/route.ts', mocks, { NEXT_PUBLIC_APEX_DOMAIN: 'example.test' });
  const post = body => api.POST(new Request('https://mail.example.test/api/forwarding', { method: 'POST', body: JSON.stringify(body) }));
  return { api, calls, post };
}

test('forwarding route rejects unauthenticated requests before profile or DNS access', async () => {
  const h = forwardingHarness({ authenticated: false });
  const response = await h.post({ recipients: ['target@example.test'] });
  assert.equal(response.status, 401);
  assert.equal(h.calls.profileReads, 0);
  assert.equal(h.calls.ensure, 0);
});

test('forwarding route validates destinations before provider or profile updates', async () => {
  const h = forwardingHarness();
  const response = await h.post({ recipients: ['not-an-email'] });
  assert.equal(response.status, 400);
  assert.equal(h.calls.profileReads, 0);
  assert.equal(h.calls.ensure, 0);
  assert.equal(h.calls.profileUpdates, 0);
});

test('forwarding route normalizes destinations and persists them after DNS succeeds', async () => {
  const h = forwardingHarness();
  const response = await h.post({ recipients: ['Target@outside.test', 'target@outside.test'] });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).recipients, ['target@outside.test']);
  assert.equal(h.calls.ensure, 1);
  assert.equal(h.calls.recipients, 1);
  assert.equal(h.calls.mx, 1);
  assert.equal(h.calls.profileUpdates, 1);
});

test('forwarding route reports provider DNS failures without persisting uncommitted destinations', async () => {
  const h = forwardingHarness({ dnsFails: true });
  const response = await h.post({ recipients: ['Target@outside.test'] });
  assert.equal(response.status, 502);
  assert.equal(h.calls.ensure, 1);
  assert.equal(h.calls.recipients, 1);
  assert.equal(h.calls.profileUpdates, 0);
});

test('forwarding route reports profile sync failure after DNS update', async () => {
  const h = forwardingHarness({ updateFails: true });
  const response = await h.post({ recipients: ['Target@outside.test'] });
  assert.equal(response.status, 500);
  assert.equal(h.calls.ensure, 1);
  assert.equal(h.calls.recipients, 1);
  assert.equal(h.calls.mx, 1);
  assert.equal(h.calls.profileUpdates, 1);
});

test('forwarding route returns provider provisioning failure without updating the profile', async () => {
  const h = forwardingHarness({ ensureFails: true });
  const response = await h.post({ recipients: ['target@outside.test'] });
  assert.equal(response.status, 502);
  assert.equal(h.calls.profileReads, 1);
  assert.equal(h.calls.ensure, 1);
  assert.equal(h.calls.recipients, 0);
  assert.equal(h.calls.profileUpdates, 0);
});

function aliasAvailabilityHarness({ sqlFails = false, dnsFails = false } = {}) {
  const calls = { sql: 0, dns: 0 };
  const mocks = {
    'next/server': { NextResponse: { json: (data, init) => Response.json(data, init) } },
    '@/lib/cloudflare': { listForwardEmailDNS: async () => { calls.dns++; return dnsFails ? { success: false, error: 'mock DNS unavailable' } : { success: true, records: [] }; } },
    '@/lib/alias-invitations': { ALIAS_INVITATION_COOKIE: 'invite', hashAliasInvitationToken: value => value },
    '@/lib/forward-email-rules': { isSimpleForwardingAlias: value => /^[a-z0-9.-]+$/.test(value), isEmailForwardingTarget: () => true, parseForwardEmailRecords: () => [] },
    '@/lib/neon/server': { sql: async () => { calls.sql++; if (sqlFails) throw new Error('mock SQL failure'); return []; } },
  };
  const api = load('../src/app/api/alias-availability/route.ts', mocks);
  return { api, calls };
}

test('alias availability rejects invalid aliases without SQL or DNS calls', async () => {
  const h = aliasAvailabilityHarness();
  const response = await h.api.GET({ nextUrl: new URL('https://mail.example.test/api/alias-availability?alias=%21') });
  assert.equal(response.status, 400);
  assert.equal(h.calls.sql, 0);
  assert.equal(h.calls.dns, 0);
});

test('alias availability reports database and DNS provider outages', async () => {
  const sql = aliasAvailabilityHarness({ sqlFails: true });
  assert.equal((await sql.api.GET({ nextUrl: new URL('https://mail.example.test/api/alias-availability?alias=alice') })).status, 500);
  const dns = aliasAvailabilityHarness({ dnsFails: true });
  assert.equal((await dns.api.GET({ nextUrl: new URL('https://mail.example.test/api/alias-availability?alias=alice') })).status, 503);
});
