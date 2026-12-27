# Isolated Preview R2 upload Worker

Offline implementation of the selected `R2_UPLOAD_DESIGN.md` upload boundary.
**Not deployed, not live-conformant, and not approved for production.** Nothing in
this directory enables the app's Cloudflare storage mode. No dependencies or
root configuration changes are required.

## Files and API

- `src/index.ts`: default Worker with `fetch(request, env): Promise<Response>`
  and `scheduled(controller, env): Promise<void>` handlers; named
  `createUploadWorker(overrides?)` exposes both for trusted test construction. Exports
  minimal structural `UploadEnv`, `UploadBucket`, and `UploadDependencies` types.
- `../../src/lib/mail/r2-service-auth.ts`: shared WebCrypto-only
  `signR2ServiceRequest`, `verifyR2ServiceRequest`, `R2_ADMISSION_PATH`, and
  `R2_CLEANUP_PATH`.
  No Node crypto import, `server-only`, Cloudflare type package, or ambient globals.
- `../../tests/r2-upload-worker.test.mjs`: real Web Streams and mock app/R2 tests.
- `../../tests/r2-service-auth.test.mjs`: shared signing/verification tests.
- `tsconfig.json`: standalone DOM-only check, also compatible with the root check.
- `wrangler.example.jsonc`: inactive placeholder, not an active Wrangler config.
  It contains neither a real bucket name nor a service secret.

Construction hooks override fetch, the fixed-length stream factory, and timers.
They are not environment bindings or request options. Production construction
uses Cloudflare's `FixedLengthStream` through a module-local declaration; Node
models use a backpressured `TransformStream` with fixed-length accounting.

## Environment contract (future operator configuration only)

| Binding/setting | Required contract |
| --- | --- |
| `UPLOAD_BUCKET` | Isolated private Preview bucket binding; this code calls only `put` |
| `UPLOAD_APP_ORIGIN` | Fixed exact HTTPS app service origin, no path/trailing slash/credentials |
| `UPLOAD_AUDIENCE` | Fixed exact HTTPS trusted Preview deployment origin, matching the app's pinned audience |
| `CLOUDFLARE_UPLOAD_SERVICE_SECRET` | Dedicated shared service secret, at least 32 UTF-8 bytes |
| `CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS` | Comma-separated reviewed exact HTTPS origins; no wildcard (maximum 16) |
| `CLOUDFLARE_UPLOAD_BUCKET_EPOCH` | Immutable opaque identifier, 1–200 characters: alphanumeric first, then alphanumeric or `._:/-` |
| `ENVIRONMENT` | Exactly `preview`; all other values, including `production`, fail closed |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | Optional server-only Preview protection bypass; forwarded only to the configured app service, never to browsers or R2; HMAC remains required |

The Worker setting is a fail-closed phase constraint, **not proof of trusted
platform identity**. The app must independently require trusted platform Preview
identity, its server-only conformance flag, pinned audience/epoch, and isolated
test-owner authorization. Never expose secrets to arbitrary PR previews. Origin
checks/CORS alone do not authenticate non-browser callers.

## Browser protocol

`PUT /v1/uploads/<UUID>` with a mandatory exact allowlisted `Origin`,
`Authorization: Bearer <opaque32BytesBase64url>`, and the exact normalized
`Content-Type` returned by the app. Use `credentials: omit`; send raw bytes.
UUIDs use canonical lowercase RFC UUID form (versions 1–8, RFC variant). Tokens
use canonical unpadded base64url encoding (43 characters, valid final bits).
No query, alternate path, cookies, client storage conditions, content ranges, or
client checksum options are accepted. Types are lowercase bare MIME types,
without parameters; only absent or exact `identity` content encoding is accepted.
The limit is inclusive 4 MiB. Declared length is optional but must match the grant.

`OPTIONS` is supported only for the same valid resource and reviewed origin.
Requested method must be `PUT`; requested headers must be a nonempty,
nonduplicated subset of `Authorization, Content-Type`. No private-network
preflight, cookies, credentials, or wildcards. Responses vary on Origin, echo only
reviewed origins, and use a 300-second preflight cache. Preflight never admits.

Success: HTTP 200, `{"version":1,"ok":true}`. No key, token, ETag, or readiness
claim is returned. Errors are small generic JSON codes: 401 token, 403 context or
schema/cancellation, 409 conflict/consumed, 410 expiry, 413 length, 415 type or
encoding, 422 digest, 429 capacity, 503 dependency/timeout. Safe CORS also applies
to reviewed-origin errors. Unknown provider errors are always 503; text matching
on an R2 exception is not reliable evidence of checksum failure. Currently 422
can be relayed from admission; there is no invented R2 checksum error classifier.
No request, token, key, exception message, or secret is logged by this code.

## App admission integration

Before reading the upload body, make exactly one POST to the fixed
`UPLOAD_APP_ORIGIN + /api/internal/r2-conformance/admit`, with redirects forbidden,
no cookies, and a 10-second deadline covering signing, fetch, and JSON reading.
No retry follows a rejection, timeout, or lost response. The main-app implementation
is `src/lib/mail/r2-conformance.ts`; see [the Preview runbook](../../R2_PREVIEW_VALIDATION.md)
for identity, resource-pin, and synthetic-admin gates. Exact request body:

```text
{version:1, uploadId, token, contentType, epoch, audience}
```

Property order above is used in `JSON.stringify`; the exact resulting string is
signed and transmitted. The app verifies the signature against the **raw exact
UTF-8 body**, caps it at 16 KiB before parsing, and atomically calls Neon admission
under its trusted Preview/flag/owner gates. It returns once:

```text
{version:1, uploadId, admissionId, key, size, contentType, checksum, epoch, audience}
```

Return HTTP 200 and `application/json`. All fields are mandatory, with no extra
fields: canonical UUIDs, `outgoing-fenced/v1/<UUID>` key, integer size 0–4194304,
request-exact type, lowercase 64-hex SHA-256, environment-exact epoch/audience.
The Worker reads response JSON incrementally into at most 16 KiB, checks declared
response length if present, rejects invalid UTF-8/schema, and never trusts a
browser key. Error bodies are discarded, not exposed or logged.

### Shared service authentication

`signR2ServiceRequest({secret, method, path, body, timestamp?, requestId?, audience})`
returns `Promise<Headers>`. `verifyR2ServiceRequest({secret, method, path, body,
headers, audience, now?})` returns `Promise<boolean>`. `timestamp` and `now` use
integer UNIX **seconds**, not milliseconds. The path must be the literal exported
`R2_ADMISSION_PATH` or `R2_CLEANUP_PATH`; arbitrary paths and URL/query/encoding
variants are rejected. Signatures cannot be reused across those paths. Audience
must be an exact HTTPS origin. Both helpers enforce the 16 KiB UTF-8 body cap and
secret minimum.

Headers: `x-r2-version: 1`, `x-r2-timestamp`, `x-r2-request-id` (UUID),
`x-r2-audience`, and lowercase hex `x-r2-signature`. HMAC-SHA-256 signs UTF-8:

```text
JSON.stringify([1, method.toUpperCase(), path, audience, timestampString,
                requestId, sha256Hex(UTF8body)])
```

Verification rejects unknown `x-r2-*` headers, missing/duplicate/malformed fields,
and skew greater than 60 seconds in either direction. It uses WebCrypto
`subtle.verify`, not handwritten comparison/crypto. Other HTTP headers are not
part of service authentication. A signed request ID is not a replay ledger;
Neon's atomic one-use admission must reject *every* second grant, including the
same service request ID. The service secret is never a public bearer token.
The helpers accept one secret per call; a future app-side controlled key rotation
overlap can verify separately with the previous secret without reissuing grants.

## Streaming and failure semantics

The 60-second total deadline starts conservatively at admission dispatch, before
response parsing or pumping. Each upload read (including zero-byte and EOF reads)
has a 10-second idle deadline. The total also bounds writer backpressure and the
entire R2 promise, including a provider which never starts reading or acknowledges.
Browser AbortSignal cancellation aborts admission and/or the upload pipeline.

For N > 0 the Worker uses the readable half of `FixedLengthStream(N)` directly.
It forwards at most N−1 bytes before EOF, retains only the final byte, and releases
that byte only after exact N-byte EOF. Short/long/errored/cancelled input aborts
the writer and cancels input. It does not tee, decompress, or accumulate the file.
For N = 0, EOF is required before a PUT with an empty ArrayBuffer; any chunk fails
closed. All writes force precisely:

- `onlyIf: new Headers({ 'If-None-Match': '*' })`
- reserved `sha256` (lowercase digest string)
- trusted `httpMetadata.contentType`

Each grant permits at most one R2 `put`. Conditional `null` is 409. Both pump and
provider futures are observed, and either failure cancels the peer; unread R2
streams are also cancelled to unblock writes when the provider fails before
pulling. Cleanup catches cancellation/abort rejections and never waits indefinitely
for an unresponsive provider's cleanup. Deadlines return a bounded failure; they
**cannot revoke a remote write or prove it did not commit**.

On any ambiguous result, the browser asks authenticated app completion; it does
not retry PUT. Never reset issuance or overwrite a key. Main-app recovery,
verification, accounting and durable retirement remain required. Retirement
installs permanent zero-byte markers at the same keys, not physical deletes.
Generic cleanup/lifecycle rules must not delete fenced objects/markers. Keep
markers for the bucket epoch's lifetime; rotate neither bucket nor epoch while
records require it. The Worker itself never completes, retires, deletes, or reads
objects, and never marks attachments ready.

## One-minute recovery scheduling

The default `scheduled(controller, env)` handler makes one service call per
invocation, without retry. `createUploadWorker(overrides?)` exposes the same
handler with the existing offline fetch/timer hooks. It validates the same
Preview-only environment (including the origin allowlist and bucket binding),
ignores event parameters, and signs the exact string:

```text
JSON.stringify({version:1, epoch:env.CLOUDFLARE_UPLOAD_BUCKET_EPOCH,
                audience:env.UPLOAD_AUDIENCE})
```

It sends only that envelope by POST to the fixed
`UPLOAD_APP_ORIGIN + R2_CLEANUP_PATH`, where
`R2_CLEANUP_PATH = '/api/internal/r2-conformance/cleanup'`. Credentials are omitted
and redirects are forbidden. A **55-second total deadline** covers signing and
fetch; timeout signals abort and bounds the handler even if fetch ignores
cancellation. Response bodies are discarded, never read or logged, including
responses arriving after timeout.
Any 2xx status acknowledges the invocation. Non-2xx, invalid configuration,
timeout and fetch failure reject the scheduled handler with only
`r2_cleanup_unavailable`, making failure visible to the scheduler without leaking
upstream errors or payloads. No upload/token/key/content or canary is scheduled;
this handler does not access R2 directly. Ordinary Worker fetch behavior is
unchanged: there is **no public cleanup endpoint**, including via OPTIONS.

The main app owns the internal cleanup route: independently require trusted
Preview identity, its conformance flag, the shared service signature over the
exact raw body and cleanup path, and pinned epoch/audience before running bounded
recovery/retirement. Durable app/Neon work remains authoritative; timeout is not
proof remote cleanup failed and a later tick must safely resume pending work.
On idle recovery passes the app also resumes its durable registered-marker audit.
The scan is bounded and is not a full bucket orphan inventory; monitor completion
age and missing/unexpected-marker incident counters independently. A backlog can
delay audits. Do not enable the schedule before app/recovery gates are ready.

`wrangler.example.jsonc` includes the **inactive example only** cron
`* * * * *` (once per minute). No active Worker schedule or Vercel production cron
was created or changed. An explicitly approved isolated Preview deployment must
wire and monitor its own scheduler; the example does not deploy or enable it.

## Local validation only

From the repository root:

```sh
node --test tests/r2-service-auth.test.mjs tests/r2-upload-worker.test.mjs
node node_modules/typescript/bin/tsc -p workers/r2-upload/tsconfig.json
node node_modules/typescript/bin/tsc --noEmit --incremental false
```

Tests are offline. They use real Web Streams but mock R2, the app and timers; they
do **not** establish live binding atomicity/checksum/known-length semantics or
browser conformance. The full existing suite remains available via `npm test`.

## Deployment gates

**Do not deploy from this change. No production deployment before conformance.**
The inactive example is deliberately not `wrangler.jsonc`. No service settings,
secrets, bucket settings, routes, DNS, public access or deployment were changed.

A later explicitly approved isolated Preview conformance deployment requires the
app admission route with trusted Preview identity/flag gates, Neon one-use
transactions, completion verification, permanent-marker retirement/recovery,
accounting, and protected readiness checks. Use a separate bucket/epoch, Worker,
Neon branch, service keys and scoped credentials. Keep `r2.dev`, bucket public
custom domains and bucket browser CORS disabled. Audit platform/access logging
and tracing separately so URLs/headers/bodies/secrets cannot leak; application
silence alone does not configure platform log retention.

Before any production work, collect every design conformance gate, including real
conditional concurrency/replay, lost responses, late EOF/cancel/checksum/stream
failures, marker-before-late-write fencing, browser CORS and actual resource costs.
An approved Preview deployment is for collecting this evidence, not bypassing it.
Never silently replace a failed binding contract with presigned URLs or a reusable
grant. Normal production Cloudflare mode stays closed.
