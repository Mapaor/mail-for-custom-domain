-- ONE-TIME destructive reset of disposable mail data for the conversations cutover.
-- Run this first in Neon SQL Editor, then run database-setup.sql.
-- This preserves users, profiles, auth, forwarding/DNS, invitations and subscriptions.
-- It deletes mail rows and the Blob cleanup queue; it cannot delete external Blob objects.
-- Ensure old disposable objects are removed from the private Blob store separately.
BEGIN;
DROP TABLE IF EXISTS public.email_attachments, public.mail_send_attachments,
  public.mail_send_attempts, public.email_references, public.mail_delivery_keys,
  public.conversation_redirects, public.emails, public.conversations,
  public.mail_attachments, public.mail_cleanup;
COMMIT;
