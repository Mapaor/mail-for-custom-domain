import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const filename = fileURLToPath(new URL('../src/app/api/search/route.ts', import.meta.url));
const user = '11111111-1111-4111-8111-111111111111';
const other = '99999999-9999-4999-8999-999999999999';
const conv = '22222222-2222-4222-8222-222222222222';
const message = '33333333-3333-4333-8333-333333333333';

function harness({ authenticated = true, matches = [], total = matches.length } = {}) {
  const queries = [];
  const MailError = class extends Error { constructor(message, status = 400) { super(message); this.status = status; } };
  const mocks = {
    '@/lib/mail/service': { MailError, mailErrorResponse: error => Response.json({ error: error.message }, { status: error.status ?? 503 }) },
    '../conversations/_shared': {
      headers: { 'Cache-Control': 'private, no-store' },
      owner: async () => { if (!authenticated) throw new MailError('Unauthorized', 401); return user; },
      page: params => {
        const limit = Number(params.get('limit') ?? 50), offset = Number(params.get('offset') ?? 0);
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) throw new MailError('Invalid pagination');
        return { limit, offset };
      },
      sql: async (strings, ...values) => {
        const query = strings.join('?').replace(/\s+/g, ' ');
        queries.push({ query, values });
        return query.includes('count(DISTINCT e.conversation_id)') ? [{ total }] : matches;
      },
    },
  };
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename,
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, Response, Request, URL, URLSearchParams,
    require(name) { if (!(name in mocks)) throw new Error(`Unexpected import: ${name}`); return mocks[name]; },
  }, { filename });
  return { api: exports, queries };
}

const result = (folder, type = 'incoming') => ({ id: conv, subject: 'Thread subject', message_count: 3, match_count: 1,
  preview: { id: message, folder, type, subject: 'Matched subject', body: 'A short snippet' } });

function request(query) { return new Request(`https://mail.example.test/api/search?${query}`); }

test('search requires authentication even for an empty query', async () => {
  const h = harness({ authenticated: false });
  const response = await h.api.GET(request('q='));
  assert.equal(response.status, 401);
  assert.equal(h.queries.length, 0);
});

test('empty or whitespace search returns no results without querying mail', async () => {
  const h = harness();
  const response = await h.api.GET(request('q=%20%20&limit=10&offset=5'));
  assert.deepEqual(await response.json(), { success: true, conversations: [], total: 0, limit: 10, offset: 5 });
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(h.queries.length, 0);
});

test('search binds the owner and escaped query across recipient, subject, and plain body predicates', async () => {
  const h = harness({ matches: [result('inbox')], total: 1 });
  const response = await h.api.GET(request('q=%25_invoice%21&limit=10&offset=2'));
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.total, 1);
  assert.equal(data.limit, 10);
  assert.equal(data.offset, 2);
  assert.equal(data.conversations[0].subject, 'Thread subject');
  assert.equal(data.conversations[0].preview.id, message);
  assert.equal(data.conversations[0].href, `/dashboard/inbox?conversationId=${conv}&emailId=${message}`);
  assert.equal(h.queries.length, 2);
  for (const { query, values } of h.queries) {
    assert.match(query, /e\.user_id = \?::uuid/);
    assert.match(query, /e\.to_email ILIKE \? ESCAPE '!'/);
    assert.match(query, /e\.cc_email ILIKE \? ESCAPE '!'/);
    assert.match(query, /e\.bcc_email ILIKE \? ESCAPE '!'/);
    assert.match(query, /array_to_string\(e\.envelope_recipients, ','\) ILIKE \? ESCAPE '!'/);
    assert.match(query, /e\.subject ILIKE \? ESCAPE '!'/);
    assert.match(query, /e\.body ILIKE \? ESCAPE '!'/);
    assert.ok(values.includes(user));
    assert.ok(!values.includes(other));
    assert.equal(values.filter(value => value === '%!%!_invoice!!%').length, 6);
    assert.ok(!query.includes('invoice'), 'user input must never appear in SQL text');
  }
  assert.match(h.queries[0].query, /c\.user_id = \?::uuid/);
  assert.match(h.queries[0].query, /m\.is_match/);
  assert.match(h.queries[0].query, /WHERE m\.conversation_id = p\.id AND m\.is_match/);
  assert.match(h.queries[0].query, /LIMIT \? OFFSET \?/);
  assert.ok(h.queries[0].values.includes(10));
  assert.ok(h.queries[0].values.includes(2));
});

test('no matches returns an empty page and total zero', async () => {
  const h = harness();
  const response = await h.api.GET(request('q=not-found'));
  assert.deepEqual(await response.json(), { success: true, conversations: [], total: 0, limit: 50, offset: 0 });
  assert.equal(h.queries.length, 2);
});

test('navigation uses the matching message folder and outgoing inbox maps to sent', async () => {
  for (const [folder, type, destination] of [
    ['inbox', 'outgoing', 'sent'], ['trash', 'incoming', 'trash'], ['archived', 'incoming', 'archived'],
  ]) {
    const h = harness({ matches: [result(folder, type)] });
    const response = await h.api.GET(request('q=matched'));
    assert.equal((await response.json()).conversations[0].href,
      `/dashboard/${destination}?conversationId=${conv}&emailId=${message}`);
  }
});

test('oversized and invalid pagination queries are rejected without database calls', async () => {
  const h = harness();
  assert.equal((await h.api.GET(request(`q=${'a'.repeat(201)}`))).status, 400);
  assert.equal((await h.api.GET(request('q=hello&limit=0'))).status, 400);
  assert.equal(h.queries.length, 0);
});
