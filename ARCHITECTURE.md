# Architecture

## Auth and data

- Neon Auth provides Better Auth. The auth client handles sign-in and sign-up; the server auth instance handles sessions and route protection.
- `/api/auth/[...path]` forwards auth requests. `src/proxy.ts` protects `/dashboard`; API routes check the session themselves.
- Database queries use `@neondatabase/neon-js` and `@neondatabase/postgrest-js` against the Neon Data API, with the authenticated user's token. Some server-side operations use `@neondatabase/serverless` with `NEON_DATABASE_URL`.
- The authenticated signup API creates a `profiles` row through Neon Data API with the user's JWT. Neon Auth owns its user table and does not allow app triggers; an owner-matching RLS insert policy protects profile creation. RLS policies also protect `emails`, whose queries filter by `user_id`.

## Sign-up and inbox

```mermaid
flowchart TD
    A["Sign-up in browser"] --> B["Neon Auth client"]
    B --> C["Next.js auth handler"]
    C --> D["Neon Auth (Better Auth)"]
    D --> E["Create user in neon_auth"]
    E --> F["POST /api/dns inserts profile through Data API under RLS"]

    G["Open dashboard inbox"] --> H["Next.js proxy checks session"]
    H --> I["GET /api/emails"]
    I --> J["API checks session and gets auth token"]
    J --> K["Neon Data API query"]
    K --> L["Filter by user_id and apply RLS"]
    L --> M["Return emails to browser"]
```

## Incoming email

```mermaid
sequenceDiagram
    participant Sender
    participant FE as ForwardEmail
    participant Hook as Incoming-mail webhook
    participant DB as Neon

    Sender->>FE: Send to alias@example.com
    FE->>Hook: POST /api/webhooks/incomingMail
    Hook->>Hook: Extract recipient alias
    Hook->>DB: Find profile and store email
    DB-->>Hook: Result
    Hook-->>FE: 200 OK
```

## Sending email

```mermaid
sequenceDiagram
    participant User
    participant App as Next.js
    participant Auth as Neon Auth
    participant DB as Neon Data API
    participant SMTP as SMTP2GO

    User->>App: POST /api/send
    App->>Auth: Check session and get token
    Auth-->>App: Session and token
    App->>DB: Get sender profile
    DB-->>App: Profile
    App->>SMTP: Send email from user's address
    SMTP-->>App: Delivery result
    App->>DB: Store email as outgoing
    App-->>User: Result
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
