import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as crypto from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';

const shared = 'https://mail.example.test/api/webhooks/incomingMail';
const stale = `${shared}/${'ab'.repeat(32)}`;
const current = `${shared}/${'cd'.repeat(32)}`;
const external = 'archive@external.test';
const thirdParty = `https://third-party.test/api/webhooks/incomingMail/${'ef'.repeat(32)}`;

function setup() {
  const records = [
    ['shared', `alice:${shared},bob:${shared}`],
    ['stale', `alice:${stale}`],
    ['external', `alice:${external},alice:${thirdParty}`],
  ].map(([id, entries]) => ({ id, type: 'TXT', name: 'example.test', content: `"forward-email=${entries}"`, ttl: 3600 }));
  const calls = [];
  const aliases = [];
  const env = {
    CLOUDFLARE_API_KEY: 'test-key', CLOUDFLARE_ZONE_ID: 'test-zone',
    NEXT_PUBLIC_APEX_DOMAIN: 'example.test', NEXT_PUBLIC_SITE_URL: 'https://mail.example.test/',
  };
  const load = (relativePath, mocks = {}, globals = {}) => {
    const filename = fileURLToPath(new URL(relativePath, import.meta.url));
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      fileName: filename,
    });
    const exports = {};
    vm.runInNewContext(outputText, {
      exports, URL, process: { env }, console,
      require(name) {
        if (!Object.hasOwn(mocks, name)) throw new Error(`Unexpected import: ${name}`);
        return mocks[name];
      },
      ...globals,
    }, { filename });
    return exports;
  };
  const rules = load('../src/lib/forward-email-rules.ts');
  const endpoints = load('../src/lib/mail/webhook-endpoints.ts', {
    'server-only': {}, 'node:crypto': crypto,
    '@/lib/neon/server': {
      sql: async (strings, ...values) => {
        assert.match(strings.join('?'), /INSERT INTO public\.mail_webhook_endpoints/);
        aliases.push(values[1]);
        return [{ token: 'cd'.repeat(32) }];
      },
    },
  });
  const api = load('../src/lib/cloudflare.ts', {
    '@/lib/forward-email-rules': rules,
    '@/lib/mail/webhook-endpoints': endpoints,
  }, {
    fetch: async (url, init) => {
      const parsed = new URL(url);
      assert.equal(parsed.origin, 'https://api.cloudflare.com');
      assert.equal(init.headers.Authorization, 'Bearer test-key');
      const basePath = '/client/v4/zones/test-zone/dns_records';
      const body = init.body ? JSON.parse(init.body) : undefined;
      calls.push({ method: init.method, url, body });
      if (init.method === 'GET') {
        assert.equal(parsed.pathname, basePath);
        assert.equal(parsed.searchParams.get('type'), 'TXT');
        return Response.json({ success: true, result: records, result_info: { total_pages: 1 } });
      }
      if (init.method === 'POST') {
        assert.equal(parsed.pathname, basePath);
        const record = { ...body, id: `created-${calls.length}` };
        records.push(record);
        return Response.json({ success: true, result: record });
      }
      const index = records.findIndex(record => parsed.pathname === `${basePath}/${record.id}`);
      assert.notEqual(index, -1, `Unexpected record URL: ${url}`);
      if (init.method === 'PATCH') {
        Object.assign(records[index], body);
      } else if (init.method === 'DELETE') {
        records.splice(index, 1);
      } else {
        assert.fail(`Unexpected method: ${init.method}`);
      }
      return Response.json({ success: true });
    },
  });
  return {
    api, calls, aliases,
    destinations: alias => Array.from(rules.parseForwardEmailRecords(records))
      .filter(entry => entry.alias === alias).map(entry => entry.recipient).sort(),
  };
}

test('ensureForwardEmailAlias replaces shared and stale app URLs but preserves external destinations', async () => {
  const h = setup();
  const result = await h.api.ensureForwardEmailAlias('ALICE');
  assert.equal(result.success, true, result.error);
  assert.deepEqual(h.destinations('alice'), [current, external, thirdParty].sort());
  assert.deepEqual(h.destinations('bob'), [shared]);
  assert.deepEqual(h.aliases, ['alice']);
  assert.ok(h.calls.some(call => call.method !== 'GET'));

  const mutations = h.calls.filter(call => call.method !== 'GET').length;
  assert.equal((await h.api.ensureForwardEmailAlias('alice')).success, true);
  assert.deepEqual(h.destinations('alice'), [current, external, thirdParty].sort());
  assert.equal(h.calls.filter(call => call.method !== 'GET').length, mutations, 'Already-current DNS should not be rewritten');
});

test('removeForwardEmailAppWebhook removes shared and per-user URLs, preserving other destinations and aliases', async () => {
  const h = setup();
  const result = await h.api.removeForwardEmailAppWebhook('ALICE');
  assert.equal(result.success, true, result.error);
  assert.deepEqual(h.destinations('alice'), [external, thirdParty].sort());
  assert.deepEqual(h.destinations('bob'), [shared]);
  assert.deepEqual(h.aliases, [], 'Removal must not provision a token');
  assert.ok(h.calls.some(call => call.method === 'DELETE'), 'An emptied record should be deleted');
});
