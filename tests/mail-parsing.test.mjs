import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const filename = fileURLToPath(new URL('../src/lib/mail/parsing.ts', import.meta.url));
const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  fileName: filename,
});
const exports = {};
vm.runInNewContext(outputText, { exports, require, Buffer });
const { parseAddresses, parseOutgoingAddresses, parseIncoming, normalizeMessageIds, fingerprintIncoming } = exports;

const baseIncoming = {
  from: 'Sender <sender@outside.test>',
  to: 'Alice <alice@example.test>',
  recipients: ['ALICE@EXAMPLE.TEST'],
  subject: 'Fixture message',
  text: 'Hello',
  html: '<p>Hello</p>',
  messageId: '<message-1@outside.test>',
  inReplyTo: '<parent@outside.test>',
  references: '<older@outside.test> <parent@outside.test>',
  date: 'Tue, 10 Jun 2025 12:30:00 +0000',
};

test('address parsing normalizes domains, preserves names, and removes duplicates', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(parseAddresses(['Alice <Alice@EXAMPLE.TEST>', 'Alice <Alice@example.test>']))), [
    { address: 'Alice@example.test', name: 'Alice' },
  ]);
});

test('outgoing address parsing accepts groups and rejects partial or unsafe lists', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(parseOutgoingAddresses('Team: a@example.test, b@example.test;'))), [
    { address: 'a@example.test' }, { address: 'b@example.test' },
  ]);
  for (const value of ['a@example.test,', 'a@example.test,,b@example.test', 'a@example.test\r\nBcc: x@evil.test', 'a@@example.test']) {
    assert.throws(() => parseOutgoingAddresses(value), /Invalid outgoing recipient list/);
  }
});

test('message ID normalization accepts complete IDs and rejects prose fragments', () => {
  assert.deepEqual(Array.from(normalizeMessageIds('<One@EXAMPLE.TEST> <two@example.test>')), [
    'One@example.test', 'two@example.test',
  ]);
  assert.deepEqual(Array.from(normalizeMessageIds('message id: <one@example.test>')), []);
});

test('incoming payload parsing normalizes envelope and captures structured message fields', async () => {
  const parsed = await parseIncoming(baseIncoming);
  assert.equal(parsed.from_email, '"Sender" <sender@outside.test>');
  assert.equal(parsed.to_email, '"Alice" <alice@example.test>');
  assert.deepEqual(Array.from(parsed.envelope_recipients), ['ALICE@example.test']);
  assert.equal(parsed.body, 'Hello');
  assert.equal(parsed.html_body, '<p>Hello</p>');
  assert.equal(parsed.normalized_message_id, 'message-1@outside.test');
  assert.deepEqual(Array.from(parsed.parent_ids), ['parent@outside.test']);
  assert.deepEqual(Array.from(parsed.reference_ids), ['older@outside.test', 'parent@outside.test']);
  assert.equal(parsed.original_date, '2025-06-10T12:30:00.000Z');
});

test('incoming parser accepts RFC message bytes and uses MIME headers and body', async () => {
  const raw = [
    'From: Sender <sender@outside.test>',
    'To: Alice <alice@example.test>',
    'Date: Tue, 10 Jun 2025 12:30:00 +0000',
    'Message-ID: <raw-1@outside.test>',
    'Subject: Raw fixture',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Parsed from local raw fixture',
  ].join('\r\n');
  const parsed = await parseIncoming({ raw, recipients: ['alice@example.test'] });
  assert.equal(parsed.subject, 'Raw fixture');
  assert.equal(parsed.body, 'Parsed from local raw fixture');
  assert.equal(parsed.normalized_message_id, 'raw-1@outside.test');
});

test('attachment bytes are decoded and URL-only attachment references are rejected', async () => {
  const parsed = await parseIncoming({ ...baseIncoming, attachments: [
    { filename: 'note.txt', contentType: 'text/plain', content: 'SGVsbG8=', encoding: 'base64' },
  ] });
  assert.equal(parsed.attachments[0].filename, 'note.txt');
  assert.equal(parsed.attachments[0].bytes.toString(), 'Hello');
  await assert.rejects(parseIncoming({ ...baseIncoming, attachments: [
    { filename: 'remote.txt', contentType: 'text/plain', url: 'https://invalid.test/file' },
  ] }), /Invalid or unavailable incoming attachment bytes/);
});

test('incoming parser rejects missing envelopes and invalid payload/body types', async () => {
  await assert.rejects(parseIncoming({ ...baseIncoming, recipients: [] }), /Missing valid incoming envelope recipients/);
  await assert.rejects(parseIncoming({ ...baseIncoming, text: 42 }), /Invalid incoming body/);
  await assert.rejects(parseIncoming({ ...baseIncoming, raw: {} }), /Invalid incoming raw message/);
});

test('incoming fingerprint is stable for the same complete message and changes with content', async () => {
  const parsed = await parseIncoming(baseIncoming);
  assert.equal(fingerprintIncoming(parsed), fingerprintIncoming(await parseIncoming(baseIncoming)));
  assert.notEqual(fingerprintIncoming(parsed), fingerprintIncoming(await parseIncoming({ ...baseIncoming, text: 'Changed' })));
  assert.equal(fingerprintIncoming(await parseIncoming({ ...baseIncoming, messageId: undefined })), null);
});
