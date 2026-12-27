import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import vm from 'node:vm';
import * as crypto from 'node:crypto';
import ts from 'typescript';


const userId = '11111111-1111-4111-8111-111111111111';
const otherUserId = '99999999-9999-4999-8999-999999999999';
const conversationId = '22222222-2222-4222-8222-222222222222';
const emailId = '33333333-3333-4333-8333-333333333333';
const attachmentId = '44444444-4444-4444-8444-444444444444';

function load(relativePath, mocks, globals = {}) {
  const filename = fileURLToPath(new URL(relativePath, import.meta.url));
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, Buffer, Response, Request, URL, AbortSignal, ...globals,
    require(name) { if (!(name in mocks)) throw new Error(`Unexpected import: ${name}`); return mocks[name]; },
  }, { filename });
  return exports;
}

function conversationHarness({ authenticated = true, ownsConversation = true } = {}) {
  const queries = [];
  const sql = async (strings, ...values) => {
    const query = strings.join('?').replace(/\s+/g, ' ');
    queries.push({ query, values });
    if (query.includes('SELECT c.id,c.is_pinned')) return [{ id: conversationId, message_count: 1, subject: 'Fixture' }];
    if (query.includes('SELECT e.*,c.is_pinned')) return [{ id: emailId, user_id: userId, html_body: '', attachments: [] }];
    throw new Error(`Unexpected SQL: ${query}`);
  };
  const MailError = class extends Error { constructor(message, status = 400) { super(message); this.status = status; } };
  const mocks = {
    '@/lib/mail/service': {
      MailError,
      mailErrorResponse: error => Response.json({ error: error.message }, { status: error.status ?? 503 }),
      publicEmail: row => row,
      readMailJson: async request => JSON.parse(await request.text()),
      retryTransaction: async operation => operation(), uuid: value => typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value),
    },
    '../_shared': {
      headers: {}, sql,
      owner: async () => { if (!authenticated) throw new MailError('Unauthorized', 401); return userId; },
      id: value => value,
      page: () => ({ limit: 50, offset: 0 }),
      canonical: async (owner, requested) => {
        assert.equal(owner, userId);
        assert.equal(requested, conversationId);
        if (!ownsConversation) throw new MailError('Conversation not found', 404);
        return conversationId;
      },
    },
  };
  const api = load('../src/app/api/conversations/[id]/route.ts', mocks);
  return { api, queries };
}

test('conversation detail is returned only after owner-scoped canonical resolution', async () => {
  const h = conversationHarness();
  const response = await h.api.GET(new Request(`https://mail.example.test/api/conversations/${conversationId}`), { params: Promise.resolve({ id: conversationId }) });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).messages[0].id, emailId);
  assert.equal(h.queries.length, 2);
  for (const call of h.queries) {
    assert.ok(call.values.includes(userId), 'every conversation query binds the session owner');
    assert.ok(call.values.includes(conversationId), 'every conversation query binds the resolved conversation');
  }
});

test('conversation owned by another user returns not found without querying message data', async () => {
  const h = conversationHarness({ ownsConversation: false });
  const response = await h.api.GET(new Request(`https://mail.example.test/api/conversations/${conversationId}`), { params: Promise.resolve({ id: conversationId }) });
  assert.equal(response.status, 404);
  assert.equal(h.queries.length, 0);
});

test('unauthenticated conversation access returns 401 without queries', async () => {
  const h = conversationHarness({ authenticated: false });
  const response = await h.api.GET(new Request(`https://mail.example.test/api/conversations/${conversationId}`), { params: Promise.resolve({ id: conversationId }) });
  assert.equal(response.status, 401);
  assert.equal(h.queries.length, 0);
});

test('attachment authorization scopes lookup to the requesting owner and never fetches another owner blob', async () => {
  const calls = { queries: [], blob: 0 };
  const row = { id: attachmentId, filename: 'fixture.png', content_type: 'image/png', size: 3, checksum: 'abc', content_id: null, disposition: null, path: 'private/path', storage_method: 'vercel-blob', state: 'ready' };
  const sql = async (strings, ...values) => {
    const query = strings.join('?').replace(/\s+/g, ' ');
    calls.queries.push({ query, values });
    assert.match(query, /WHERE e\.user_id = \?::uuid AND e\.id = \?::uuid/);
    return values[0] === userId && values[1] === emailId ? [row] : [];
  };
  const mocks = {
    'server-only': {},
    'node:crypto': crypto,
    '@/lib/neon/server': { sql },
    '@/lib/email-attachments': { MAX_EMAIL_ATTACHMENT_COUNT: 10 },
    '@/lib/mail/attachment-policy': { getEmailAttachmentPolicy: () => ({ maxOutgoingBytes: 10 }) },
    '@/lib/mail/attachment-storage': { attachmentStorage: async method => {
      assert.equal(method, 'vercel-blob');
      return { read: async () => { calls.blob++; return { size: 3, contentType: 'image/png', stream: new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])); controller.close(); } }) }; } };
    } },
  };
  const api = load('../src/lib/mail/attachments.ts', mocks, { ReadableStream });
  let denied;
  try { await api.downloadEmailAttachment(otherUserId, emailId, { id: attachmentId }); }
  catch (error) { denied = error; }
  assert.equal(denied?.message, 'Attachment not found');
  assert.equal(denied?.status, 404);
  assert.equal(calls.blob, 0);
  assert.equal(calls.queries[0].values[0], otherUserId);

  const allowed = await api.downloadEmailAttachment(userId, emailId, { id: attachmentId }, true);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get('content-disposition').startsWith('inline;'), true);
  assert.equal(calls.blob, 1);
  assert.equal(calls.queries[1].values[0], userId);
});
