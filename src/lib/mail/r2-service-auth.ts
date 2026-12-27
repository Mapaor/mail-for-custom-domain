// Web-platform only: shared by the isolated Worker and the Node service routes.
export const R2_ADMISSION_PATH = '/api/internal/r2-conformance/admit';
export const R2_CLEANUP_PATH = '/api/internal/r2-conformance/cleanup';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const encoder = new TextEncoder();
const names = ['x-r2-version', 'x-r2-timestamp', 'x-r2-request-id', 'x-r2-audience', 'x-r2-signature'];

interface ServiceRequest {
  secret: string;
  method: string;
  path: string;
  body: string;
  audience: string;
}
interface SignRequest extends ServiceRequest { timestamp?: number; requestId?: string }
interface VerifyRequest extends ServiceRequest { headers: Headers; now?: number }

function origin(value: string): boolean {
  try { return value.length <= 200 && new URL(value).origin === value && new URL(value).protocol === 'https:'; }
  catch { return false; }
}
function valid(input: ServiceRequest): boolean {
  return typeof input.secret === 'string' && encoder.encode(input.secret).byteLength >= 32 &&
    typeof input.method === 'string' && input.method.length >= 1 && input.method.length <= 16 && !/[^A-Za-z]/.test(input.method) &&
    (input.path === R2_ADMISSION_PATH || input.path === R2_CLEANUP_PATH) && typeof input.body === 'string' &&
    encoder.encode(input.body).byteLength <= 16384 && typeof input.audience === 'string' && origin(input.audience);
}
function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}
async function key(secret: string, usage: KeyUsage): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}
async function canonical(input: ServiceRequest, timestamp: string, requestId: string): Promise<Uint8Array<ArrayBuffer>> {
  const digest = hex(await crypto.subtle.digest('SHA-256', encoder.encode(input.body)));
  return encoder.encode(JSON.stringify([1, input.method.toUpperCase(), input.path, input.audience, timestamp, requestId, digest]));
}

/** timestamp and now are integer UNIX seconds; body must be the exact transmitted UTF-8 JSON. */
export async function signR2ServiceRequest(input: SignRequest): Promise<Headers> {
  const timestamp = input.timestamp === undefined ? Math.floor(Date.now() / 1000) : input.timestamp;
  const requestId = input.requestId === undefined ? crypto.randomUUID() : input.requestId;
  if (!valid(input) || !Number.isSafeInteger(timestamp) || timestamp < 0 || String(timestamp).length > 12 || typeof requestId !== 'string' || requestId.length !== 36 || !UUID.test(requestId)) {
    throw new Error('Invalid R2 service request');
  }
  const signature = hex(await crypto.subtle.sign('HMAC', await key(input.secret, 'sign'), await canonical(input, String(timestamp), requestId)));
  return new Headers({ 'x-r2-version': '1', 'x-r2-timestamp': String(timestamp),
    'x-r2-request-id': requestId, 'x-r2-audience': input.audience, 'x-r2-signature': signature });
}

export async function verifyR2ServiceRequest(input: VerifyRequest): Promise<boolean> {
  try {
    if (!valid(input)) return false;
    for (const name of input.headers.keys()) if (name.startsWith('x-r2-') && !names.includes(name)) return false;
    const timestamp = input.headers.get('x-r2-timestamp') ?? '';
    const requestId = input.headers.get('x-r2-request-id') ?? '';
    const signature = input.headers.get('x-r2-signature') ?? '';
    const now = input.now ?? Math.floor(Date.now() / 1000);
    if (input.headers.get('x-r2-version') !== '1' || input.headers.get('x-r2-audience') !== input.audience ||
        !/^(0|[1-9][0-9]{0,11})$/.test(timestamp) || String(Number(timestamp)) !== timestamp ||
                requestId.length !== 36 || !UUID.test(requestId) || signature.length !== 64 || !/^[0-9a-f]{64}$/.test(signature) ||
        !Number.isSafeInteger(now) || now < 0 || Math.abs(now - Number(timestamp)) > 60) return false;
    const bytes = new Uint8Array(32);
    for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(signature.slice(i * 2, i * 2 + 2), 16);
    return await crypto.subtle.verify('HMAC', await key(input.secret, 'verify'), bytes, await canonical(input, timestamp, requestId));
  } catch { return false; }
}
