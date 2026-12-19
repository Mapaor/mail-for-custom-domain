# Conversations Implementation Plan

## Purpose

Replace the current “selected message plus nested history” experience with a familiar conversation view. A conversation is the unit shown in the inbox and opened by the user; it contains one or more individual email messages. A message remains the source of truth for its own content, recipients, headers, attachments, and message-specific actions.

The opening sections define product behavior and data concepts; the later implementation-mapping section translates them into application and database changes.

## Implementation scope and operating assumptions

- There are only two operator-controlled deployments, at two domains. Existing messages, attachment data, and message-level state are disposable. Breaking schema/API/UI changes and a temporary maintenance window are acceptable.
- Do not implement legacy message migration, backfill, historical attachment recovery, dual writes, backward-compatible APIs, or an automated migration framework. Replace the disposable mail data with the new model rather than preserving old grouping decisions.
- Deployment remains manual: for existing legacy databases, run the clearly named one-time `database-migration-reset-mail.sql`, then run the repeatable `database-setup.sql`; fresh databases run setup only. Then commit/push the implementation to trigger Vercel deployment. The reset preserves accounts, profiles, DNS/forwarding configuration, and unrelated data; never repeat it after new mail is stored.
- Thorough manual validation by the operator is the acceptance method. Do not add a test suite, test runner, automated fixtures, or test infrastructure. Keep a concrete manual checklist and record provider/deployment verification results. Normal build/type/lint checks may still be used; they do not replace manual validation.
- Runtime correctness still requires ownership constraints, transactions, idempotency, secure rendering, and cleanup. Disposable historical data does not make future ingestion or send failures acceptable.
- Free-tier operation is a core requirement. Do not implement paid-provider opt-ins, paid signature authentication, paid larger-ingress options, or automatic upgrades. Use direct ForwardEmail-to-Vercel IP authentication, Vercel Hobby-compatible daily cleanup, and private Blob within Hobby quotas. If a free-tier limit blocks a feature, document the limitation rather than assuming a paid plan. Blob quota exhaustion can interrupt attachment mail; attachment-free mail must not depend on Blob availability.

## Product principles

1. **A conversation is a container, not a merged email.** Do not combine message bodies or recipient lists into a synthetic message.
2. **Messages retain their identity.** Each message has its own sender, recipients, timestamps, body, attachments, and standard email threading headers.
3. **Conversation and message actions have explicit scope.** The UI must make clear whether an action affects one message or the entire conversation.
4. **Threading follows email headers.** Use message identifiers and reply references rather than subject similarity or recipient overlap as the primary basis for grouping.
5. **The app shows the mailbox data it has.** A conversation may differ across users’ mailboxes. The app does not control copies held by external mail providers.

## Conversation and message responsibilities

### Conversation

A conversation is a user-scoped, persistent grouping of related messages. It has an internal identifier and owns conversation-level state, including:

- Pinned or unpinned status.
- Conversation-level operations such as mark all read/unread, move to Trash, archive, restore, and permanently delete from Trash.
- List presentation derived from its messages, such as its latest message, message count, and aggregate unread state.

A conversation does not own a single canonical recipient list. Recipients may differ from one message to another, and Bcc recipients must not be treated as visible conversation participants.

A standalone email is represented as a conversation containing exactly one message. It uses the same detail view and action model as a multi-message conversation.

### Message

A message belongs to one conversation and retains its own:

- Sender and recipient fields (`To`, `Cc`, and, when available, `Bcc`).
- Subject and message identifiers, including reply/reference headers.
- Body, attachments, timestamps, and per-message read state.
- Actions that target that particular message, including Reply, Reply All, Forward, and Delete message.

Message-level read state is retained so users can mark a range of messages read or unread without reducing all read state to one conversation boolean.

## Conversation grouping and lifecycle

- Associate messages using standard message identifiers and `In-Reply-To` / `References` relationships.
- Do not group messages solely because their subjects match. Subject prefixes such as `Re:` and `Fwd:` are not sufficient evidence of a thread relationship.
- Do not use recipient overlap to infer a conversation. Recipients are message-specific and can change within a conversation.
- When a message matches a known conversation, add it to that conversation. When no known message matches, create a new conversation.
- If a parent message arrives after a child was already assigned to another conversation, reconcile the groups only when the child has a unique, valid direct `In-Reply-To` link to that parent. Do not merge established conversations from a `References`-only bridge. The merge behavior must be deterministic and preserve message-level state.
- If a message that once connected messages is deleted, do not automatically split the remaining messages into separate conversations. Preserve established conversation membership unless a deliberate future product rule says otherwise.
- Messages with absent or unusable threading headers may remain standalone conversations. The interface should not imply certainty where the available email metadata cannot establish a relationship.

The conversation identifier is internal to this app and user-scoped. It is not an email protocol identifier and is not shared with external mailbox providers.

## Conversation detail experience

Opening a conversation displays a conversation header followed by a flat chronological stack of message cards:

- Messages are ordered oldest at the top and newest at the bottom.
- The latest message is expanded by default; older messages are collapsed by default.
- Each message can be expanded or collapsed independently.
- There is no need for a global expand-all or collapse-all control.
- A collapsed message shows enough context to identify it, such as sender, date, and a short body preview.
- An expanded message shows its content and attachments, plus its message-level actions.
- The conversation header exposes conversation-level actions and summary information.
- Avoid nested indentation to represent the thread. The chronological stack and per-message summaries express the relationship more clearly.

This layout applies equally to a one-message conversation. In that case the single message is expanded by default, and the conversation still has its own header and actions.

## Action scope and behavior

### Conversation-level actions

- **Pin/unpin:** Applies to the conversation and is stored once at conversation level. The conversation list reflects this state.
- **Mark all read / mark all unread:** Applies to all messages currently in the conversation.
- **Move conversation to Trash:** The default conversation-level delete action moves all messages in the conversation to Trash together, following the app’s existing recoverable-trash behavior.
- **Archive conversation:** Moves all messages in the conversation to Archived together.
- **Permanently delete conversation:** Available only from Trash and permanently removes only messages in the conversation that are currently in Trash. Messages in Inbox or Archived remain intact. Label the action “Permanently delete trashed messages” and require explicit confirmation stating the number of messages that will be permanently deleted.

Conversation-level move-to-Trash and archive actions affect every message in the conversation and only data stored by this app. They do not change read, pinned, or deleted state in participants’ external mailboxes. Restoring a conversation from Trash moves only its messages currently in Trash back to the Inbox; restoring a conversation from Archived moves only its archived messages back to the Inbox. Restoring one message affects only that message. This folder-scoped restore behavior prevents messages that the user left in another folder from being moved unexpectedly.

### Message-level actions

- **Reply:** Replies to the sender of the selected message only.
- **Reply All:** Replies to the sender and the selected message’s visible `To` and `Cc` recipients, excluding the current user’s app-managed addresses and duplicate addresses.
- **Forward:** Forwards the selected message to recipients chosen by the user.
- **Move message to Trash:** The default message-level delete action moves only the selected message to Trash and leaves the rest of the conversation available.
- **Archive/restore message:** Changes the folder of only the selected message.
- **Permanently delete message:** Available only for a message in Trash and permanently removes only that message. Require explicit confirmation. Deleting the last message removes the empty conversation in the same database transaction.
- **Mark read/unread relative to this message:** Supports range operations described below.

Actions must be labeled or positioned so users can distinguish message-level effects from conversation-level effects.

## Read and unread behavior

Read state remains per message. A conversation appears unread if any surviving message in it is unread, including messages in another folder or not yet loaded into the detail view.

Provide these operations:

- **Open conversation:** Mark only the messages actually loaded into the active detail view read. Messages not loaded, including paginated older messages and arrivals racing the request, remain unchanged until loaded or explicitly marked read.
- **Mark conversation read:** Mark every message in the conversation read.
- **Mark conversation unread:** Mark every message in the conversation unread.
- **Mark read up to here:** In oldest-to-newest display order, mark the selected message and all older messages read.
- **Mark unread from here:** Mark the selected message and all newer messages unread.
- **Single-message conversation:** Present the simpler “Mark read” or “Mark unread” action rather than range wording.

New incoming messages default to unread and enter Inbox, even when older messages are archived or trashed; they do not inherit an older message’s folder. Provider-accepted outgoing messages default to read. Adding a message does not overwrite existing messages’ read state.

Read-on-open/refresh uses an explicit acknowledgment containing only the IDs loaded into the active view (or an equivalent server-issued snapshot). Verify ownership and membership for every acknowledged ID. Do not implement it as an unrestricted conversation-wide update or use the original message `Date` as an arrival cutoff. A message arriving between detail fetch and acknowledgment stays unread if it was not loaded. Loading another page acknowledges that page. Explicit Mark all read/unread acts on every member present at the operation's database transaction boundary.

Read acknowledgments are one-shot per newly loaded message, not effects repeatedly triggered by rendering, polling an unchanged page, or summary updates. After an explicit unread action, suppress automatic re-acknowledgment of those already loaded messages for the current open session; reopening the conversation permits acknowledgment again. A refresh that adds a new message acknowledges that newly displayed message without clearing an explicit unread choice on older loaded messages. Serialize acknowledgments and explicit read mutations for the active view so a delayed earlier acknowledgment cannot undo a later unread action.

Range operations run server-side over the full conversation, not just a loaded page, using the exact chronological ordering and tie-breakers defined below. Their affected set is determined at the operation's transaction boundary; later arrivals are not implicitly included.

## Pin behavior

Pinning belongs to the conversation, not to an individual message. A newly received or sent message in a pinned conversation remains in that pinned conversation. Pinning is independent of message read state.

The list shows one pin indicator for the conversation. New conversations default to unpinned. Remove legacy message-level pin authority as part of the breaking schema/application change; existing pin values need not be migrated.

## Reply, Reply All, and recipient privacy

Reply actions operate on the selected message, not on an abstract conversation recipient list.

### Reply

- Address the reply to the selected message’s parsed `From` sender only. This deliberately retains the agreed sender-only product behavior rather than honoring `Reply-To`; preserve `Reply-To` as original metadata where available but do not silently substitute it. When Reply is used on the user's own sent message, this still targets that message's sender (the user); make this visible in the editable compose fields and show a self-address notice. Reply All is available to continue with the visible recipient group. Do not silently substitute recipients or expose Bcc.
- Include the selected message’s identifier in `In-Reply-To` and extend `References` appropriately so other email clients can keep the reply in the same conversation.
- Do not automatically include that message’s `To` or `Cc` recipients.

### Reply All

- Put the selected message’s sender and its visible original `To` recipients in the default `To` field; keep visible original `Cc` recipients in `Cc`.
- Before compose opens, remove the current user’s app-managed addresses and deduplicate addresses. If an address occurs in both `To` and `Cc`, keep it in `To`.
- Keep recipients editable in the compose experience, including moving recipients among `To`, `Cc`, and `Bcc`.
- Never automatically include Bcc recipients. Bcc is private recipient information and must not be exposed to other participants through Reply All.
- Preserve the selected message’s threading headers as for Reply.

A Cc recipient can choose Reply to respond only to the sender, or Reply All to include the visible group. A Bcc recipient may reply to the sender; any Reply All behavior must use only the visible recipients available on that message and must not reveal or add other Bcc recipients. If that person sends a reply, their address becomes visible as the sender to recipients of the new message; this is normal email behavior.

The app’s conversation is based on messages available in the current user’s mailbox. It is not a shared, omniscient record of all recipients or all copies held by every participant.

The authoritative self-address set is the current user's profile sending address plus explicitly owner-associated app-managed mailbox addresses/aliases in the database. Add an owner-scoped address registry if needed for additional owned aliases; seed only known owned addresses. A DNS forwarding destination or membership in a shared forwarding alias does not prove ownership, so do not add either automatically. Shared aliases are excluded from self filtering unless explicitly assigned as that user's owned address. Normalize domains case-insensitively and apply the app's documented case-insensitive policy to its managed local parts; preserve original display forms and do not strip dots or plus tags. Use the same address parser/comparison policy for recipient deduplication, without claiming provider-specific address equivalence.

## Forward and Forward all

Forward is distinct from replying:

- **Forward message** forwards one selected message.
- **Forward all** forwards all surviving messages in the opened conversation, including other folders and pages not currently loaded, in chronological order. The server resolves an owner-checked snapshot of the source messages and attachments when preparing the composition; do not forward only the loaded page. Revalidate source access and attachment availability before submission.
- Both open a new outgoing composition with recipients selected by the user. Existing conversation `To`, `Cc`, and `Bcc` lists are not automatically copied into the new message.
- Forwarding normally creates a new conversation. Do not set `In-Reply-To` or `References` to the original conversation merely because its content is being forwarded.
- Use inline forwarded content initially, with clear separators and each original message’s sender/date/context. This is familiar to Gmail users, readable without opening attachments, and makes the boundaries in a multi-message Forward all clear. Do not include hidden Bcc recipient information in forwarded content.
- Include the selected message’s attachments when forwarding one message; Forward all includes attachments from each message in the conversation. Add them through the same server-side attachment pipeline used for user-uploaded attachments, preserve attachment content types, and disambiguate duplicate filenames without dropping files. Forwarding must respect the app’s combined attachment/body limits.
- Attachment bytes must remain available server-side for future forwarding in both directions. Store bytes as private Vercel Blob objects, with owner, content type, original filename, size, checksum, and any CID/disposition metadata indexed in the database. Keep the database as metadata/index and object storage as the durable byte store. The new ingestion path does not retain duplicate full raw webhook bodies after extraction succeeds. Do not recover historical outgoing attachments or preserve old raw webhooks: old mail data is reset at cutover. For new mail, never silently discard an attachment or send a forward without required bytes; block submission with an actionable error if bytes are unavailable.
- Moving a message to Trash or Archived must retain its attachment objects so it can be restored or viewed. Permanently deleting a message removes its attachment objects and metadata. For permanent conversation deletion, remove attachment objects only for the trashed messages actually deleted; preserve objects for any conversation messages that remain in Inbox or Archived. If storage objects are ever shared/deduplicated, delete only after confirming no surviving message references them.
- Stay within Vercel's free-tier Function ingress limits: the current application caps raw incoming webhook requests at 4,400,000 bytes below the documented 4.5 MB platform ceiling. Do not add paid larger-request opt-ins. The limit applies to the entire serialized webhook, including raw MIME and attachment encoding, not just file bytes. Streaming downloads avoids buffering a whole response but does not bypass upload limits.
- Use Vercel Blob as the initial private attachment store. Its docs describe private stores, per-file uploads up to 5 TB, and client uploads that bypass the Function request-body limit because the Function authorizes the upload rather than receiving the file. Private reads can be streamed through a Function or granted through a signed URL. Keep the store private and authorize every read/write against the owning user. A browser-to-Blob upload works for user-selected files, but does not bypass the Function limit for incoming ForwardEmail webhooks that POST attachment bytes to the app. Cloudflare R2 can be evaluated later if cost or portability warrants migration.
- Two 3 MB attachments do not automatically exceed Vercel’s request limit if they are already stored server-side and the browser sends only attachment IDs. If uploaded/downloaded together through a Vercel route, their payload may exceed 4.5 MB. Sending them from the server to SMTP2GO is an outbound provider request, not the same as a Vercel Function request-body upload; however, 6 MB raw becomes roughly 8 MB when base64-encoded, before body/metadata overhead. Design against SMTP2GO’s 50 MB total message limit, including encoded attachments and message content, and verify precisely how its API accounts for encoded payload and any account-specific cap. Enforce a conservative app limit below that provider ceiling and check function memory/time; Vercel Blob does not bypass SMTP2GO’s cap.
- For incoming mail, verify ForwardEmail’s actual attachment delivery mechanism and maximum webhook payload. If it posts bytes directly to the Function, those bytes still count against Vercel’s request-body limit; only a verified free provider-side offload or free alternative ingress architecture could remove that constraint; otherwise document the supported size limit. Blob storage after webhook receipt does not remove this ingress constraint.

## List behavior

The inbox, sent, trash, and archived views show one row per conversation, not one row per message. Membership and representative messages are explicit:

| View | Inclusion rule | Sender/recipient and preview source | Activity used for sorting and list timestamp |
| --- | --- | --- | --- |
| Inbox | At least one incoming message in `inbox` | Newest incoming message in `inbox` | Latest app-observed activity across all surviving conversation messages, including sent replies |
| Sent | At least one provider-accepted outgoing message in `inbox` | Newest provider-accepted outgoing message in `inbox` | Latest app-observed activity across all surviving conversation messages |
| Trash | At least one message in `trash` | Newest message in `trash`, either direction | Latest app-observed activity among messages currently in `trash` |
| Archived | At least one message in `archived` | Newest message in `archived`, either direction | Latest app-observed activity among messages currently in `archived` |

Sent is a view of active outgoing mail, not an all-time sent ledger: archived and trashed outgoing messages do not qualify it for Sent. This retains the app's existing folder model and ensures moving a whole conversation to Trash or Archived removes it from Sent. All representative-message selections use app-observed receive/send time, then stable internal message ID, so sender clock skew does not choose the list preview. Pinned conversations sort first in every view, followed by the view's descending activity timestamp and stable conversation ID.

The conversation header and list subject use the earliest surviving message's subject by the conversation's chronological display-order rule; retain its original text, using `(No Subject)` when empty. Individual cards always show their own subject. Recompute the derived conversation subject if that earliest message is permanently deleted; do not pretend all member subjects are identical.

The message count is the total number of surviving messages in the complete conversation, across all folders, shown when greater than one. It is not the current folder's count. Keep separate folder counts for folder-scoped actions and deletion confirmation. Opening a row shows the complete conversation, with other-folder messages clearly identified.

- Pinned conversations are visually identified and sorted according to the product’s existing list policy.
- Unread styling follows the conversation unread aggregation rule.
- Opening a row opens the complete conversation, with the latest message by the conversation display-order rule expanded.
- Moving one message to Trash updates folder membership, representative messages, and folder-specific counts, but not the total conversation message count. Permanent deletion reduces the total count; permanently deleting the last message removes the conversation.
- Moving a conversation to Trash removes it from Inbox/Sent folder views while moving all its messages to Trash. Permanently deleting a conversation from Trash removes only its messages currently in Trash; messages left in Inbox or Archived remain intact.

## Persistence and consistency requirements

Use a first-class conversation record linked to its messages:

- Conversations are scoped to the owning user.
- Messages reference one conversation.
- Conversation-level state, especially pinning, is stored on the conversation.
- Message-specific state and all original email fields remain on each message.
- Message read status remains per message; conversation-level read actions update member messages rather than replacing their statuses with one boolean.
- Conversation message membership should be durable after assignment, with explicit merge behavior when later headers connect groups.
- Moving a message or conversation between Inbox, Trash, and Archived must leave membership, counts, and folder-specific list state consistent. Permanent deletion must not leave orphaned messages or conversations.

This separation avoids duplicating conversation state across message rows and supports messages whose participants and recipients differ throughout the conversation.

## Provider and synchronization constraints

The app uses SMTP2GO to send and ForwardEmail to receive mail; it is not itself an IMAP mailbox server.

- Standard message IDs and reply headers allow outgoing and incoming messages to participate in normal email threading when providers preserve those headers.
- Conversation grouping and actions apply to the messages stored by this app.
- Deleting, pinning, or marking messages read in the app does not delete, pin, or change read state in external mailboxes.
- Bcc data may be absent from received copies. The app must not infer missing Bcc recipients or promise that every conversation participant has the same message history.
- Provider capabilities are early verification gates, not assumed guarantees. Verify headers, authenticated ingress, event identity/retries, attachment delivery/limits, submission outcomes, and deployment-specific limits before finalizing the relevant integration. Record documentation references and manual observations separately; do not claim a capability was verified merely because this plan requires it.

## Manual schema reset and rollout

1. Prepare the application, `database-setup.sql`, and (for existing legacy databases only) `database-migration-reset-mail.sql` together. No historical message migration, backfill, legacy compatibility layer, or automated migration framework is required.
2. For a fresh/empty database, run `database-setup.sql` directly. It is the normal repeatable, non-destructive setup. For each existing deployment, when ready to cut over, pause app use and inbound delivery where possible; otherwise accept possible loss of disposable mail during the schema transition.
3. On each existing legacy database, remove old disposable Blob objects separately, then run `database-migration-reset-mail.sql` once followed by `database-setup.sql`. The one-time reset preserves users/profiles, forwarding/DNS configuration and unrelated records. Never run it again after new mail is stored; later setup reruns use `database-setup.sql` only.
4. Commit/push the prepared implementation to trigger Vercel deployment. The schema-first transition intentionally breaks old mail routes temporarily; do not add dual writers or relax the new schema for compatibility. Ensure required provider/storage configuration is installed for each instance.
5. After deployment, verify the new schema and ownership constraints, then resume incoming delivery and app use. Run the manual acceptance checklist independently on both domains, using disposable accounts/messages.
6. If deployment fails, keep the affected app paused, correct the schema/application mismatch, and redeploy. No automatic rollback or historical-data recovery system is required; do not restore old code against the new schema and assume compatibility.

## Acceptance criteria

- Every inbox/sent/trash/archive row opens a conversation, including a conversation containing one message.
- Messages appear oldest-to-newest, with the newest expanded by default and older messages collapsed.
- Every message can be expanded or collapsed independently.
- Reply, Reply All, and Forward operate on the intended message; Forward all operates on the conversation.
- Reply and Reply All preserve standard threading headers; Reply All uses the selected message’s structured visible `To`/`Cc`, excludes the user’s own addresses, and never exposes Bcc recipients.
- Pin, mark-all-read/unread, and folder actions act on the conversation when invoked from its header.
- Moving one message to Trash leaves the rest of the conversation intact; moving a conversation to Trash moves all messages. Permanent deletion is available only from Trash at either scope.
- Opening a conversation marks its currently loaded messages read. New arrivals are unread until refreshed into the still-open conversation or read by another explicit action; a conversation is unread if any message is unread.
- Every new incoming message enters Inbox, including replies to archived or trashed conversations; older messages keep their existing folder.
- Permanent deletion from a conversation’s Trash view confirms and reports the number of trashed messages affected, leaving non-trashed messages intact.
- Range read actions update only the selected message and the intended older/newer messages.
- Conversation list unread/pinned indicators and message-level state remain consistent after new arrivals, merges, folder moves, and deletions.
- Missing, malformed, out-of-order, contradictory, or duplicate headers do not lose messages or cause unsupported conversation merges.
- Original message dates and app arrival/activity timestamps are kept distinct and used consistently for message ordering and list sorting.
- Every rendered HTML message uses the shared sanitizer and isolated rendering boundary; manual checks with representative safe and malicious samples confirm formatting survives and active content is blocked. Remote-content behavior is consistent and explicit.
- The UI makes action scope apparent and does not imply synchronization with external mailboxes.

## Mapping the design to the current app and database

This section maps the design to the existing application and records the chosen implementation contracts. It is a plan only; code/schema changes happen in the implementation phase.

### Database model and clean setup

The existing `emails` table already stores message-level data, including sender and recipient fields, body, message identifiers, `in_reply_to`, `references`, `is_read`, and a message-level `is_pinned`. Add a first-class `conversations` table and associate each email with one conversation.

A conversation record should minimally contain:

- An internal primary key.
- The owning `user_id`.
- Conversation-level `is_pinned` state.
- Created/updated timestamps, or equivalent timestamps needed for ordering and maintenance.
- Optional merge/audit metadata if needed to explain when and why membership changed; this must not store unnecessary raw message content or expose Bcc data.

Create `emails.conversation_id` as required in the new empty mail model. Enforce same-user membership with a composite foreign key `(user_id, conversation_id)` referencing a unique `(user_id, id)` on conversations, and require `user_id` on both. Enable owner-scoped RLS and appropriate grants on all new user-visible tables. Ordinary conversation deletion is restricted while member messages remain; delete eligible messages and then the empty conversation transactionally. Account deletion may cascade database records, but must schedule external-object cleanup before those records disappear.

Keep `is_read` and folder on `emails` for message-specific and range operations. Store pin authority only on conversations and remove the legacy email pin column and its application usage in this change. New conversations are unpinned; there is no legacy-pin preservation or later compatibility cleanup.

Keep the original header values for display, replies, and diagnostics, and maintain a separate parsed/canonical representation for matching. To efficiently resolve out-of-order arrivals, store or index each message’s own normalized `Message-ID` and its normalized `In-Reply-To`/`References` IDs, including their relationship type and order. The lookup must always be scoped by `user_id`; do not make `Message-ID` globally unique across users. Preserve parsed `To`, `Cc`, and available `Bcc` as structured message-level recipients, separately from the delivery/envelope recipient. Preserve the message’s original `Date` separately from the app’s received/sent timestamp.

The updated setup SQL defines the complete new mail schema: conversations/messages, normalized header/reference indexes, structured recipients and envelope recipients, attachment metadata, send attempts, merge redirects, and durable cleanup work. Include required constraints, indexes, RLS/grants, and the Neon Data API schema-cache refresh. Separate the explicitly destructive cutover block from rerunnable schema setup. Do not parse or regroup old emails; reset them under the manual rollout procedure.

Conversation merges run atomically. Choose the oldest conversation by app creation time, then internal ID, as canonical; move all messages to it, reconcile pin state (pinned if either was pinned), persist an owner-scoped old-ID-to-canonical-ID redirect, then remove the redundant conversation. Preserve message read/folder state and attachment references. Resolve redirects transitively, prevent cycles, and update redirects when their canonical target merges again. Detail and mutation requests resolve redirects under the same owner check; responses return the canonical ID so open tabs and URLs can update without losing selection. If the canonical conversation is later permanently removed, return not found rather than resurrecting it.

### Transactional persistence boundary

Use one server-side mail persistence service backed by PostgreSQL transactions. Because the existing `neon()` HTTP client does not provide arbitrary interactive transaction flow, use narrowly scoped PostgreSQL functions for multi-step assignment/merge/mutation work rather than simulating transactions with sequential Data API requests. Call them from authenticated server routes with an owner derived from the session, or the authenticated ingestion adapter's resolved owner. Restrict privileged functions to the server role, fix their search path, and explicitly validate ownership; do not assume direct SQL carries a user's JWT/RLS context.

Start with transaction-scoped, per-owner advisory locking for all membership-changing work, folder/read mutations, and deletion. Acquire owner locks in stable order if a transaction ever spans owners; preferably process one owner per transaction. Under that lock, claim delivery/send idempotency, insert/update the message, assign/reconcile membership, maintain normalized lookup rows, and clean up empty conversations atomically. Add database uniqueness constraints for true idempotency keys and retry bounded transient transaction conflicts. This simple serialization suits the current small deployments and can be narrowed later if needed.

Do not hold database locks while calling SMTP2GO, Blob, or push services. Commit durable intent or cleanup work first, then perform external effects with reconciliation. Permanent deletion confirmation uses an owner-scoped snapshot of eligible trashed message IDs; delete only those still trashed in the transaction, report the actual count, and require reconfirmation if the intended set changed rather than silently including newly trashed messages.

### Conversation assignment and persistence

Replace the current client-side thread grouping utility as an authority; do not reuse it to seed data or as a correctness oracle. It lowercases opaque identifiers and transitively joins shared references in ways the new policy forbids. One new server parser/assignment implementation governs live incoming/outgoing mail; lists and details use stored membership. There is no historical migration. Replies sharing an absent parent remain separate unless a known-message match or later unique direct-parent reconciliation establishes membership.

Apply the matching policy below to incoming messages and header-based outgoing assignment. For app-created replies, preserve the owner-checked selected message's internal conversation membership even if its external `Message-ID` is absent/unusable; do not invent a protocol identifier for that parent. For every accepted relationship, store the message in one durable conversation and retain unresolved reference IDs so a later-arriving parent can be found. A message with no reliable match starts a one-message conversation; do not create placeholder messages or guess from subject, recipients, or timing. Every new incoming message starts in Inbox, even when it joins a conversation whose existing messages are in Trash or Archived.

All assignment, late-link reconciliation, and merge operations must be scoped to the owner and safe under concurrency. They must be idempotent, so webhook retries or send retries do not create multiple membership changes. Incoming remains unread by default and outgoing remains read by default; adding or reconciling a message must not overwrite existing messages’ read or folder states. A new message joining a pinned conversation inherits conversation pin state automatically because pinning is stored on the conversation.

### API and server responsibilities

The email list API currently returns individual emails, while the UI groups them. Evolve the data-access layer so inbox and sent views can obtain conversation summaries and conversation membership, either through joined responses or dedicated conversation-oriented operations. Summaries need the latest relevant message, message count, pin state, and derived unread state.

Keep message actions distinct from conversation actions:

- Message endpoints continue to update or move a specific email and return the affected message or an actionable result. Permanent deletion is permitted only when that message is in Trash.
- Conversation endpoints or explicitly scoped operations handle pin/unpin, mark all read/unread, move/archive/restore conversation, and permanent deletion from Trash.
- Range read/unread operations accept a conversation and selected message, then update the selected message plus the intended older or newer messages across the full conversation according to the defined ordering. Detail-loading acknowledgments accept only loaded IDs; explicit mark-all operations are distinct.
- Every operation verifies ownership server-side. Client-supplied message IDs or conversation IDs must never authorize access by themselves.
- Moving a message changes only its folder; moving a conversation changes every member message’s folder. Restoring a message or conversation moves only the message(s) currently in Trash or Archived back to Inbox. Permanent deletion is permitted only for messages/conversations in Trash; permanent conversation deletion removes only its trashed messages, preserving any members in Inbox or Archived. Deleting the last message removes the empty conversation.

Avoid putting all behavior behind an ambiguous action such as “delete email” when the UI may mean either delete one message or the whole conversation. The API contract should make scope explicit.

### Incoming and outgoing message flows

Authenticate incoming webhook requests before processing or logging their contents, using the provider-supported signature or authenticated endpoint mechanism verified in the integration gate. Reject unauthenticated deliveries; do not rely on obscurity of the route URL. Validate complete envelope addresses against the configured domain and owner-associated mailbox addresses, not local parts alone. Remove unrestricted header logging and redact credentials in all diagnostics. Use the platform-authenticated peer IP and ForwardEmail's published MX addresses for the free direct-to-Vercel integration. Paid signatures and adapter-secret modes are not implemented. A proxy in front of the webhook can break peer-IP verification; use a direct Vercel hostname and verify actual delivery rather than trusting arbitrary forwarded headers.

For every incoming message, extract `Message-ID`, `In-Reply-To`, `References`, `Date`, `From`, visible `To`/`Cc`, and any Bcc information actually supplied by ForwardEmail. Header names are case-insensitive; payload properties and header values may have different types or representations. Parse supported representations without assuming one exact casing or shape. Preserve original values and store parsed values separately. Missing or malformed optional headers must not fail mail ingestion. Do not invent missing Bcc values.

Store the delivery/envelope recipients separately from the message’s visible `To` header. If one ForwardEmail delivery targets multiple app-managed addresses owned by the same user, store one message record for that user and retain all matching envelope recipients. ForwardEmail’s recipient identifies how the app received the message; it is not a substitute for the original RFC recipient headers. Store structured message-level recipient addresses so display and future Reply All do not have to parse a comma-joined string that may contain display names or quoted commas. Keep any received Bcc data private and never include it in Reply All or forwarded content.

Compose/send requests identify an explicit action (`new`, `reply`, `reply-all`, `forward`, or `forward-all`) and owner-checked source message/conversation IDs. Fetch source data server-side, construct and validate reply headers there, and reject control characters or malformed outbound header values; client-supplied header strings do not authorize or define membership. Do not put full forwarded content or long recipient/reference chains into navigation query strings.

The send endpoint generates one unique `Message-ID` per durable send attempt and passes reply headers to SMTP2GO for replies. For a Reply or Reply All, the selected message determines the `In-Reply-To` target. Construct `References` from the selected message’s parsed ancestry followed by its own `Message-ID`, avoiding duplicates while preserving order. Store the exact headers sent and the outgoing message’s internal conversation membership. New messages created by Forward or Forward all should normally receive a new internal conversation and should not inherit the original conversation’s reply headers.

Reply All should use the selected message’s sender and visible `To`/`Cc` only. Put the sender and original `To` recipients into the default `To` field and preserve original `Cc` recipients in `Cc`; if an address appears in both, keep it in `To`. Before opening compose, remove known addresses belonging to the current user from those defaults and deduplicate the rest. Do not silently remove recipients at send time; after compose opens, the user can review and edit them. The sender’s own-address set should include app-managed addresses/aliases that can appear as recipients, not just one profile address. Address matching should not strip provider-specific dots or plus tags. Forward and Forward all use user-selected recipients and must not copy hidden Bcc data into forwarded content.

### UI and component responsibilities

The inbox and sent pages currently group message arrays into list rows, select an email, and pass the selected email plus a thread array to the detail component. Replace that mental model with selection of a conversation and its ordered messages.

The list component should receive conversation summaries, not synthesized message rows. It should display conversation-level pin state, derived unread state, latest-message preview, timestamp, and message count. Inbox and sent filtering should be applied at the conversation level while retaining the full conversation for display, including messages of both incoming and outgoing types where available.

The current detail component combines selected-message presentation, a nested history renderer, Reply, and message actions. Split those responsibilities conceptually into:

- A conversation detail view with the conversation header and conversation-level actions.
- A message card for each message, with its own expanded/collapsed state, message headers, body, attachments, and message-level actions.

Render messages oldest-to-newest in a flat vertical stack, expand the newest by default, and let each card toggle independently. Reply, Reply All, Forward, and delete-message actions must receive the specific message they act on. Pin, mark-all-read/unread, and delete-conversation actions must receive the conversation. Do not infer action scope from whichever message happens to be selected.

Use conversation-ID navigation for Inbox, Sent, Trash, and Archived, preserving responsive list/detail behavior and browser back/forward selection. Update push payloads, service-worker click targets, and all new notification links to canonical conversation URLs; retain the triggering message ID only as an optional card focus target. Historical notification links need no compatibility layer. Resolve merge redirects when opening or refreshing a selected conversation. On opening, position the newest message so it is visible, especially on long conversations and mobile screens. Update all new labels, confirmations, error states, and action wording in English, Spanish, and Catalan.

### Data loading and consistency

The current views fetch a bounded number of emails and group them in the browser. Replace that with server-paginated conversation summaries and a separate detail endpoint spanning every folder. For large conversations, initially load the newest page in chronological order so the default expanded message is present, and allow loading older pages. Do not download every body or attachment just to determine list membership. Acknowledgments apply only to loaded messages; Forward all and range operations still operate over the complete conversation server-side.

All four mailbox views use the same stored membership and state rules. Keep canonical conversation selection separate from message-card expansion state, keyed by stable message ID. Refresh detail and summary together after mutations, discard stale responses for previous selections, and preserve existing expansion state. Newly loaded arrivals are shown without collapsing existing cards. Acknowledgment of new arrivals follows the read-session rules rather than rerunning an unrestricted mark-read effect.

### Header parsing, matching, and edge-case policy

Treat headers as structured evidence, not arbitrary strings. Header parsing must be tolerant enough not to reject mail, but matching must be strict enough not to join unrelated messages. Keep original header values for display, diagnostics, and outgoing header construction; use parsed, validated identifiers for lookup.

#### Parsing and canonicalization

- Parse `Message-ID`, `In-Reply-To`, and all IDs in `References` according to message-ID syntax. Support folded headers, surrounding whitespace, angle-bracketed IDs, and multiple IDs where the field permits them. Do not treat arbitrary words or punctuation-separated fragments as IDs.
- Header field names are case-insensitive. Incoming payload properties and `headers` entries may vary in casing and representation; support the documented provider formats and safely ignore unsupported/malformed optional forms.
- Preserve the original ID text. For matching, remove only transport formatting such as surrounding whitespace/folding and one valid outer pair of angle brackets. Do not lowercase the entire identifier; preserve its opaque local portion and apply only standards-safe normalization to any domain portion if the parser can do so unambiguously.
- Reject empty IDs, nested/mismatched brackets, control characters, and malformed values from matching. Keep the original header for diagnostics, but do not let malformed values create a conversation link.
- Parse `In-Reply-To` as one or more IDs. A single valid ID is the direct parent. If multiple valid IDs appear, treat them as multiple direct-parent candidates and apply the ambiguity rules below.

#### Evidence precedence and matching

1. **Direct parent match:** Look up valid `In-Reply-To` IDs for the same user. If all known direct-parent IDs resolve to one conversation, that is the primary candidate. Do not merge other conversations merely because older `References` IDs match them.
2. **Reference-chain match:** If no direct parent is known, scan valid `References` IDs from right to left and use the rightmost ID that uniquely maps to a conversation (the nearest known ancestor). If none match, create a new conversation and retain unresolved IDs for later reconciliation.
3. **References spanning multiple conversations:** Do not merge established conversations merely because a `References` chain contains IDs currently assigned to different conversations. If there is no known direct parent, assign a new message to the unique conversation identified by its rightmost known reference. Leave the other conversations separate and record a non-sensitive diagnostic when the chain spans them. This is the safe fallback for bridge cases.
4. **Contradictory or ambiguous evidence:** If valid direct-parent IDs map to different conversations, a direct parent conflicts with the reference chain, or an ID maps to multiple messages, do not merge. If exactly one unambiguous direct-parent conversation exists, attach only to it; otherwise use the unique rightmost known reference if available. If neither yields one unambiguous candidate, create/retain a separate conversation and record a non-sensitive diagnostic.
5. **No header match:** Create a one-message conversation. Do not use matching subject, `Re:`/`Fwd:` prefixes, participants, recipients, dates, or proximity in time as fallback evidence.

Every lookup is scoped to the owning user. Identical IDs in different users’ mailboxes must never connect their conversations. Do not use a global uniqueness constraint for external message IDs; malformed or malicious senders can reuse IDs. If one user has multiple stored messages with the same normalized ID, that ID is ambiguous and must not be used alone to choose or merge conversations.

#### Out-of-order arrivals and durable membership

- Keep references to IDs that are not yet present; do not create placeholder messages.
- When a new message arrives, look for existing messages that reference its ID. Re-run the same evidence/ambiguity policy. A unique direct `In-Reply-To` relationship may justify reconciling a previously separate child conversation with its parent conversation. A `References`-only bridge across multiple existing conversations does not justify merging them; retain the separate groups and record a diagnostic.
- Keep established conversation membership after assignment. Deleting a message does not split the conversation; moving messages between folders does not change membership.
- Use indexed normalized-ID/reference lookups rather than repeatedly scanning every email. Assignment and merge operations must be transactional, idempotent, and safe under concurrent webhook/send processing.
- Merge with a deterministic canonical conversation ID only when a unique direct-parent relationship establishes the link during late-arrival reconciliation. Do not merge on a References-only bridge. If a merge is declined due to ambiguity, keep the messages separate and make the reason observable to maintainers without logging full message bodies or Bcc data.

#### Duplicate delivery versus same Message-ID

Duplicate detection is separate from conversation matching:

- Prefer a documented provider delivery/event ID as the webhook idempotency key, scoped to the receiving user. Verify whether ForwardEmail supplies a stable identifier before depending on one.
- If the provider has no stable delivery ID, use a conservative per-user fingerprint requiring a valid normalized `Message-ID` plus matching stable sender/date/content evidence (including attachment digests where available). Do not use `Message-ID` alone as proof of duplication.
- If the same user receives one delivery through multiple app-managed addresses, store one message record and retain the matching envelope recipients as a list. A repeated event with the same provider key or confident fingerprint updates/merges delivery metadata rather than creating a second visible message.
- If the same `Message-ID` has materially different content, retain both messages, flag the ID as colliding for that user, and do not use that ID alone to link either message or future replies. Keep existing durable memberships rather than retroactively splitting earlier assignments. If no valid `Message-ID` and no provider event ID exist, store the delivery rather than risk dropping legitimate mail; duplicate visibility is preferable to silent message loss in this uncertain case.
- Keep copies for different users separate, even when their `Message-ID` is identical. Do not deduplicate across users.
- Process each resolved owner transactionally and idempotently before acknowledging the webhook. On a transient failure for any intended owner, return a retryable response; successful owners remain deduplicated on retry. Distinguish unknown recipients from processing failures in redacted diagnostics. Dispatch push only after mail commits; push failures must not roll back mail or cause a duplicate visible delivery. Verify the provider's actual retry/acknowledgment contract before choosing final response codes.

#### Message timestamps and ordering

Store the message’s original `Date` separately from the app’s `received_at`/`sent_at` timestamps. For display and oldest-to-newest ordering within a conversation, use the parseable original `Date`; if it is absent or invalid, fall back to the app’s receive/send timestamp. Break equal-time ties by app timestamp and then a stable message ID. Do not reject mail because its date is unusually old or future-dated; keep the original date but use the same deterministic ordering rule. For conversation-list freshness, use the latest app-observed activity timestamp (`received_at` for incoming, `sent_at` for outgoing) so a sender-controlled clock cannot arbitrarily move a conversation in the list. The Inbox sender/preview remains the newest incoming message as already agreed.

#### Diagnostic and privacy requirements

Record parse failures, conflicting candidate links, duplicate-ID conflicts, and merge decisions in a way that supports debugging. Diagnostics should include owner-scoped record identifiers and reason codes, not full bodies, credentials, or Bcc recipient values. A malformed optional header must not cause mail loss.

### Send reliability across SMTP2GO and the database

SMTP delivery and database persistence cannot be one atomic transaction. A provider may accept a message even if the app times out or fails before recording the final result. Do not blindly resend an uncertain attempt.

- Use a dedicated durable send-attempt record with states `prepared`, `submitting`, `accepted`, `partially-accepted`, `rejected`, and `submission-unknown`. Acceptance is not proof of eventual delivery; use “Accepted for sending” rather than “Delivered” unless a verified provider event establishes actual delivery.
- The browser creates an attempt UUID on first submission and retains it across request retries for the same frozen composition. The server scopes it to the authenticated owner and enforces uniqueness. Store a canonical payload checksum, generated `Message-ID`, recipients, source references, and durable body/attachment references before provider submission. Reusing the same key with changed content is a conflict, not another send; a deliberately edited or resent composition gets a new key.
- Under the owner's transaction lock, atomically claim `prepared` as `submitting` and commit before the outbound call. Concurrent/repeated requests return the stored attempt state, never issue another provider call for that claim. There is no automatic lease takeover that resubmits an abandoned `submitting` attempt: a crash may have happened after provider acceptance.
- Apply an explicit provider timeout. Definite rejection with no recipient accepted becomes `rejected`; timeout, connection loss after possible submission, unparseable results, or abandoned `submitting` becomes `submission-unknown`. A stale-attempt reconciliation pass runs on attempt-status access and through a protected operator action; it queries documented provider status where available and otherwise records uncertainty. Do not infer rejection from lack of a local success record.
- Preserve provider submission IDs and recipient-level results where supported. If the provider confirms mixed acceptance, use `partially-accepted`, record accepted/rejected/unresolved recipients separately, and warn clearly. Only a deliberate retry targeting confirmed rejected recipients may avoid resending to accepted recipients; unresolved recipients require the same duplicate-risk warning as an unknown submission. Verify provider semantics before implementing any automatic classification.
- If SMTP2GO documents idempotent submission or status lookup, use and manually verify it. Do not assume `Message-ID` deduplicates requests. Without that capability, stored intent and explicit user/operator reconciliation remain the fallback.
- After acceptance, transactionally create/update exactly one outgoing message for the attempt and assign its conversation. Preserve pending evidence if final persistence fails so later reconciliation can finish without another SMTP call. Unknown/rejected attempts do not qualify a conversation for Sent; a partially accepted attempt produces one outgoing record with explicit outcome metadata and original recipient fields, not silent removal of failed recipients.
- Show attempt status in the compose result and a dedicated send-status area reachable after navigation/reload. Allow status refresh/reconciliation and an explicit retry after definite rejection. For an unresolved attempt, require a clearly warned deliberate resend with a new key and new `Message-ID`; retain the original attempt and link the new one to it. Do not clear the composition or claim success while acceptance is unknown.

This protects against silent loss and accidental duplicate sends while keeping the app’s stored outgoing message aligned with actual provider delivery as far as the provider allows.

### Message rendering security

Introduce one shared, maintained email-HTML sanitizer for every ordinary and conversation message display, and sanitize quoted/forwarded HTML through the same policy. The current detail path inserts raw `html_body`; replace that rather than assuming sanitizer reuse exists. Remove scripts, event attributes, dangerous URL schemes, forms, embedded browsing contexts, plugins, navigation/refresh metadata, and other active content. Use an explicit safe formatting allowlist preserving basic layout, typography, tables, and validated inline styles. Remove external stylesheets, font loads, CSS imports, and CSS resource URLs; remote images are permitted through sanitized image elements only. Do not write a regex-only sanitizer or bypass it to fix formatting.

Render sanitized message HTML inside a sandboxed, script-disabled iframe without same-origin privileges, with restrictive CSP and no-referrer policy, so message styles cannot affect the app or sibling cards. Permit only the minimum user-activated external-link behavior needed; never allow forms or top navigation. Choose a script-free responsive sizing/scrolling approach. Validate image/link URL schemes; external links use safe target/rel and no-referrer attributes. Plain text remains escaped.

Load safe remote `http`/`https` image elements directly in the browser as agreed, not through a server fetch proxy. This reveals request timing, IP/network information, browser details, and URL tracking tokens to the host; no-referrer reduces referrer disclosure but does not prevent tracking. Embedded/CID images are separate: preserve their attachment CID/disposition and resolve them through an owner-authorized, sandbox-compatible attachment path (for example, short-lived authorized URLs). Never expose storage credentials or accept arbitrary CID-to-URL mappings from message HTML. Restrict inline rendering to safe image types; keep active formats download-only.

Manually inspect representative table-heavy mail, inline/CID images, allowed remote images, malformed markup, malicious URLs/events/scripts/forms, and CSS attempts to affect the surrounding app. Use browser developer tools to check blocked execution, navigation, referrers, and resource requests as well as visual formatting. No automated rendering suite or fixture infrastructure is required.

Manually exercise complete/missing/malformed headers, missing parents, late arrivals, duplicate references, conflicting chains, repeated delivery, cross-user collisions, and sender clock skew. Record sanitized examples of observed provider payload variants in operator notes when useful, without adding automated fixture or test infrastructure.

### Confirmed product decisions and recommendations

- **Trash/archive:** Move to Trash is the default delete action, for either one message or a whole conversation. Permanent deletion is available only in Trash and has explicit confirmation. Conversation-level move/archive applies to every message; message-level move/archive applies only to the selected message. Restore is folder-scoped: only messages currently in Trash or Archived are returned to Inbox. Permanent conversation deletion removes only messages currently in Trash, preserving messages left in other folders.
- **Open/read behavior:** Opening a conversation marks its currently loaded messages read. A message arriving afterward remains unread until refreshed into the active view, the conversation is reopened, or the user explicitly marks it read. A conversation is unread if any member message is unread; explicit mark-unread actions can set all messages unread again.
- **Forward format:** Use inline forwarding initially and include the selected message’s attachments; Forward all includes the available messages in chronological order, with clear boundaries, original sender/date context, and their attachments. Never expose Bcc information. Forward-as-attachment can be considered later. Attachment bytes use private Vercel Blob initially; permanent deletion removes only objects no longer referenced by surviving messages.
- **Reply All self-address filtering:** When Reply All is clicked, exclude the account’s own registered addresses from the default `To`/`Cc` values before compose opens, avoiding prefilled replies to the user’s own mailbox/alias. Do not silently filter recipients again at send time; the compose fields remain editable. Compare addresses consistently, but do not apply provider-specific dot or plus-tag rewriting; preserve original display forms. If the account has only one sending address, exclude that address from the defaults.
- **Folder summary message:** Apply the List behavior table exactly. Sent uses only provider-accepted outgoing messages in `inbox`, not archived or trashed messages. Inbox/Sent sort by whole-conversation app activity; Trash/Archived by activity among messages in that folder. Preview selection uses app time, while card display order uses original message dates. Counts are whole-conversation totals; folder-specific counts are separate.
- **Incoming folder default:** Every new incoming message enters Inbox even when its existing conversation is archived or trashed. Older messages retain their own folder states.
- **Timestamp policy:** Use a valid original message `Date` for the conversation’s message ordering and displayed message time, falling back to app receive/send time only when missing or invalid. Use app-observed activity timestamps for conversation list ordering.
- **Bridge policy:** A unique direct `In-Reply-To` match wins. If it is absent/unmatched, use the rightmost known `References` ID. Do not merge established conversations based only on a `References`-only bridge. A unique direct-parent relationship may reconcile a child conversation when its parent arrives late; ambiguous links stay separate.
- **Delivery deduplication:** Use a provider event ID when documented. Otherwise deduplicate only with a confident per-user fingerprint; ID collisions with differing content remain separate and the colliding ID is not trusted as a sole link. Without a reliable key, retain a delivery rather than silently discard it.
- **Send reliability:** Persist pending send intent before submission, reconcile provider acceptance with database state, and never blindly retry an ambiguous SMTP result. Verify any SMTP2GO idempotency/status capability rather than assuming it.
- **HTML security and remote images:** Implement one shared sanitizer and sandboxed rendering boundary, manually validate representative safe/malicious HTML, and preserve safe email formatting. Load safe remote HTML images directly in the browser as agreed, with a no-referrer policy and only `http`/`https` image URLs. This accepts that image hosts can observe image requests and associated network/client metadata.
- **Reply All recipients:** Put the selected message’s sender and original `To` recipients in default `To`; retain original visible `Cc` recipients in `Cc`, with `To` taking precedence for duplicates. Remove the account’s own registered addresses before opening compose; keep the generated fields editable. Never add or reveal Bcc recipients, including when the replying user was Bcc’d.
- **Forwarded attachments:** Forwarding one message includes its attachments; Forward all includes attachments from each message. Keep bytes in private Vercel Blob and submit them through the normal send pipeline using attachment IDs, not browser-round-tripped blobs. Enforce Vercel ingress limits and SMTP2GO’s 50 MB total-message limit, leaving headroom for base64/MIME and body overhead. Object storage does not bypass either limit. Remove stored blobs only when their message is permanently deleted and no surviving message references them.
- **Latest relevant list message:** In Inbox, use the newest incoming message currently in `inbox`; in Sent, use the newest provider-accepted outgoing message currently in `inbox`. Sort by latest conversation app activity, including sent replies, without replacing Inbox's received-message context. Archived/trashed outgoing messages do not qualify for Sent.
- **Mixed folder membership:** Because individual messages can be moved independently, a conversation may contain messages in different folders. A folder list includes a conversation when at least one relevant message belongs there. Opening it shows the complete conversation, with non-current-folder messages clearly identified. Moving the conversation applies the target folder to every message; restoring it affects only messages currently in the source folder. Permanently deleting it from Trash affects only trashed messages.
- **Provider boundary:** These operations affect only this app’s stored messages and do not synchronize folder, read, pin, or deletion state to SMTP2GO, ForwardEmail, or participants’ external mailboxes.

### Attachment lifecycle and limits

Use one owner-authorized attachment service for uploads, incoming extraction, downloads, CID rendering, and forwarded sends. Prefer separate private objects per owner/message initially; do not add cross-owner deduplication. Checksums support integrity and delivery fingerprinting, not automatic global sharing. Forwards may reuse an owner-authorized source object while preparing the attempt, but must acquire their own durable reference before submission so deleting the original message cannot break the outgoing copy.

Authorize browser-to-Blob uploads with short-lived, scoped upload permissions and server-enforced size/type/count budgets. Track staged objects and verify upload completion and size against Blob metadata, and verify the content checksum server-side (reading the object when the provider supplies no trustworthy checksum), before accepting them as sendable attachments; do not trust browser metadata alone. Incoming extraction similarly stages durable objects before the database references them. Do not acknowledge successful ingestion until required bytes and database records are durable. Retry partial failures using the delivery key and clean up unreferenced staged objects after 24 hours by default, configurable per instance. Do not expire objects held by an active ingestion/send claim; reconcile abandoned claims before releasing their references.

Permanent deletion transactionally removes message references and enqueues object deletion only when no surviving message or active send attempt references the object. Completed attempts retain status, checksums, and provider IDs, not independent attachment-byte references forever; release their content references when the associated outgoing message is permanently deleted. Active/unknown attempts retain the bytes needed for reconciliation until explicitly resolved or discarded with a warning; deleting a source message must not invalidate another attempt's already acquired reference. Cleanup records must retain the object key independently of cascading user/message records. Perform Blob deletion after commit, treat already-missing objects as success, and retain/retry failed cleanup. Schedule the same work before account/profile deletion; prevent new uploads/sends for an account being removed. A scheduled cleanup invocation plus a protected operator-triggered retry handles abandoned stages and deletion work, with observable failures. Never delete bytes first and hope a later database operation commits.

Set explicit configurable limits for per-file size, file count, raw combined bytes, UTF-8 body bytes (also without attachments), total encoded outbound payload/message size, and upload/ingress requests. Verify deployment/provider ceilings first; enforce a conservative app budget below them including base64/MIME/body overhead. Validate attachment IDs and ownership at send time, preserve content types and CID/disposition, and disambiguate duplicate filenames deterministically. Stream authorized downloads rather than buffering entire files where practical. A browser upload bypasses Function ingress only for that upload; it does not fix webhook ingress or outbound provider limits.

### Provider verification gates

Before finalizing provider adapters and size limits, the operator and implementer verify and record these per deployment:

1. **ForwardEmail:** Supported payload/header/recipient variants, attachment byte encoding or URL mechanism, maximum webhook size, full envelope-address semantics, documented stable event/delivery identity, retry/acknowledgment behavior, and a usable authenticated webhook boundary. If no stable event ID exists, use the conservative fingerprint fallback already specified. If payloads exceed Vercel ingress, do not offer a paid limit increase; document the unsupported size range and evaluate only verified free offload/ingress alternatives before promising larger-message support. Never return success after silently truncating mail.
2. **SMTP2GO:** Actual preservation of generated `Message-ID`, `In-Reply-To`, and `References` at an external recipient; recipient acceptance/failure response semantics; submission ID/status lookup and idempotency capabilities; total-message/API/account limits. Use stored attempts and unknown-status handling when provider reconciliation is unavailable. Header rewriting that breaks threading must be corrected in the integration or explicitly resolved before declaring threading accepted.
3. **Vercel/Blob:** Private-store availability, upload/read authorization, deployed Function request/response/memory/time ceilings, streaming behavior, free-tier ingress constraints, and a working protected daily scheduled cleanup mechanism. Configure each domain/instance separately; do not assume one project's permissions or plan apply to the other. Paid plan upgrades are out of scope; enforce and explain free-tier quotas instead.

These are implementation prerequisites to verify, not claims of capabilities already checked. Unsupported capabilities have the fallbacks above; if no safe supported fallback fits the deployment, report the concrete blocker rather than weakening authentication, data integrity, or attachment guarantees.

### Manual acceptance checklist

Use disposable messages/accounts and manual browser/API/provider-console checks. No test suite is required. Record pass/fail and relevant provider observations for each deployed domain.

- **Setup:** Execute the one-time mail reset, deploy the matching code, and confirm users/profiles/forwarding remain intact. Confirm a normal later setup rerun does not erase newly created mail.
- **Ownership/security:** With two users, try another user's message/conversation/attachment/source/attempt IDs, including merge redirects and direct Data API operations. Check forged/unauthenticated webhooks and unrelated recipient domains are rejected. Confirm logs contain no credentials, bodies, or Bcc values.
- **Grouping:** Receive standalone mail, normal replies, changed subjects, unrelated matching subjects, missing/malformed/mixed-case/folded headers, duplicate references, missing parents, and late parents. Check unique direct-parent reconciliation, References-only bridges, multiple direct-parent ambiguity, and same-user ID collisions. Check identical IDs across users do not connect mailboxes. Delete a connecting message and verify remaining membership does not split.
- **Deduplication/concurrency:** Replay the same provider event, deliver through multiple owned addresses, and overlap requests from two tabs or manual API calls. Check one visible copy per confident owner-scoped delivery, merged envelope metadata, preserved conflicting content, and safe retry after one recipient/owner fails.
- **Lists/folders:** Check one row per conversation in all four views, pinned-first ordering, original-date versus app-activity behavior, correct folder previews and total counts, and differing message subjects. Archive/trash outgoing mail and confirm it leaves Sent; check mixed-folder detail badges, folder-scoped restores, and new incoming replies entering Inbox without moving old messages.
- **Read state:** Open/refresh detail while new mail arrives; verify only loaded IDs become read. Check older-page loading, explicit mark-all, full-conversation range boundaries/ties, and explicit unread surviving unchanged polling and delayed acknowledgments. Reopen and confirm loaded messages can become read again.
- **Actions/deletion:** Exercise message versus conversation actions independently. Check trash-only permanent deletion, exact confirmation/actual affected count, a concurrent folder change during confirmation, last-message cleanup, preserved non-trashed members, and merge pin-state reconciliation.
- **Compose/privacy:** Reply to specific incoming and own-sent cards; check intentional From-only/Reply-To policy and self-address notice. Check editable Reply All To/Cc precedence, shared versus owned aliases, quoted display names, no plus/dot rewriting, and no Bcc leakage. Verify real external headers and that replies to header-incomplete source messages still retain internal membership.
- **Forward/attachments:** Forward one message and all pages/folders of a conversation, with duplicate filenames, CID images, and multiple files. Confirm fresh threading, no Bcc disclosure, correct bytes/content types, source-deletion safety, and actionable failures rather than silent omission. Check combined/body/encoded limits and deployment ingress limits, including attachment-free oversized bodies.
- **Send status:** Double-submit/retry the same key; reuse it with changed content; reload during submission; simulate definite rejection, timeout/unknown outcome, mixed recipient acceptance if supported, and database finalization failure. Check no blind resend, visible persistent status, provider reconciliation where available, and warned deliberate resend with a new attempt.
- **Object lifecycle:** Abandon an upload, delete/restore messages, permanently delete a subset, delete an account, and simulate Blob deletion failure. Check referenced bytes survive, queued cleanup retries, staged expiry, and no attachment access after ownership is removed.
- **Rendering:** Manually inspect safe table-heavy/malformed HTML, remote and CID images, dangerous URLs, scripts/events/forms/navigation, external styles/fonts, and CSS leakage. Inspect browser resource/referrer behavior and confirm active content is blocked without harming the surrounding app.
- **Navigation/localization:** Check mobile/desktop selection, independent card expansion, newest-message positioning, pagination, refresh, browser back/forward, push links, canonical redirect URLs after merges, removed-conversation not-found behavior, and English/Spanish/Catalan text.

### Suggested implementation order

1. Verify provider/authentication/size-limit capabilities and record deployment-specific configuration. The product choices in this document are settled; do not add migration or test infrastructure.
2. Implement the shared parser, structured recipient handling, sanitizer/rendering policy, and provider adapters; manually exercise representative inputs.
3. Prepare the complete repeatable schema in `database-setup.sql` and keep the destructive one-time legacy-mail reset in `database-migration-reset-mail.sql`; include ownership constraints, indexes, RLS/grants, send attempts, attachment staging/cleanup, and merge redirects.
4. Implement transactional persistence/assignment, authenticated and idempotent ingestion, send-attempt claiming/reconciliation, and private attachment lifecycle services together against the new schema. Keep external effects outside locks.
5. Add server-paginated conversation summaries/detail and explicitly scoped message/conversation/range/read-acknowledgment operations.
6. Update Inbox, Sent, Trash, and Archived to conversation selection; replace nested history with the header and independently collapsible cards. Implement snapshot-safe read behavior and stable refresh state.
7. Implement owner-checked per-message Reply/Reply All and Forward, full-conversation Forward all, folder actions, trash-only deletion, and clear send-status handling using the shared services.
8. Update conversation URLs, push/service-worker navigation, all three locales, and operator setup/limit/cleanup instructions. Run normal build/type/lint checks where available; no automated suite is required.
9. Follow the manual reset-and-deploy procedure separately for both domains and complete the manual acceptance checklist. Correct issues and repeat affected checks before considering the implementation accepted.
