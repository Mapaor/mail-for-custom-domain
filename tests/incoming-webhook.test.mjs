import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as crypto from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';

const filename = fileURLToPath(new URL('../src/lib/mail/incoming-webhook.ts', import.meta.url));
const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  fileName: filename,
});

function setup(options = {}) {
  const calls = { sql: [], auth: [], parse: [], ingest: [], after: [] };
  const owner = { id: 'owner-alice', email: 'alice@example.test' };
  const parsed = {
    body: 'Hello', html_body: '', subject: 'Regression', from_email: 'sender@elsewhere.test',
    recipients: { to: [{ address: 'header-only@elsewhere.test' }], cc: [] },
    envelope_recipients: options.recipients ?? ['ALICE@EXAMPLE.TEST', 'alice@example.test'],
    attachments: [], headers: { 'message-id': '<test@example.test>', 'x-private': 'omit' },
  };
  class MailError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }
  class WebhookAuthUnavailableError extends Error {}
  const mocks = {
    'next/server': { after: callback => calls.after.push(callback) },
    'node:crypto': crypto,
    '@/lib/neon/server': {
      sql: async (strings, ...values) => {
        const query = strings.join('?').replace(/\s+/g, ' ');
        calls.sql.push({ query, values });
        if (query.includes('WHERE endpoint.token =')) {
          assert.deepEqual(values, ['routing-token']);
          return options.unknownToken ? [] : [owner];
        }
        if (query.includes('WHERE lower(p.email) = ANY')) {
          assert.match(query, /NOT EXISTS \(SELECT 1 FROM public\.mail_webhook_endpoints endpoint WHERE endpoint\.user_id = p\.id AND endpoint\.created_at <= NOW\(\) - INTERVAL '24 hours'\)/);
          // Provisioned owners are excluded after the DNS cache-drain window.
          return options.legacyOwner ? [owner] : [];
        }
        throw new Error(`Unexpected SQL: ${query}`);
      },
    },
    '@/lib/mail/attachments': { stageAttachment: () => assert.fail('Unexpected attachment staging') },
    '@/lib/mail/parsing': {
      parseAddresses: () => [],
      parseIncoming: async payload => { calls.parse.push(payload); return parsed; },
      fingerprintIncoming: () => null,
    },
    '@/lib/mail/webhook-auth': {
      authenticateIncoming: async request => {
        calls.auth.push(request);
        if (options.authUnavailable) throw new WebhookAuthUnavailableError('Authentication unavailable');
        return options.authenticated !== false;
      },
      WebhookAuthUnavailableError,
    },
    '@/lib/mail/service': {
      MailError,
      readMailBody: async (request, limit) => {
        assert.equal(limit, 4_400_000);
        return Buffer.from(await request.text());
      },
      mailErrorResponse: error => Response.json({ error: error.message }, { status: error.status ?? 503 }),
      ingestMail: async (...args) => {
        calls.ingest.push(args);
        return { created: true, email: { id: 'mail-1', conversation_id: 'conversation-1' } };
      },
    },
    '@/lib/push': { isPushConfigured: () => false },
    '@/lib/email-attachments': {
      validateEmailAttachments: (_attachments, maxBytes) => {
        assert.equal(maxBytes, 4 * 1024 * 1024);
        return null;
      },
    },
    '@/lib/mail/attachment-policy': {
      getEmailAttachmentPolicy: () => ({ maxIncomingBytes: 4 * 1024 * 1024 }),
    },
  };
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, Buffer, Request, Response, Headers,
    process: { env: { NEXT_PUBLIC_APEX_DOMAIN: 'EXAMPLE.TEST.' } },
    console: { info() {}, warn() {}, error() {} },
    require(name) {
      if (!Object.hasOwn(mocks, name)) throw new Error(`Unexpected import: ${name}`);
      return mocks[name];
    },
  }, { filename });
  assert.equal(typeof exports.handleIncomingWebhook, 'function');
  return {
    calls, parsed,
    invoke: (token = 'routing-token') => exports.handleIncomingWebhook(new Request('https://mail.example.test/api/webhooks/incomingMail', {
      method: 'POST', body: JSON.stringify({ subject: 'Regression', envelope: { to: parsed.envelope_recipients } }),
    }), token),
  };
}

async function expectRejected(harness, status, message, token) {
  const response = await harness.invoke(token);
  assert.equal(response.status, status);
  assert.match((await response.json()).error, message);
  assert.ok(response.headers.get('X-Webhook-Diagnostic-ID'));
  assert.equal(harness.calls.ingest.length, 0);
  assert.equal(harness.calls.after.length, 0);
}

test('authentication rejection stops before endpoint resolution or parsing', async () => {
  const h = setup({ authenticated: false });
  await expectRejected(h, 401, /Unauthenticated/);
  assert.equal(h.calls.auth.length, 1);
  assert.equal(h.calls.sql.length, 0);
  assert.equal(h.calls.parse.length, 0);
});

test('unavailable authentication returns 503 without ingestion', async () => {
  const h = setup({ authUnavailable: true });
  await expectRejected(h, 503, /Authentication unavailable/);
  assert.equal(h.calls.sql.length, 0);
});

test('unknown routing token returns 404 before parsing', async () => {
  const h = setup({ unknownToken: true });
  await expectRejected(h, 404, /Unknown incoming webhook endpoint/);
  assert.equal(h.calls.sql.length, 1);
  assert.equal(h.calls.parse.length, 0);
});

test('owned envelope is normalized, deduplicated and ingested for the token owner', async () => {
  const h = setup();
  const response = await h.invoke();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true, created_count: 1, created: [{ id: 'mail-1', conversation_id: 'conversation-1' }],
  });
  assert.ok(response.headers.get('X-Webhook-Diagnostic-ID'));
  assert.equal(h.calls.auth.length, 1);
  assert.equal(h.calls.parse.length, 1);
  assert.equal(h.calls.sql.length, 1);
  assert.equal(h.calls.ingest.length, 1);
  const [owner, mail, key] = h.calls.ingest[0];
  assert.equal(owner, 'owner-alice');
  assert.deepEqual(Array.from(mail.envelope_recipients), ['alice@example.test']);
  assert.equal(mail.type, 'incoming');
  assert.equal(mail.body, 'Hello');
  assert.equal(mail.subject, 'Regression');
  assert.equal(mail.recipients, h.parsed.recipients);
  assert.equal(mail.original_headers['message-id'], '<test@example.test>');
  assert.equal(Object.hasOwn(mail.original_headers, 'x-private'), false);
  assert.equal(key, null);
  assert.equal(h.calls.after.length, 1);
  await h.calls.after[0]();
});

for (const [name, recipients, error] of [
  ['wrong owner', ['bob@example.test'], /do not match webhook owner/],
  ['mixed owners', ['alice@example.test', 'bob@example.test'], /do not match webhook owner/],
  ['unmanaged domain', ['alice@elsewhere.test'], /Unmanaged envelope recipient domain/],
]) {
  test(`${name} is rejected without ingestion`, async () => {
    await expectRejected(setup({ recipients }), 422, error);
  });
}

test('empty envelope is rejected even when token and visible To identify an owner', async () => {
  const h = setup({ recipients: [] });
  h.parsed.recipients.to = [{ address: 'alice@example.test' }];
  const response = await h.invoke();
  assert.equal(h.calls.ingest.length, 0, 'Empty envelopes must never reach ingestMail');
  assert.ok(response.status >= 400 && response.status < 500, `Expected rejection, received ${response.status}`);
});

test('legacy endpoint rejects provisioned owners after the 24-hour cache-drain window', async () => {
  const h = setup();
  await expectRejected(h, 404, /No managed recipient matched/, null);
  assert.equal(h.calls.sql.length, 1);
  assert.deepEqual(Array.from(h.calls.sql[0].values[0]), ['alice@example.test']);
});

test('legacy endpoint can ingest for an unprovisioned or recently provisioned owner', async () => {
  const h = setup({ legacyOwner: true });
  const response = await h.invoke(null);
  assert.equal(response.status, 200);
  assert.equal(h.calls.ingest.length, 1);
  assert.equal(h.calls.ingest[0][0], 'owner-alice');
});
