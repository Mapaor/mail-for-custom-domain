import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import vm from 'node:vm';
import * as crypto from 'node:crypto';
import ts from 'typescript';


const filename = fileURLToPath(new URL('../src/lib/mail/service.ts', import.meta.url));
const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: filename,
});
const owner = '11111111-1111-4111-8111-111111111111';
const conversation = '22222222-2222-4222-8222-222222222222';

function load(sql) {
  const exports = {};
  vm.runInNewContext(outputText, { exports, Buffer, Response, console, setTimeout, require(name) {
    if (name === 'server-only') return {};
    if (name === 'node:crypto') return crypto;
    if (name === '@/lib/neon/server') return { sql };
    if (name === './sanitize') return { mailHtmlDisplayMode: () => 'normal', sanitizeMailHtml: value => value };
    if (name === './attachments') return { AttachmentError: class extends Error { constructor(message, status = 404) { super(message); this.status = status; } } };
    throw new Error(`Unexpected import: ${name}`);
  } });
  return exports;
}

// SQL matching below only drives a fake DB; update it freely if persistence is refactored.
test('ingestMail sends owner, complete message, and delivery key to atomic persistence function', async () => {
  const calls = [];
  const duplicateResult = { email: { id: 'mail-existing', conversation_id: conversation }, created: false };
  const api = load(async (strings, ...values) => {
    calls.push({ query: strings.join('?').replace(/\s+/g, ' '), values });
    return [{ result: duplicateResult }];
  });
  const message = { type: 'incoming', message_id: '<same@example.test>', subject: 'Duplicate fixture', parent_ids: [] };
  const result = await api.ingestMail(owner, message, 'delivery-fingerprint');
  assert.equal(result.created, false);
  assert.equal(result.email.conversation_id, conversation);
  assert.match(calls[0].query, /public\.mail_ingest\(/);
  assert.equal(calls[0].values[0], owner);
  assert.equal(calls[0].values[1], JSON.stringify(message));
  assert.equal(calls[0].values[2], 'delivery-fingerprint');
});

test('ingestMail retries serialization and deadlock errors before returning the persisted conversation', async () => {
  let tries = 0;
  const api = load(async () => {
    tries++;
    if (tries < 3) throw Object.assign(new Error('transient fixture error'), { code: tries === 1 ? '40001' : '40P01' });
    return [{ result: { email: { id: 'mail-1', conversation_id: conversation }, created: true } }];
  });
  const result = await api.ingestMail(owner, { type: 'incoming', subject: 'Thread fixture' }, null);
  assert.equal(tries, 3);
  assert.equal(result.created, true);
  assert.equal(result.email.conversation_id, conversation);
});

test('retryTransaction stops after three attempts and does not retry permanent database errors', async () => {
  const api = load(async () => []);
  let transientTries = 0;
  await assert.rejects(api.retryTransaction(async () => {
    transientTries++;
    throw Object.assign(new Error('transient'), { code: '40001' });
  }), /transient/);
  assert.equal(transientTries, 3);
  let permanentTries = 0;
  await assert.rejects(api.retryTransaction(async () => {
    permanentTries++;
    throw Object.assign(new Error('constraint'), { code: '23505' });
  }), /constraint/);
  assert.equal(permanentTries, 1);
});

// These query-fragment checks describe mock transaction wiring, not required SQL text.
test('prepared-send expiry uses one owner-locked transaction to expire attempts and release held attachments', async () => {
  const calls = [];
  const sql = (strings, ...values) => {
    const query = strings.join('?').replace(/\s+/g, ' ');
    const statement = { query, values };
    calls.push(statement);
    return { ...statement, then(resolve, reject) {
      const rows = query.includes('SELECT DISTINCT user_id') ? [{ user_id: owner }] : [];
      return Promise.resolve(rows).then(resolve, reject);
    } };
  };
  sql.transaction = async queries => {
    calls.push({ transaction: queries });
    return [];
  };
  const api = load(sql);
  await api.expirePreparedSends();
  const transaction = calls.find(call => call.transaction)?.transaction;
  assert.equal(transaction.length, 2);
  assert.match(transaction[0].query, /public\.mail_lock/);
  assert.match(transaction[1].query, /UPDATE public\.mail_send_attempts/);
  assert.match(transaction[1].query, /DELETE FROM public\.mail_send_attachments/);
  assert.ok(transaction[1].values.includes(owner));
});
