import { createHash } from 'node:crypto';
import { simpleParser } from 'mailparser';
import addressparser from 'nodemailer/lib/addressparser';

export interface MailAddress { address: string; name?: string }
type RecordValue = Record<string, unknown>;
const record = (v: unknown): RecordValue | undefined =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? v as RecordValue : undefined;
function get(v: unknown, ...keys: string[]): unknown {
  const obj = record(v);
  if (!obj) return undefined;
  for (const key of keys) {
    const found = Object.keys(obj).find(k => k.toLowerCase() === key.toLowerCase());
    if (found !== undefined) return obj[found];
  }
}

export function parseAddresses(value: unknown): MailAddress[] {
  const result: MailAddress[] = [];
  const seen = new Set<string>();
  function visit(v: unknown, depth = 0) {
    if (depth > 20) return;
    if (Array.isArray(v)) { v.forEach(item => visit(item, depth + 1)); return; }
    if (typeof v === 'string') {
      try { addressparser(v).forEach(item => visit(item, depth + 1)); } catch { /* Optional header. */ }
      return;
    }
    const obj = record(v);
    if (!obj) return;
    const address = get(obj, 'address');
    if (typeof address === 'string' && /^[^\s<>@\x00-\x1f\x7f]+@[^\s<>@\x00-\x1f\x7f]+$/.test(address)) {
      const at = address.lastIndexOf('@');
      const normalized = address.slice(0, at + 1) + address.slice(at + 1).toLowerCase();
      if (!seen.has(normalized)) {
        seen.add(normalized);
        const name = get(obj, 'name');
        result.push({ address: normalized, ...(typeof name === 'string' && name ? { name } : {}) });
      }
      return;
    }
    const nested = get(obj, 'value', 'group', 'text');
    if (nested !== undefined) visit(nested, depth + 1);
  }
  visit(value);
  return result;
}

/** Unlike incoming headers, an outgoing recipient list must succeed in full. */
export function parseOutgoingAddresses(value: string | string[]): MailAddress[] {
  const invalid = (): never => { throw new Error('Invalid outgoing recipient list'); };
  const atom = "[A-Za-z0-9!#$%&'*+\\-/=?^_`{|}~]+";
  const local = `(?:${atom}(?:\\.${atom})*|"(?:[^"\\\\\\x00-\\x1f\\x7f]|\\\\[\\x20-\\x7e])+")`;
  const label = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
  const mailbox = new RegExp(`^${local}@(?:${label}(?:\\.${label})*|\\[[A-Za-z0-9:.]+\\])$`);
  // Nodemailer is intentionally forgiving (including dropping empty comma
  // fragments). Validate the complete list grammar before using its parser.
  function validate(input: string, allowGroups = true) {
    let quote = false;
    let escaped = false;
    let comment = 0;
    let angle = false;
    let literal = false;
    let cleaned = '';
    for (const char of input) {
      if (escaped) { if (!comment) cleaned += char; escaped = false; continue; }
      if (char === '\\' && (quote || comment)) { if (!comment) cleaned += char; escaped = true; continue; }
      if (comment) {
        if (char === '(') comment++;
        if (char === ')') comment--;
        continue;
      }
      if (char === '"') { quote = !quote; cleaned += char; continue; }
      if (!quote && char === '(') { comment++; cleaned += ' '; continue; }
      if (!quote && char === ')') invalid();
      cleaned += char;
    }
    if (quote || comment || escaped) invalid();
    let start = 0;
    let groupStart = -1;
    let groupEnded = false;
    const checkMailbox = (fragment: string) => {
      const text = fragment.trim();
      if (!text) invalid();
      // Scan angle wrappers outside quoted display names/local parts.
      let quoted = false;
      let escape = false;
      let open = -1;
      let close = -1;
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (escape) { escape = false; continue; }
        if (c === '\\' && quoted) { escape = true; continue; }
        if (c === '"') { quoted = !quoted; continue; }
        if (!quoted && c === '<') { if (open !== -1 || close !== -1) invalid(); open = i; }
        if (!quoted && c === '>') { if (open === -1 || close !== -1) invalid(); close = i; }
      }
      if ((open === -1) !== (close === -1)) invalid();
      const address = open === -1 ? text : text.slice(open + 1, close).trim();
      if (open !== -1 && (text.slice(close + 1).trim() || /[@<>]/.test(text.slice(0, open).replace(/"(?:[^"\\]|\\.)*"/g, '')))) invalid();
      if (!mailbox.test(address)) invalid();
    };
    quote = false;
    escaped = false;
    for (let i = 0; i < cleaned.length; i++) {
      const char = cleaned[i];
      if (escaped) { escaped = false; continue; }
      if (char === '\\' && quote) { escaped = true; continue; }
      if (char === '"') { quote = !quote; continue; }
      if (quote) continue;
      if (char === '<') { if (angle) invalid(); angle = true; continue; }
      if (char === '>') { if (!angle) invalid(); angle = false; continue; }
      if (char === '[') { if (literal) invalid(); literal = true; continue; }
      if (char === ']') { if (!literal) invalid(); literal = false; continue; }
      if (angle || literal) continue;
      if (char === ':') {
        if (!allowGroups || groupStart !== -1 || groupEnded || !cleaned.slice(start, i).trim()) invalid();
        groupStart = i + 1;
      } else if (char === ';') {
        if (groupStart === -1 || groupEnded) invalid();
        validate(cleaned.slice(groupStart, i), false);
        groupStart = -1;
        groupEnded = true;
        start = i + 1;
      } else if (char === ',' && groupStart === -1) {
        if (groupEnded) { if (cleaned.slice(start, i).trim()) invalid(); }
        else checkMailbox(cleaned.slice(start, i));
        start = i + 1;
        groupEnded = false;
      }
    }
    if (angle || literal || groupStart !== -1) invalid();
    if (groupEnded) { if (cleaned.slice(start).trim()) invalid(); }
    else checkMailbox(cleaned.slice(start));
  }
  const result: MailAddress[] = [];
  const seen = new Set<string>();
  function visit(items: ReturnType<typeof addressparser>, depth = 0) {
    if (depth > 20 || !items.length) invalid();
    for (const item of items) {
      if (item.group !== undefined) { visit(item.group, depth + 1); continue; }
      if (!item.address || !mailbox.test(item.address)) invalid();
      const at = item.address.lastIndexOf('@');
      const address = item.address.slice(0, at + 1) + item.address.slice(at + 1).toLowerCase();
      if (!seen.has(address)) {
        seen.add(address);
        result.push({ address, ...(item.name ? { name: item.name } : {}) });
      }
    }
  }
  const inputs = Array.isArray(value) ? value : [value];
  if (!inputs.length) invalid();
  for (const input of inputs) {
    if (typeof input !== 'string' || /[\r\n\x00]/.test(input)) invalid();
    validate(input);
    visit(addressparser(input));
  }
  return result;
}

function strings(value: unknown, depth = 0): string[] {
  if (depth > 20) return [];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(v => strings(v, depth + 1));
  if (record(value)) return strings(get(value, 'value', 'text'), depth + 1);
  return [];
}

// Deliberately accept only complete fields, never IDs extracted from prose/fragments.
export function normalizeMessageIds(value: unknown): string[] {
  const ids: string[] = [];
  const atom = "[A-Za-z0-9!#$%&'*+\\-/=?^_`{|}~]+";
  const dotAtom = `${atom}(?:\\.${atom})*`;
  const syntax = new RegExp(`^(${dotAtom}|"(?:[^"\\\\\\x00-\\x20\\x7f]|\\\\[\\x21-\\x7e])+")@(${dotAtom}|\\[[\\x21-\\x5a\\x5e-\\x7e]+\\])$`);
  for (const original of strings(value)) {
    const text = original.replace(/\r\n[ \t]+/g, ' ').trim();
    if (/[\x00-\x08\x0a-\x1f\x7f]/.test(text)) continue;
    const tokens = text.startsWith('<') ? text.match(/<[^<>]+>/g) : [text];
    if (!tokens || (text.startsWith('<') && tokens.join('').replace(/ /g, '') !== text.replace(/[ \t]/g, ''))) continue;
    const parsed: string[] = [];
    let valid = true;
    for (const token of tokens) {
      const bare = token.startsWith('<') ? token.slice(1, -1) : token;
      const match = syntax.exec(bare);
      if (!match) { valid = false; break; }
      parsed.push(`${match[1]}@${match[2].startsWith('[') ? match[2] : match[2].toLowerCase()}`);
    }
    if (valid) ids.push(...parsed);
  }
  return [...new Set(ids)];
}

export interface IncomingAttachment {
  filename: string;
  contentType: string;
  bytes: Buffer;
  contentId?: string;
  disposition?: string;
}
export interface ParsedIncoming {
  from_email: string;
  to_email: string;
  cc_email: string;
  bcc_email: string;
  subject: string;
  body: string;
  html_body: string;
  message_id: string | null;
  in_reply_to: string | null;
  references: string | null;
  normalized_message_id: string | null;
  parent_ids: string[];
  reference_ids: string[];
  original_date: string | null;
  original_date_raw: string | null;
  recipients: { from: MailAddress[]; to: MailAddress[]; cc: MailAddress[]; bcc: MailAddress[] };
  envelope_recipients: string[];
  attachments: IncomingAttachment[];
  headers: Record<string, unknown>;
}

function attachmentBytes(value: unknown, encoding: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value;
  if (get(value, 'type') === 'Buffer') {
    const data = get(value, 'data');
    if (Array.isArray(data) && data.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) return Buffer.from(data);
  }
  if (typeof value === 'string' && typeof encoding === 'string' && encoding.toLowerCase() === 'base64') {
    const compact = value.replace(/[\r\n\t ]/g, '');
    if (compact.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(compact)) {
      const bytes = Buffer.from(compact, 'base64');
      if (bytes.toString('base64') === compact) return bytes;
    }
  }
  // URL-only attachments are not fetched: the webhook is an untrusted SSRF boundary.
  throw new Error('Invalid or unavailable incoming attachment bytes');
}

export async function parseIncoming(payload: unknown): Promise<ParsedIncoming> {
  if (!record(payload)) throw new Error('Invalid incoming payload');
  const raw = get(payload, 'raw');
  if (raw !== undefined && typeof raw !== 'string' && !Buffer.isBuffer(raw)) throw new Error('Invalid incoming raw message');
  const rfc = typeof raw === 'string' || Buffer.isBuffer(raw)
    ? await simpleParser(raw, { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true }) : undefined;
  const headers: Record<string, unknown> = Object.create(null);
  const add = (key: string, value: unknown) => {
    const k = key.toLowerCase();
    headers[k] = headers[k] === undefined ? value : [headers[k], value];
  };
  const supplied = get(payload, 'headers');
  if (typeof supplied === 'string') {
    for (const line of supplied.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
      const colon = line.indexOf(':');
      if (colon > 0) add(line.slice(0, colon), line.slice(colon + 1).trim());
    }
  } else if (record(supplied)) {
    for (const [key, value] of Object.entries(supplied as RecordValue)) add(key, value);
  }
  const lines = get(payload, 'headerLines');
  if (Array.isArray(lines)) for (const item of lines) {
    const key = get(item, 'key');
    const line = get(item, 'line');
    if (typeof key === 'string' && typeof line === 'string' && headers[key.toLowerCase()] === undefined) {
      add(key, line.replace(/^[^:]+:\s*/, ''));
    }
  }
  if (rfc) for (const [key, value] of rfc.headers) if (headers[key] === undefined) headers[key] = value;
  const field = (...names: string[]) => get(payload, ...names) ?? get(headers, ...names) ?? get(rfc, ...names);
  const recipients = {
    from: parseAddresses(field('from')), to: parseAddresses(field('to')),
    cc: parseAddresses(field('cc')), bcc: parseAddresses(field('bcc')),
  };
  const envelope = get(payload, 'envelope');
  if (envelope !== undefined && !record(envelope)) throw new Error('Invalid incoming envelope');
  const session = get(payload, 'session');
  if (session !== undefined && !record(session)) throw new Error('Invalid incoming session');
  const envelopeValue = get(payload, 'recipients') ?? get(envelope, 'rcptTo', 'to') ?? get(session, 'recipient');
  const envelopeRecipients = parseAddresses(envelopeValue).map(a => a.address);
  if (!envelopeRecipients.length) throw new Error('Missing valid incoming envelope recipients');
  const text = field('text', 'body');
  const html = field('html', 'html_body');
  if ((text !== undefined && typeof text !== 'string') ||
      (html !== undefined && html !== false && typeof html !== 'string') ||
      (text === undefined && (html === undefined || html === false) && !rfc)) throw new Error('Invalid incoming body');
  const originalDateValue = get(headers, 'date') ?? field('date');
  const dateRaw = originalDateValue instanceof Date
      ? (Number.isFinite(originalDateValue.getTime()) ? originalDateValue.toISOString() : null)
      : strings(originalDateValue)[0] ?? null;
  const date = dateRaw ? new Date(dateRaw) : null;
  const headerText = (v: unknown) => strings(v).join(' ') || null;
  const messageId = field('messageId', 'message-id', 'message_id');
  const reply = field('inReplyTo', 'in-reply-to', 'in_reply_to');
  const references = field('references');
  const ids = normalizeMessageIds(messageId);
  const attachmentValue = get(payload, 'attachments') ?? rfc?.attachments ?? [];
  if (!Array.isArray(attachmentValue)) throw new Error('Invalid incoming attachments');
  const attachments = attachmentValue.map((a): IncomingAttachment => {
    if (!record(a)) throw new Error('Invalid incoming attachment');
    const filename = get(a, 'filename');
    const contentType = get(a, 'contentType', 'content_type');
    const cid = get(a, 'contentId', 'cid');
    const disposition = get(a, 'contentDisposition', 'disposition');
    return {
      filename: typeof filename === 'string' && filename ? filename : 'attachment',
      contentType: typeof contentType === 'string' ? contentType : 'application/octet-stream',
      bytes: attachmentBytes(get(a, 'content', 'bytes'), get(a, 'encoding', 'contentEncoding')),
      ...(typeof cid === 'string' ? { contentId: cid } : {}),
      ...(typeof disposition === 'string' ? { disposition } : {}),
    };
  });
  const join = (addresses: MailAddress[]) => addresses.map(a => a.name ? `${JSON.stringify(a.name)} <${a.address}>` : a.address).join(', ');
  return {
    from_email: join(recipients.from), to_email: join(recipients.to), cc_email: join(recipients.cc), bcc_email: join(recipients.bcc),
    subject: headerText(field('subject')) ?? '', body: typeof text === 'string' ? text : '', html_body: typeof html === 'string' ? html : '',
    message_id: headerText(messageId), in_reply_to: headerText(reply), references: headerText(references),
    normalized_message_id: ids.length === 1 ? ids[0] : null,
    parent_ids: normalizeMessageIds(reply), reference_ids: normalizeMessageIds(references),
    original_date: date && Number.isFinite(date.getTime()) ? date.toISOString() : null,
    original_date_raw: dateRaw, recipients, envelope_recipients: envelopeRecipients, attachments, headers,
  };
}

export function fingerprintIncoming(parsed: ParsedIncoming): string | null {
  if (!parsed.normalized_message_id || !parsed.original_date || parsed.recipients.from.length !== 1) return null;
  const digest = (v: string | Buffer) => createHash('sha256').update(v).digest('hex');
  return digest(JSON.stringify([
    'incoming-v1', parsed.normalized_message_id, parsed.original_date, parsed.recipients.from,
    parsed.recipients.to, parsed.recipients.cc, parsed.recipients.bcc, parsed.subject, parsed.body, parsed.html_body,
    parsed.parent_ids, parsed.reference_ids,
    parsed.attachments.map(a => [a.filename, a.contentType, a.contentId ?? null, a.disposition ?? null, digest(a.bytes)]),
  ]));
}
