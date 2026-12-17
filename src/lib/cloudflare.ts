/**
 * Cloudflare API integration for managing DNS records
 */

import {
  isEmailForwardingTarget,
  parseForwardEmailRecord,
  parseForwardEmailRecords,
  unwrapDnsContent,
  type ForwardEmailDnsRecord,
} from '@/lib/forward-email-rules';

const CLOUDFLARE_API_KEY = process.env.CLOUDFLARE_API_KEY;
const CLOUDFLARE_ZONE_ID = process.env.CLOUDFLARE_ZONE_ID;
const CLOUDFLARE_API_URL = 'https://api.cloudflare.com/client/v4';
const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://mail.example.com';
const APEX_DOMAIN = (process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com').replace(/\.$/, '').toLowerCase();

type CloudflareDNSRecord = ForwardEmailDnsRecord;

export function getForwardEmailWebhookUrl(): string {
  return `${SITE_URL.replace(/\/$/, '')}/api/webhooks/incomingMail`;
}

function normalizeRecipientKey(recipient: string): string {
  return recipient.trim().toLowerCase().replace(/\/{2,}api\/webhooks\/incomingmail\/?$/, '/api/webhooks/incomingmail');
}

/**
 * Check if auto-registration is enabled
 */
export function isAutoRegisterEnabled(): boolean {
  return process.env.ALLOW_AUTO_REGISTER === 'TRUE';
}

/**
 * Build ForwardEmail DNS record content
 */
export function buildForwardEmailDNS(alias: string, forwardTo?: string): string {
  const webhookUrl = getForwardEmailWebhookUrl();
  
  if (forwardTo) {
    return `"forward-email=${alias}:${forwardTo},${alias}:${webhookUrl}"`;
  }
  
  return `"forward-email=${alias}:${webhookUrl}"`;
}

/**
 * Ensure the domain has the MX records required by ForwardEmail.
 */
export async function ensureForwardEmailMXRecords(): Promise<{ success: boolean; error?: string }> {
  if (!CLOUDFLARE_API_KEY || !CLOUDFLARE_ZONE_ID) {
    console.error('❌ Cloudflare credentials not configured');
    return {
      success: false,
      error: 'Cloudflare API not configured',
    };
  }

  try {
    const response = await fetch(
      `${CLOUDFLARE_API_URL}/zones/${CLOUDFLARE_ZONE_ID}/dns_records?type=MX&name=@`,
      {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${CLOUDFLARE_API_KEY}`,
          'Content-Type': 'application/json',
        },
      }
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
      return {
        success: false,
        error: data.errors?.[0]?.message || 'Failed to list MX records',
      };
    }

    const requiredRecords = [
      { content: 'mx1.forwardemail.net', priority: 10 },
      { content: 'mx2.forwardemail.net', priority: 10 },
    ];

    const existingRecords = (data.result as CloudflareDNSRecord[] | undefined) || [];
    const missingRecords = requiredRecords.filter(
      (record) => !existingRecords.some((existing) => existing.content === record.content && existing.priority === record.priority)
    );

    for (const record of missingRecords) {
      const createResponse = await fetch(
        `${CLOUDFLARE_API_URL}/zones/${CLOUDFLARE_ZONE_ID}/dns_records`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${CLOUDFLARE_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            type: 'MX',
            name: '@',
            content: record.content,
            priority: record.priority,
            ttl: 3600,
            proxied: false,
          }),
        }
      );

      const createData = await createResponse.json();

      if (!createResponse.ok || !createData.success) {
        return {
          success: false,
          error: createData.errors?.[0]?.message || `Failed to create MX record ${record.content}`,
        };
      }
    }

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

/**
 * Create a DNS TXT record in Cloudflare for email forwarding
 */
export async function createForwardEmailDNS(
  alias: string,
  forwardTo?: string
): Promise<{ success: boolean; error?: string; record?: CloudflareDNSRecord }> {
  if (!CLOUDFLARE_API_KEY || !CLOUDFLARE_ZONE_ID) {
    console.error('❌ Cloudflare credentials not configured');
    return {
      success: false,
      error: 'Cloudflare API not configured',
    };
  }

  const content = buildForwardEmailDNS(alias, forwardTo);

  try {
    console.log('Creating Cloudflare DNS record:', { alias, content });

    const response = await fetch(
      `${CLOUDFLARE_API_URL}/zones/${CLOUDFLARE_ZONE_ID}/dns_records`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${CLOUDFLARE_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          type: 'TXT',
          name: '@', // Root domain
          content,
          ttl: 3600,
          proxied: false, // Only DNS, no Cloudflare proxy
        }),
      }
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
      console.error('❌ Cloudflare API error:', data);
      return {
        success: false,
        error: data.errors?.[0]?.message || 'Failed to create DNS record',
      };
    }

    console.log('DNS record created successfully:', data.result.id);

    return {
      success: true,
      record: data.result,
    };
  } catch (error) {
    console.error('Error creating DNS record:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

/**
 * List all Forward Email TXT records in the Cloudflare zone, following pagination.
 */
export async function listForwardEmailDNS(): Promise<{
  success: boolean;
  records?: CloudflareDNSRecord[];
  error?: string;
}> {
  if (!CLOUDFLARE_API_KEY || !CLOUDFLARE_ZONE_ID) {
    return { success: false, error: 'Cloudflare API not configured' };
  }

  try {
    const records: CloudflareDNSRecord[] = [];
    let page = 1;
    let totalPages = 1;

    do {
      const response = await fetch(
        `${CLOUDFLARE_API_URL}/zones/${CLOUDFLARE_ZONE_ID}/dns_records?type=TXT&per_page=100&page=${page}`,
        {
          method: 'GET',
          headers: {
            'Authorization': `Bearer ${CLOUDFLARE_API_KEY}`,
            'Content-Type': 'application/json',
          },
        }
      );
      const data = await response.json();

      if (!response.ok || !data.success) {
        return {
          success: false,
          error: data.errors?.[0]?.message || 'Failed to list DNS records',
        };
      }

      records.push(...((data.result || []) as CloudflareDNSRecord[]));
      totalPages = Number(data.result_info?.total_pages) || 1;
      page += 1;
    } while (page <= totalPages);

    return {
      success: true,
      records: records.filter((record) => {
        const recordName = record.name.replace(/\.$/, '').toLowerCase();
        return (recordName === APEX_DOMAIN || recordName === '@')
          && unwrapDnsContent(record.content || '').toLowerCase().includes('forward-email=');
      }),
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

async function updateForwardEmailRecords(
  alias: string,
  shouldRemove: (recipient: string) => boolean,
  recipientsToAdd: string[] = [],
): Promise<{ success: boolean; error?: string; records?: CloudflareDNSRecord[] }> {
  const listed = await listForwardEmailDNS();
  if (!listed.success || !listed.records) {
    return { success: false, error: listed.error || 'Failed to list DNS records' };
  }

  const records = listed.records;
  const aliasKey = alias.toLowerCase();
  const added = new Set(parseForwardEmailRecords(records)
    .filter((entry) => entry.alias === aliasKey && !shouldRemove(entry.recipient))
    .map((entry) => normalizeRecipientKey(entry.recipient)));
  const newRecipients = recipientsToAdd.filter((recipient) => {
    const key = normalizeRecipientKey(recipient);
    if (added.has(key)) return false;
    added.add(key);
    return true;
  });

  for (const record of records) {
    const entries = parseForwardEmailRecord(record);
    const matchingEntries = entries.filter((entry) => entry.alias === aliasKey && shouldRemove(entry.recipient));
    if (matchingEntries.length === 0) continue;

    const remainingEntries = entries.filter((entry) => !(entry.alias === aliasKey && shouldRemove(entry.recipient)));
    if (remainingEntries.length === 0) {
      if (!record.id) return { success: false, error: 'Cloudflare record ID is missing' };
      const result = await deleteForwardEmailDNS(record.id);
      if (!result.success) return { success: false, error: result.error || 'Failed to delete DNS record' };
      continue;
    }

    if (!record.id) return { success: false, error: 'Cloudflare record ID is missing' };
    const wasQuoted = record.content.trim().startsWith('"') && record.content.trim().endsWith('"');
    const content = `forward-email=${remainingEntries.map((entry) => entry.raw).join(',')}`;
    const response = await fetch(`${CLOUDFLARE_API_URL}/zones/${CLOUDFLARE_ZONE_ID}/dns_records/${record.id}`, {
      method: 'PATCH',
      headers: {
        'Authorization': `Bearer ${CLOUDFLARE_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ content: wasQuoted ? `"${content}"` : content }),
    });
    const data = await response.json();
    if (!response.ok || !data.success) {
      return { success: false, error: data.errors?.[0]?.message || 'Failed to update DNS record' };
    }
  }

  if (newRecipients.length > 0) {
    if (!CLOUDFLARE_API_KEY || !CLOUDFLARE_ZONE_ID) {
      return { success: false, error: 'Cloudflare API not configured' };
    }

    const prefix = 'forward-email=';
    const maxContentLength = 255;
    const newRecords: string[] = [];
    let current = prefix;
    for (const recipient of newRecipients) {
      const entry = `${alias}:${recipient}`;
      const addition = `${current === prefix ? '' : ','}${entry}`;
      if (current.length + addition.length + 2 > maxContentLength && current !== prefix) {
        newRecords.push(current);
        current = `${prefix}${entry}`;
      } else {
        current += addition;
      }
      if (current.length + 2 > maxContentLength) {
        return { success: false, error: 'A forwarding rule exceeds the DNS TXT record length limit' };
      }
    }
    if (current !== prefix) newRecords.push(current);

    for (const content of newRecords) {
      const response = await fetch(`${CLOUDFLARE_API_URL}/zones/${CLOUDFLARE_ZONE_ID}/dns_records`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${CLOUDFLARE_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ type: 'TXT', name: '@', content: `"${content}"`, ttl: 3600, proxied: false }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        return { success: false, error: data.errors?.[0]?.message || 'Failed to create DNS record' };
      }
    }
  }

  return { success: true };
}

export async function setForwardEmailAliasRecipients(
  alias: string,
  recipients: string[],
): Promise<{ success: boolean; error?: string }> {
  const normalizedRecipients = [...new Set(recipients.map((recipient) => recipient.trim()).filter(Boolean))];
  return updateForwardEmailRecords(alias, isEmailForwardingTarget, normalizedRecipients);
}

export async function setUserForwardTo(
  alias: string,
  previousRecipient: string | null | undefined,
  nextRecipient: string | null,
): Promise<{ success: boolean; error?: string }> {
  const previous = previousRecipient?.trim().toLowerCase();
  const next = nextRecipient?.trim();
  return updateForwardEmailRecords(
    alias,
    (recipient) => isEmailForwardingTarget(recipient) && !!previous && recipient.toLowerCase() === previous && previous !== next?.toLowerCase(),
    next ? [next] : [],
  );
}

export async function ensureForwardEmailAlias(
  alias: string,
  forwardTo?: string | null,
): Promise<{ success: boolean; error?: string; record?: CloudflareDNSRecord }> {
  const listed = await listForwardEmailDNS();
  if (!listed.success || !listed.records) {
    return { success: false, error: listed.error || 'Failed to list DNS records' };
  }

  const additions = [forwardTo, getForwardEmailWebhookUrl()].filter((value): value is string => !!value);
  const result = await updateForwardEmailRecords(alias, () => false, additions);
  if (!result.success) return result;
  const record = listed.records.find((candidate) => parseForwardEmailRecord(candidate).some((entry) => entry.alias === alias.toLowerCase()));
  return { success: true, record };
}

export async function removeForwardEmailAppWebhook(alias: string): Promise<{ success: boolean; error?: string }> {
  const webhook = normalizeRecipientKey(getForwardEmailWebhookUrl());
  const result = await updateForwardEmailRecords(
    alias,
    (recipient) => normalizeRecipientKey(recipient) === webhook,
  );
  return { success: result.success, error: result.error };
}

/**
 * Delete a DNS record by ID
 */
export async function deleteForwardEmailDNS(recordId: string): Promise<{
  success: boolean;
  error?: string;
}> {
  if (!CLOUDFLARE_API_KEY || !CLOUDFLARE_ZONE_ID) {
    return {
      success: false,
      error: 'Cloudflare API not configured',
    };
  }

  try {
    const response = await fetch(
      `${CLOUDFLARE_API_URL}/zones/${CLOUDFLARE_ZONE_ID}/dns_records/${recordId}`,
      {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${CLOUDFLARE_API_KEY}`,
          'Content-Type': 'application/json',
        },
      }
    );

    const data = await response.json();

    if (!response.ok || !data.success) {
      return {
        success: false,
        error: data.errors?.[0]?.message || 'Failed to delete DNS record',
      };
    }

    return {
      success: true,
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}
