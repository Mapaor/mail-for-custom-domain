import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as crypto from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';

function load(sql, siteUrl = 'https://mail.example.test/') {
  const filename = fileURLToPath(new URL('../src/lib/mail/webhook-endpoints.ts', import.meta.url));
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, URL, process: { env: { NEXT_PUBLIC_SITE_URL: siteUrl } },
    require(name) {
      if (name === 'server-only') return {};
      if (name === 'node:crypto') return crypto;
      if (name === '@/lib/neon/server') return { sql };
      throw new Error(`Unexpected import: ${name}`);
    },
  }, { filename });
  return exports;
}

const token = 'AbCdEf01234567_-';

test('webhookUrl uses a stable configured origin and removes its trailing slash', () => {
  const api = load(() => assert.fail('Unexpected SQL'));
  assert.equal(api.webhookUrl(token), `https://mail.example.test/api/webhooks/incomingMail/${token}`);
  assert.equal(api.webhookUrl(token), api.webhookUrl(token));
});

test('isAppWebhookUrl recognizes only application webhook paths on the configured origin', () => {
  const { isAppWebhookUrl } = load(() => assert.fail('Unexpected SQL'));
  for (const suffix of ['', '/', `/${token}`, `/${token}/`]) {
    assert.equal(isAppWebhookUrl(`https://mail.example.test/api/webhooks/incomingMail${suffix}`), true, suffix);
  }
  for (const url of [
    'not a URL', 'https://other.test/api/webhooks/incomingMail',
    'http://mail.example.test/api/webhooks/incomingMail',
    'https://mail.example.test:8443/api/webhooks/incomingMail',
    'https://mail.example.test/api/webhooks/incomingMail?x=1',
    'https://mail.example.test/api/webhooks/incomingMail#fragment',
    `https://mail.example.test/api/webhooks/incomingMail/${'g'.repeat(16)}`,
    `https://mail.example.test/api/webhooks/incomingMail/${'ab'.repeat(32)}`, 
    `https://mail.example.test/api/webhooks/incomingMail/${token.slice(1)}`,
    `https://mail.example.test/api/webhooks/incomingMail/${token}/extra`,
    'https://mail.example.test/other',
  ]) assert.equal(isAppWebhookUrl(url), false, url);
});

test('findAliasWebhookUrl normalizes aliases and returns the stored token or null', async () => {
  const calls = [];
  const api = load(async (strings, ...values) => {
    calls.push({ query: strings.join('?'), values });
    return values[0] === 'alice' ? [{ token }] : [];
  });
  assert.equal(await api.findAliasWebhookUrl('ALICE'), api.webhookUrl(token));
  assert.equal(await api.findAliasWebhookUrl('missing'), null);
  assert.deepEqual(calls[0].values, ['alice']);
  assert.match(calls[0].query, /JOIN public\.profiles/);
});

test('concurrent provisioning preserves the winning token with a non-token conflict update', async () => {
  const calls = [];
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const api = load(async (strings, ...values) => {
    const query = strings.join('?').replace(/\s+/g, ' ');
    calls.push({ query, values });
    assert.match(query, /INSERT INTO public\.mail_webhook_endpoints\(user_id, token\)/);
    assert.match(query, /ON CONFLICT \(user_id\) DO UPDATE SET user_id = EXCLUDED\.user_id RETURNING token/);
    assert.match(values[0], /^[A-Za-z0-9_-]{16}$/);
    assert.equal(values[1], 'alice');
    if (calls.length === 2) release();
    await barrier;
    // Model the database returning its stored winner, not either caller's candidate.
    return [{ token }];
  });
  const results = await Promise.all([api.getAliasWebhookUrl('ALICE'), api.getAliasWebhookUrl('Alice')]);
  assert.deepEqual(results, [api.webhookUrl(token), api.webhookUrl(token)]);
  assert.equal(calls.length, 2);
});

test('provisioning rejects aliases without a managed profile', async () => {
  const api = load(async () => []);
  await assert.rejects(api.getAliasWebhookUrl('missing'), /managed profile is required/);
});
