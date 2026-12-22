import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as crypto from 'node:crypto';
import ts from 'typescript';

const filename = fileURLToPath(new URL('../src/app/api/send/route.ts', import.meta.url));
const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  fileName: filename,
});
const ownerId = '11111111-1111-4111-8111-111111111111';
const attemptId = '22222222-2222-4222-8222-222222222222';

function harness({ authenticated = true, smtpError = false, displayName = '', signature = {} } = {}) {
  const state = { authCalls: 0, smtpCalls: [], attempts: new Map(), sqlCalls: [], displayName, signature };
  const MailError = class extends Error { constructor(message, status = 400, code = 'INVALID_MAIL_REQUEST') { super(message); this.status = status; this.code = code; } };
  const sql = async (strings, ...values) => {
    const query = strings.join('?').replace(/\s+/g, ' ');
    state.sqlCalls.push({ query, values });
    if (query.includes('SELECT * FROM public.mail_send_attempts WHERE')) {
      return state.attempts.has(values[1]) ? [state.attempts.get(values[1])] : [];
    }
    if (query.includes('SELECT email, display_name, signature_enabled')) return [{ email: 'alice@example.test', display_name: state.displayName, signature_enabled: state.signature.enabled === true, signature_format: state.signature.format ?? 'editor', signature_editor: state.signature.editor ?? '', signature_html: state.signature.html ?? '' }];
    if (query.includes('mail_prepare_send')) {
      const attempt = { id: values[1], status: 'prepared', email_id: null, message_id: values[3], payload_hash: values[2], payload: JSON.parse(values[4]), provider_result: null, created_at: 'now', updated_at: 'now' };
      state.attempts.set(values[1], attempt);
      return [{ attempt }];
    }
    if (query.includes('mail_claim_send')) {
      const attempt = state.attempts.get(values[1]);
      if (attempt.status !== 'prepared') return [{ claimed: false }];
      attempt.status = 'submitting';
      return [{ claimed: true }];
    }
    if (query.includes('mail_finish_send')) {
      const attempt = state.attempts.get(values[1]);
      attempt.status = values[2];
      attempt.provider_result = JSON.parse(values[3]);
      return [{ attempt }];
    }
    throw new Error(`Unexpected SQL: ${query}`);
  };
  const mocks = {
    'node:crypto': crypto,
    '@/lib/auth/server': { auth: { getSession: async () => { state.authCalls++; return { data: authenticated ? { user: { id: ownerId } } : null }; } } },
    '@/lib/neon/server': { sql },
    '@/lib/smtp2go': { sendEmailViaSMTP2GO: async input => {
      state.smtpCalls.push(input);
      if (smtpError) throw new Error('mock provider interruption');
      return { status: 'accepted', accepted: 1, failed: 0, failures: [] };
    } },
    '@/lib/mail/attachments': { loadAttachments: async () => [], resolveAttachmentMetadata: async () => [] , stageAttachment: async () => assert.fail('Unexpected attachment staging') },
    '@/lib/mail/parsing': {
      normalizeMessageIds: value => typeof value === 'string' ? [value.replace(/[<>]/g, '').split('@')[0] + '@' + value.split('@').at(-1).replace(/[<>]/g, '').toLowerCase()] : [],
      parseAddresses: value => typeof value === 'string' && value.includes('@') ? [{ address: value.match(/[^ <>]+@[^ <>]+/)[0] }] : [],
      parseOutgoingAddresses: value => {
        const inputs = Array.isArray(value) ? value : [value];
        if (inputs.some(item => typeof item !== 'string' || !/^[^\s,@]+@[^\s,@]+$/.test(item))) throw new Error('Invalid recipient');
        return inputs.map(address => ({ address }));
      },
    },
    '@/lib/mail/service': {
      MailError,
      uuid: value => typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value),
      readMailJson: async request => JSON.parse(await request.text()),
      retryTransaction: async operation => operation(),
      mailErrorResponse: error => Response.json({ error: error.message, code: error.code ?? 'MAIL_UNAVAILABLE' }, { status: error.status ?? 503 }),
    },
    'sanitize-html': value => String(value),
  };
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, Buffer, Response, Request, URL, process: { env: { SMTP2GO_API_KEY: 'mock-key', NEXT_PUBLIC_APEX_DOMAIN: 'example.test' } },
    require(name) { if (!(name in mocks)) throw new Error(`Unexpected import: ${name}`); return mocks[name]; },
  }, { filename });
  const input = (overrides = {}) => ({ attempt_id: attemptId, action: 'new', to: 'bob@outside.test', subject: 'Fixture', body: 'Hello', ...overrides });
  const post = (value, authenticatedOverride) => {
    if (authenticatedOverride !== undefined) {
      mocks['@/lib/auth/server'].auth.getSession = async () => {
        state.authCalls++;
        return { data: authenticatedOverride ? { user: { id: ownerId } } : null };
      };
    }
    return exports.POST(new Request('https://mail.example.test/api/send', { method: 'POST', body: JSON.stringify(value) }));
  };
  return { state, input, post };
}

test('send route rejects unauthenticated requests without database or SMTP calls', async () => {
  const h = harness({ authenticated: false });
  const response = await h.post(h.input());
  assert.equal(response.status, 401);
  assert.equal(h.state.sqlCalls.length, 0);
  assert.equal(h.state.smtpCalls.length, 0);
});

test('send route rejects malformed recipients before preparing or submitting', async () => {
  const h = harness();
  const response = await h.post(h.input({ to: 'valid@example.test,broken' }));
  assert.equal(response.status, 400);
  assert.equal(h.state.sqlCalls.length, 0);
  assert.equal(h.state.smtpCalls.length, 0);
});

test('send route freezes a valid attempt and records provider acceptance', async () => {
  const h = harness();
  const response = await h.post(h.input());
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.success, true);
  assert.equal(result.attempt.status, 'accepted');
  assert.equal(h.state.smtpCalls.length, 1);
  assert.deepEqual(h.state.smtpCalls[0].to, ['bob@outside.test']);
  assert.equal(h.state.smtpCalls[0].from, 'alice@example.test');
  assert.ok(h.state.sqlCalls.some(call => call.query.includes('mail_prepare_send')));
  assert.ok(h.state.sqlCalls.some(call => call.query.includes('mail_finish_send')));
});

test('send route appends the enabled HTML signature to an HTML body', async () => {
  const h = harness({ signature: { enabled: true, format: 'html', html: '<b>Regards</b>' } });
  const response = await h.post(h.input({ body: 'Hello' }));
  assert.equal(response.status, 200);
  const attempt = h.state.attempts.get(attemptId);
  assert.equal(attempt.payload.html_body, '<div>Hello</div><br><br><b>Regards</b>');
  assert.equal(h.state.smtpCalls[0].html_body, attempt.payload.html_body);
});

test('disabled signatures do not change the outgoing HTML body', async () => {
  const h = harness({ signature: { enabled: false, format: 'html', html: '<b>Regards</b>' } });
  await h.post(h.input({ html_body: '<p>Hello</p>' }));
  assert.equal(h.state.smtpCalls[0].html_body, '<p>Hello</p>');
});

test('send route formats and freezes the sender display name in the attempt', async () => {
  const h = harness({ displayName: 'Alice Example' });
  const response = await h.post(h.input());
  const attempt = h.state.attempts.get(attemptId);
  assert.equal(response.status, 200);
  assert.equal(h.state.smtpCalls[0].from, '\"Alice Example\" <alice@example.test>');
  assert.equal(attempt.payload.from_email, '"Alice Example" <alice@example.test>');
  assert.equal(attempt.payload.recipients.from[0].name, 'Alice Example');
});

test('prepared attempt retry retains its original display name after profile edit', async () => {
  const h = harness({ displayName: 'Original Name' });
  await h.post(h.input());
  const attempt = h.state.attempts.get(attemptId);
  attempt.status = 'prepared';
  h.state.displayName = 'Updated Name';
  h.state.smtpCalls.length = 0;
  const response = await h.post(h.input());
  assert.equal(response.status, 200);
  assert.equal(h.state.smtpCalls[0].from, '\"Original Name\" <alice@example.test>');
  assert.equal(attempt.payload.from_email, '\"Original Name\" <alice@example.test>');
});

test('send route records an interrupted provider call as unknown and never resubmits that attempt', async () => {
  const h = harness({ smtpError: true });
  const first = await h.post(h.input());
  assert.equal(first.status, 202);
  assert.equal((await first.json()).attempt.status, 'submission-unknown');
  const second = await h.post(h.input());
  assert.equal(second.status, 202);
  assert.equal((await second.json()).attempt.status, 'submission-unknown');
  assert.equal(h.state.smtpCalls.length, 1);
});

test('send route rejects reuse of an attempt ID with different content', async () => {
  const h = harness();
  assert.equal((await h.post(h.input())).status, 200);
  const response = await h.post(h.input({ body: 'Changed content' }));
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /different content/);
  assert.equal(h.state.smtpCalls.length, 1);
});
