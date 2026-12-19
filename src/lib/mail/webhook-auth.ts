
import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';

export class WebhookAuthUnavailableError extends Error {
  readonly status = 503;

  constructor() {
    super('Incoming mail authentication is unavailable');
    this.name = 'WebhookAuthUnavailableError';
  }
}


function normalizeIP(value: string): string | null {
  // Reject lists, ports, zone identifiers and hostnames rather than guessing a peer.
  const version = isIP(value);
  if (!version || value.includes('%')) return null;
  // One representation for IPv4, IPv4-mapped IPv6 and compressed IPv6.
  const address = version === 4 ? `::ffff:${value}` : value;
  return new URL(`http://[${address}]/`).hostname.toLowerCase();
}

async function publishedAddresses(): Promise<Set<string>> {
  const resolver = new Resolver({ timeout: 2000, tries: 1 });
  try {
    const hosts = await Promise.all(['mx1.forwardemail.net', 'mx2.forwardemail.net'].map(async host => {
      const answers = await Promise.all([
        resolver.resolve4(host),
        resolver.resolve6(host),
      ].map(query => query.catch((error: NodeJS.ErrnoException): string[] => {
        // An absent address family is valid; resolver outages are not.
        if (error.code === 'ENODATA' || error.code === 'ENOTFOUND') return [];
        throw error;
      })));
      const addresses = answers.flat();
      if (!addresses.length) throw new WebhookAuthUnavailableError();
      return addresses;
    }));
    return new Set(hosts.flat().map(normalizeIP).filter((ip): ip is string => ip !== null));
  } catch {
    throw new WebhookAuthUnavailableError();
  } finally {
    resolver.cancel();
  }
}

/** Free-plan provider authentication; no paid signature keys or adapter secrets. */
export async function authenticateIncoming(request: Request): Promise<boolean> {
  // This environment flag is trusted deployment configuration, never a request header.
  // Outside Vercel a Fetch Request has no authenticated socket peer information.
  if (process.env.VERCEL !== '1') throw new WebhookAuthUnavailableError();
  const header = request.headers.get('x-vercel-forwarded-for');
  const peer = header ? normalizeIP(header) : null;
  if (!peer) return false;
  return (await publishedAddresses()).has(peer);
}
