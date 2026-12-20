# Architecture

## Auth and data

- Neon Auth provides Better Auth. The auth client handles sign-in and sign-up; the server auth instance handles sessions and route protection.
- `/api/auth/[...path]` forwards auth requests. `src/proxy.ts` protects `/dashboard`; API routes check the session themselves.
- Database queries use `@neondatabase/neon-js` and `@neondatabase/postgrest-js` against the Neon Data API, with the authenticated user's token. Some server-side operations use `@neondatabase/serverless` with `NEON_DATABASE_URL`.
- The session-verified signup API creates profiles through server SQL. Mailbox identity and role are server-controlled; authenticated Data API clients can update only allowed forwarding/settings columns. Owner-scoped RLS protects mail reads, and server queries explicitly enforce ownership.
- Mail writes use transaction-scoped owner locks and PostgreSQL persistence functions. Conversations store membership/pinning; messages retain content, structured recipients, read state and folders. Private Blob objects hold attachment bytes; durable references and cleanup work coordinate database/object lifecycles.
- Conversation reads return owner-scoped paginated folder summaries and cross-folder detail. Message-scoped actions remain available separately; the conversation header applies aggregate actions. See `MAIL_PIPELINE_GUIDE.md` for configuration, reset, integration limits, and required live manual validation.

## Sign-up and inbox

```mermaid
flowchart TD
    A["Sign-up in browser"] --> B["Neon Auth client"]
    B --> C["Next.js auth handler"]
    C --> D["Neon Auth (Better Auth)"]
    D --> E["Create user in neon_auth"]
    E --> F["POST /api/dns verifies session and creates managed profile through server SQL"]

    G["Open dashboard inbox"] --> H["Next.js proxy checks session"]
    H --> I["GET /api/conversations"]
    I --> J["API checks session"]
    J --> K["Owner-scoped server SQL reads conversation summaries and previews"]
    K --> L["Sanitize preview HTML and omit private storage paths and metadata"]
    L --> M["Return paginated conversations to browser"]
```

## Incoming email

```mermaid
sequenceDiagram
    participant Sender
    participant FE as ForwardEmail
    participant Hook as Incoming-mail webhook
    participant DB as Neon

    Sender->>FE: Send to alias@example.com
    FE->>Hook: POST /api/webhooks/incomingMail/{user-token}
    Hook->>Hook: Bound raw bytes and authenticate provider
    Hook->>Hook: Parse headers and full envelope addresses
    Hook->>DB: Resolve token owner and validate managed envelope addresses
    Hook->>Hook: Stage attachment bytes privately when present
    Hook->>DB: Atomically deduplicate, assign conversation and store references
    DB-->>Hook: Durable message result
    Hook-->>FE: 200 OK only after persistence
    Note over Hook,DB: Push runs after commit and cannot roll back mail
```

Each profile has a stable endpoint token stored in the server-only
`public.mail_webhook_endpoints` table (`user_id` primary key referencing profiles
with cascading deletion; unique text `token`). App-managed ForwardEmail TXT rules
use that user’s tokenized URL. Provider authentication still applies; a token in
public DNS is not an authentication secret. The shared
`GET /api/webhooks/incomingMail` route serves admin logs, not the DNS delivery URL.
The monitor shows `owner_email` without displaying endpoint tokens.

Existing DNS rules are migrated by the session-authenticated admin
`POST /api/admin/webhooks/reconcile` action in the Webhook Monitor. Environment
health uses a read-only endpoint lookup and requires the actual stored admin URL;
it does not create tokens or change DNS. See the [setup and migration checklist](README.md#per-user-incoming-webhook-setup-and-migration).

## Sending email

```mermaid
sequenceDiagram
    participant User
    participant App as Next.js
    participant Auth as Neon Auth
    participant DB as Neon
    participant SMTP as SMTP2GO

    User->>App: POST /api/send
    App->>Auth: Check session
    Auth-->>App: Session
    App->>DB: Validate source and owned attachments; persist frozen send intent
    App->>DB: Claim prepared attempt once
    DB-->>App: Frozen payload and Message-ID
    App->>SMTP: Submit once from managed profile address
    SMTP-->>App: Accepted, rejected, partial or unknown outcome
    App->>DB: Finalize outcome and persist outgoing conversation membership
    App-->>User: Durable attempt status, not a delivery guarantee
    Note over App,SMTP: Unknown outcomes are never automatically resubmitted
```

## Forwarding setup

```mermaid
sequenceDiagram
    participant User
    participant App as Next.js
    participant DB as Neon Data API
    participant CF as Cloudflare
    participant FE as ForwardEmail

    User->>App: POST /api/forwarding
    App->>DB: Save forward_to
    App->>CF: Create or update forwarding DNS record
    App->>CF: Ensure ForwardEmail MX records
    CF-->>FE: DNS changes propagate
    FE->>FE: Read forwarding rule
    Note over FE: Incoming mail is stored and forwarded
```
