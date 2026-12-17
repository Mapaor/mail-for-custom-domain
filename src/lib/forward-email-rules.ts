export const MAX_FORWARD_EMAIL_RECIPIENTS = 50;
export const MAX_FORWARD_EMAIL_EMAILS_PER_RECORD = 5;
export const MAX_FORWARD_EMAIL_DESTINATIONS_PER_RECORD = 6;

export interface ForwardEmailDnsRecord {
  id?: string;
  type: string;
  name: string;
  content: string;
  ttl: number;
  proxied?: boolean;
  priority?: number;
}

export interface ForwardEmailRuleEntry {
  alias: string | null;
  recipient: string;
  recordId?: string;
  raw: string;
}

export function unwrapDnsContent(content: string): string {
  const trimmed = content.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.substring(1, trimmed.length - 1);
  }
  return trimmed;
}

export function parseForwardEmailRecord(record: ForwardEmailDnsRecord): ForwardEmailRuleEntry[] {
  const content = unwrapDnsContent(record.content);
  const marker = content.toLowerCase().indexOf('forward-email=');
  if (marker < 0) return [];

  const value = content.slice(marker + 'forward-email='.length);
  return value.split(',').map((raw) => {
    const entry = raw.trim();
    const separator = entry.indexOf(':');
    return {
      alias: separator > 0 ? entry.slice(0, separator).trim().toLowerCase() : null,
      recipient: separator > 0 ? entry.slice(separator + 1).trim() : entry,
      recordId: record.id,
      raw: entry,
    };
  }).filter((entry) => entry.recipient.length > 0);
}

export function parseForwardEmailRecords(records: ForwardEmailDnsRecord[]): ForwardEmailRuleEntry[] {
  return records.flatMap(parseForwardEmailRecord);
}

export function isEmailForwardingTarget(target: string): boolean {
  return /^[^\s@,:]+@[^\s@,:]+\.[^\s@,:]+$/.test(target);
}

export function isSimpleForwardingAlias(alias: string): boolean {
  return /^[a-z0-9](?:[a-z0-9.-]{0,61}[a-z0-9])?$/.test(alias)
    && !alias.includes('..');
}
