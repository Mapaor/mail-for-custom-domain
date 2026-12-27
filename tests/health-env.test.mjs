import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(relativePath, mocks, env, globals = {}) {
  const filename = fileURLToPath(new URL(relativePath, import.meta.url));
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, fileName: filename,
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, Response, URL, Buffer, AbortSignal, process: { env }, ...globals,
    require(name) { if (!(name in mocks)) throw new Error(`Unexpected import: ${name}`); return mocks[name]; },
  }, { filename });
  return exports;
}

const r2Names = [
  'CLOUDFLARE_R2_ACCOUNT_ID', 'CLOUDFLARE_R2_BUCKET',
  'CLOUDFLARE_R2_ACCESS_KEY_ID', 'CLOUDFLARE_R2_SECRET_ACCESS_KEY',
];
const r2Env = Object.fromEntries(r2Names.map((name, index) => [name, `r2-private-sentinel-${index}`]));
const adminPassword = 'health-admin-private-sentinel';
const webhookUrl = 'https://mail.example.test/api/webhooks/incoming/private-sentinel';
const healthyEnv = {
  HEALTH_ADMIN_PASSWORD: adminPassword,
  NEXT_PUBLIC_APEX_DOMAIN: 'example.test', NEXT_PUBLIC_SITE_URL: 'https://mail.example.test',
  CRON_SECRET: 'c'.repeat(64), BLOB_READ_WRITE_TOKEN: 'blob-private-sentinel',
  BLOB_WEBHOOK_PUBLIC_KEY: 'blob-public-key', BLOB_STORE_ID: 'blob-store',
  SMTP2GO_API_KEY: 'smtp-private-sentinel', RESEND_API_KEY: `re_${'r'.repeat(24)}`,
  CLOUDFLARE_API_KEY: 'dns-private-sentinel', CLOUDFLARE_ZONE_ID: 'test-zone',
  NEON_AUTH_BASE_URL: 'https://auth.example.test',
  NEON_JWKS_URL: 'https://auth.example.test/.well-known/jwks.json',
  NEON_DATA_API_URL: 'https://data.example.test/rest/v1',
  NEON_DATABASE_URL: 'postgresql://user:db-private-sentinel@db.example.test/mail',
  NEON_AUTH_COOKIE_SECRET: 'cookie-private-sentinel-'.repeat(2),
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: 'test-public-key', VAPID_PUBLIC_KEY: 'test-public-key',
  VAPID_PRIVATE_KEY: 'vapid-private-sentinel', SUPPORT_EMAIL: 'support@example.test',
  APP_LOCALE: 'en', ALLOW_AUTO_REGISTER: 'FALSE', ASK_PASSPHRASE: 'FALSE',
};
const dnsRecords = [
  { type: 'TXT', name: 'example.test', content: `forward-email=admin:${webhookUrl}` },
  { type: 'TXT', name: 'example.test', content: 'v=spf1 include:spf.smtp2go.com -all' },
  { type: 'TXT', name: '_dmarc.example.test', content: 'v=DMARC1; p=reject; adkim=s; aspf=s; rua=mailto:dmarc-reports@example.test' },
  { type: 'TXT', name: 'resend._domainkey.rs.example.test', content: 'p=test-public-key' },
  { type: 'CNAME', name: 'smtp._domainkey.example.test', content: 'dkim.smtp2go.net' },
  { type: 'CNAME', name: 'send.rs.example.test', content: 'send.forge.rmta.net' },
  { type: 'CNAME', name: 'rsend.rs.example.test', content: 'rsend-test.forge.rmta.net' },
];

function healthHarness(overrides = {}, { missingRelations = [] } = {}) {
  const env = { ...healthyEnv, ...overrides };
  const calls = { fetch: [], sql: [], webhook: 0, unexpected: [] };
  function unexpected(message) {
    calls.unexpected.push(message);
    throw new Error(message);
  }
  const policy = load('../src/lib/mail/attachment-policy.ts', {
    'server-only': {}, '@/lib/email-attachments': { DEFAULT_EMAIL_ATTACHMENT_BYTES: 1024 },
  }, env);
  const api = load('../src/app/api/health/env/route.ts', {
    'node:crypto': { timingSafeEqual },
    'next/server': { NextResponse: { json: (data, init) => Response.json(data, init) } },
    '@neondatabase/serverless': { neon: url => {
      assert.equal(url, healthyEnv.NEON_DATABASE_URL);
      return async strings => {
        const query = strings.join('?');
        calls.sql.push(query);
        if (query.includes('to_regclass')) {
          return [Object.fromEntries([...query.matchAll(/AS (\w+_exists)/g)].map(([, name]) => [name, !missingRelations.includes(name)]))];
        }
        if (query.includes('information_schema.columns')) return [{ table_name: 'mail_attachments' }, { table_name: 'mail_cleanup' }];
        if (query.includes('mailbox_exists')) return [{ mailbox_exists: true }];
        return unexpected(`Unexpected SQL: ${query}`);
      };
    } },
    '@/lib/push': { isPushConfigured: () => true },
    '@/lib/mail/webhook-endpoints': { findAliasWebhookUrl: async alias => {
      calls.webhook++;
      assert.equal(alias, 'admin');
      return webhookUrl;
    } },
    '@/lib/mail/attachment-policy': policy,
  }, env, {
    fetch: async input => {
      const url = new URL(input);
      calls.fetch.push(url.href);
      if (url.origin === 'https://api.cloudflare.com' && url.pathname === '/client/v4/zones/test-zone/dns_records') {
        return Response.json({ success: true, result: dnsRecords });
      }
      switch (url.href) {
        case 'https://api.smtp2go.com/v3/api_keys/permissions': return Response.json({ data: ['/email/send'] });
        case 'https://api.resend.com/domains?limit=1': return Response.json({ data: [] });
        case healthyEnv.NEON_JWKS_URL: return Response.json({ keys: [{ kty: 'RSA' }] });
        case 'https://data.example.test/rest/v1/': return Response.json({});
        case 'https://mail.example.test/api/health': return Response.json({ status: 'ok' });
        default: return unexpected(`Unexpected fetch: ${url.href}`);
      }
    },
  });
  async function get(authorization = `Bearer ${adminPassword}`) {
    const response = await api.GET(new Request('https://mail.example.test/api/health/env', {
      headers: authorization === null ? {} : { authorization },
    }));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(calls.unexpected, []);
    return { response, body: await response.json() };
  }
  return { get, calls };
}

function assertR2Statuses(body, status) {
  for (const name of r2Names) assert.equal(body.checks[name].status, status, name);
}

function withoutR2(body) {
  return { ...body, checks: Object.fromEntries(Object.entries(body.checks).filter(([name]) => !r2Names.includes(name))) };
}

function assertNoSecrets(body) {
  const serialized = JSON.stringify(body);
  const secrets = [adminPassword, webhookUrl, ...Object.values(r2Env), healthyEnv.CRON_SECRET,
    healthyEnv.BLOB_READ_WRITE_TOKEN, healthyEnv.SMTP2GO_API_KEY, healthyEnv.RESEND_API_KEY,
    healthyEnv.CLOUDFLARE_API_KEY, healthyEnv.NEON_DATABASE_URL, 'db-private-sentinel',
    healthyEnv.NEON_AUTH_COOKIE_SECRET, healthyEnv.VAPID_PRIVATE_KEY,
    'ingress-private-sentinel'];
  for (const secret of secrets) assert.equal(serialized.includes(secret), false, 'Response must not expose credentials');
}

test('health env requires admin authentication before any dependency calls and never caches responses', async () => {
  for (const password of [undefined, '', ' \t\n ']) {
    const h = healthHarness({ HEALTH_ADMIN_PASSWORD: password, ...r2Env });
    const { response, body } = await h.get();
    assert.equal(response.status, 503);
    assert.deepEqual(body, { error: 'Environment diagnostics are not configured' });
    assert.deepEqual(h.calls, { fetch: [], sql: [], webhook: 0, unexpected: [] });
    assertNoSecrets(body);
  }
  for (const authorization of [null, `Basic ${adminPassword}`, 'Bearer wrong', `Bearer ${'x'.repeat(adminPassword.length)}`]) {
    const h = healthHarness(r2Env);
    const { response, body } = await h.get(authorization);
    assert.equal(response.status, 401);
    assert.deepEqual(body, { error: 'Unauthorized' });
    assert.deepEqual(h.calls, { fetch: [], sql: [], webhook: 0, unexpected: [] });
    assertNoSecrets(body);
  }
});

for (const method of [undefined, 'vercel-blob']) {
  test(`health env keeps Blob health unchanged with optional R2 credentials (${method ?? 'default'})`, async () => {
    const baselineHarness = healthHarness({ STORAGE_METHOD: method });
    const { response, body: baseline } = await baselineHarness.get();
    assert.equal(response.status, 200);
    assert.equal(baseline.status, 'ok');
    assert.equal(baseline.checks.STORAGE_METHOD.status, 'valid');
    assertR2Statuses(baseline, 'not_applicable');
    assertNoSecrets(baseline);

    for (const value of ['', ' \t\n ', 'configured']) {
      const credentials = value === 'configured' ? r2Env : Object.fromEntries(r2Names.map(name => [name, value]));
      const h = healthHarness({ STORAGE_METHOD: method, ...credentials });
      const { body } = await h.get();
      assertR2Statuses(body, value === 'configured' ? 'configured' : 'not_applicable');
      assert.deepEqual(withoutR2(body), withoutR2(baseline));
      assert.deepEqual(h.calls, baselineHarness.calls);
      assertNoSecrets(body);
    }
  });
}

test('health diagnoses missing versioned-cleanup migration without exposing configuration values', async () => {
  const missing = healthHarness({}, { missingRelations: ['mail_r2_charges_exists'] });
  const { body } = await missing.get();
  assert.equal(body.status, 'degraded');
  assert.equal(body.otherChecks.mailR2ChargesView.status, 'missing');
  assertNoSecrets(body);
  const flag = healthHarness({ VERCEL_ENV: 'production', R2_UPLOAD_CONFORMANCE_ENABLED: 'false' });
  const invalid = (await flag.get()).body;
  assert.equal(invalid.status, 'degraded');
  assert.equal(invalid.checks.R2_UPLOAD_CONFORMANCE_ENABLED.status, 'invalid');
  assert.equal(invalid.checks.STORAGE_METHOD.status, 'invalid');
  assertNoSecrets(invalid);
});

test('health env reports R2 credential presence independently without validating or probing R2', async () => {
  for (const presentName of r2Names) {
    const h = healthHarness({ [presentName]: ` \t${r2Env[presentName]}\n ` });
    const { body } = await h.get();
    assert.equal(body.status, 'ok');
    for (const name of r2Names) {
      assert.equal(body.checks[name].status, name === presentName ? 'configured' : 'not_applicable', name);
      assert.notEqual(body.checks[name].atMaxLevel, true);
    }
    assertNoSecrets(body);
  }
});

test('health env keeps explicit Cloudflare invalid and degraded even with every required setting', async () => {
  const complete = { ...r2Env, CLOUDFLARE_INGRESS_URL: 'https://ingress.example.test',
    CLOUDFLARE_INGRESS_SHARED_SECRET: 'ingress-private-sentinel' };
  const baseline = healthHarness();
  await baseline.get();
  for (const credentials of [{}, complete, ...r2Names.flatMap(name => [undefined, '', ' \t\n '].map(value => ({ ...complete, [name]: value })))]) {
    const h = healthHarness({ STORAGE_METHOD: 'cloudflare', ...credentials });
    const { response, body } = await h.get();
    assert.equal(response.status, 200);
    assert.equal(body.status, 'degraded');
    assert.equal(body.checks.STORAGE_METHOD.status, 'invalid');
    assert.match(body.checks.STORAGE_METHOD.message, /not implemented/);
    for (const name of r2Names) {
      assert.equal(body.checks[name].status, credentials[name]?.trim() ? 'configured' : 'missing', name);
    }
    assert.deepEqual(h.calls, baseline.calls);
    assertNoSecrets(body);
  }
});

test('health env rejects unknown storage methods regardless of R2 credential presence', async () => {
  for (const credentials of [{}, r2Env]) {
    const { body } = await healthHarness({ STORAGE_METHOD: 'unsupported-storage', ...credentials }).get();
    assert.equal(body.status, 'degraded');
    assert.deepEqual(body.checks.STORAGE_METHOD, { status: 'invalid', message: 'Invalid STORAGE_METHOD' });
    assertR2Statuses(body, credentials === r2Env ? 'configured' : 'not_applicable');
    assertNoSecrets(body);
  }
});
