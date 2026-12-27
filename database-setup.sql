-- ============================================
-- SQL DATABASE EMAIL MULTI-USER SETUP
-- ============================================

-- Apply setup atomically.
BEGIN;



-- ===================
-- Profiles table
-- ===================

-- Create profiles table keyed to Neon Auth users. The authenticated signup API
-- inserts the profile using the server-side database connection.
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  alias TEXT UNIQUE NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  signature_enabled BOOLEAN NOT NULL DEFAULT false,
  signature_format TEXT NOT NULL DEFAULT 'editor' CHECK (signature_format IN ('editor', 'html')),
  signature_editor TEXT NOT NULL DEFAULT '',
  signature_html TEXT NOT NULL DEFAULT '',
  forward_to TEXT,
  forward_to_recipients TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  forwarding_reconciled_at TIMESTAMPTZ,
  dns_record_id TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT '';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS signature_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS signature_format TEXT NOT NULL DEFAULT 'editor';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS signature_editor TEXT NOT NULL DEFAULT '';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS signature_html TEXT NOT NULL DEFAULT '';
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_signature_format_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_signature_format_check CHECK (signature_format IN ('editor', 'html'));

-- Indexes
CREATE INDEX IF NOT EXISTS idx_profiles_alias ON public.profiles(alias);
CREATE INDEX IF NOT EXISTS idx_profiles_email ON public.profiles(email);
-- Preserve all existing profiles. Ambiguous owner addresses require an explicit
-- operator correction, never automatic deletion or reassignment.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.profiles GROUP BY lower(email) HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Cannot enforce unique profile email: case-insensitive duplicates exist'
      USING ERRCODE = '23505',
        HINT = 'Inspect profiles grouped by lower(email), resolve ownership manually without deleting accounts, then rerun database-setup.sql.';
  END IF;
END;
$$;
CREATE UNIQUE INDEX IF NOT EXISTS profiles_email_lower_unique ON public.profiles(lower(email));
CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role);

-- Private per-user incoming-mail routing. Never grant this table to the Data API.
CREATE TABLE IF NOT EXISTS public.mail_webhook_endpoints (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.mail_webhook_endpoints
  DROP CONSTRAINT IF EXISTS mail_webhook_endpoints_token_check;
ALTER TABLE public.mail_webhook_endpoints
  ADD CONSTRAINT mail_webhook_endpoints_token_check
  CHECK (token ~ '^[A-Za-z0-9_-]{16}$');
ALTER TABLE public.mail_webhook_endpoints ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mail_webhook_endpoints FROM PUBLIC, authenticated;

-- =======================
-- Alias promotion invites
-- =======================

CREATE TABLE IF NOT EXISTS public.alias_invitations (
  alias TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_by UUID REFERENCES neon_auth."user"(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  used_at TIMESTAMPTZ,
  accepted_user_id UUID REFERENCES neon_auth."user"(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_alias_invitations_token_hash
  ON public.alias_invitations(token_hash);
ALTER TABLE public.alias_invitations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.alias_invitations FROM PUBLIC, authenticated;

-- ==============================
-- Push notifications subscriptions
-- ==============================

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  expiration_time TIMESTAMPTZ,
  user_agent TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON public.push_subscriptions(user_id);

-- ===========
-- Mail schema
-- ===========
-- Run as the owning server DB role. Functions are SECURITY INVOKER: only their
-- creator/explicitly authorized server roles may execute; no JWT impersonation.
-- All server mail mutations must take the same owner lock used below, including
-- route-owned folder/read/pin operations. Never hold it across external calls.
CREATE TABLE IF NOT EXISTS public.conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  is_pinned boolean NOT NULL DEFAULT false,
  is_priority boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, id)
);
ALTER TABLE public.conversations ADD COLUMN IF NOT EXISTS is_priority boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS public.emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL,
  from_email text NOT NULL,
  to_email text NOT NULL,
  cc_email text,
  bcc_email text,
  subject text NOT NULL DEFAULT '',
  body text,
  html_body text,
  message_id text,
  in_reply_to text,
  "references" text,
  normalized_message_id text,
  original_date timestamptz,
  original_date_raw text,
  recipients jsonb NOT NULL DEFAULT '{"from":[],"to":[],"cc":[],"bcc":[]}',
  envelope_recipients text[] NOT NULL DEFAULT '{}',
  attachments jsonb NOT NULL DEFAULT '[]',
  metadata jsonb NOT NULL DEFAULT '{}',
  received_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  is_read boolean NOT NULL DEFAULT false,
  is_starred boolean NOT NULL DEFAULT false,
  folder text NOT NULL DEFAULT 'inbox' CHECK (folder IN ('inbox','trash','archived')),
  type text NOT NULL CHECK (type IN ('incoming','outgoing')),
  UNIQUE (user_id, id),
  FOREIGN KEY (user_id, conversation_id) REFERENCES public.conversations(user_id,id),
  CHECK ((type = 'incoming' AND received_at IS NOT NULL) OR
         (type = 'outgoing' AND sent_at IS NOT NULL)),
  CHECK (jsonb_typeof(recipients) = 'object'),
  CHECK (jsonb_typeof(attachments) = 'array')
);
ALTER TABLE public.emails ADD COLUMN IF NOT EXISTS is_starred boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS emails_owner_conversation ON public.emails(user_id,conversation_id);
CREATE INDEX IF NOT EXISTS emails_owner_folder ON public.emails(user_id,folder,created_at DESC);
CREATE INDEX IF NOT EXISTS emails_owner_message_id ON public.emails(user_id,normalized_message_id)
  WHERE normalized_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS emails_chronology ON public.emails
  (user_id,conversation_id,(coalesce(original_date,received_at,sent_at)),
   (coalesce(received_at,sent_at)),id);

CREATE TABLE IF NOT EXISTS public.conversation_redirects (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  old_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id,old_id),
  FOREIGN KEY (user_id,conversation_id) REFERENCES public.conversations(user_id,id) ON DELETE CASCADE,
  CHECK (old_id <> conversation_id)
);
CREATE INDEX IF NOT EXISTS conversation_redirects_target
  ON public.conversation_redirects(user_id,conversation_id);
CREATE TABLE IF NOT EXISTS public.email_references (
  user_id uuid NOT NULL,
  email_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('parent','reference')),
  position integer NOT NULL CHECK (position > 0),
  normalized_id text NOT NULL,
  PRIMARY KEY (user_id,email_id,kind,position),
  FOREIGN KEY (user_id,email_id) REFERENCES public.emails(user_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS email_references_lookup
  ON public.email_references(user_id,normalized_id,kind);
CREATE TABLE IF NOT EXISTS public.mail_delivery_keys (
  user_id uuid NOT NULL,
  delivery_key text NOT NULL,
  email_id uuid NOT NULL,
  PRIMARY KEY (user_id,delivery_key),
  FOREIGN KEY (user_id,email_id) REFERENCES public.emails(user_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS mail_delivery_email ON public.mail_delivery_keys(user_id,email_id);

CREATE TABLE IF NOT EXISTS public.mail_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  path text NOT NULL UNIQUE,
  storage_method text NOT NULL DEFAULT 'vercel-blob' CHECK (storage_method IN ('vercel-blob','cloudflare')),
  size bigint NOT NULL CHECK (size >= 0),
  filename text NOT NULL,
  content_type text NOT NULL,
  checksum text,
  content_id text,
  disposition text,
  state text NOT NULL DEFAULT 'staged' CHECK (state IN ('staged','ready')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id,id)
);
CREATE INDEX IF NOT EXISTS mail_attachments_owner ON public.mail_attachments(user_id,state,created_at);
CREATE TABLE IF NOT EXISTS public.email_attachments (
  email_id uuid NOT NULL,
  attachment_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (email_id,attachment_id),
  FOREIGN KEY (user_id,email_id) REFERENCES public.emails(user_id,id) ON DELETE CASCADE,
  FOREIGN KEY (user_id,attachment_id) REFERENCES public.mail_attachments(user_id,id)
);
CREATE INDEX IF NOT EXISTS email_attachments_blob ON public.email_attachments(user_id,attachment_id);
-- Queue deliberately has no owner FK: work must survive account removal.
CREATE TABLE IF NOT EXISTS public.mail_cleanup (
  path text PRIMARY KEY,
  storage_method text NOT NULL DEFAULT 'vercel-blob' CHECK (storage_method IN ('vercel-blob','cloudflare')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Existing installations predate provider metadata. Add and backfill before
-- replacing functions/triggers that enqueue cleanup; safe to rerun.
ALTER TABLE public.mail_attachments ADD COLUMN IF NOT EXISTS storage_method text;
ALTER TABLE public.mail_cleanup ADD COLUMN IF NOT EXISTS storage_method text;
UPDATE public.mail_attachments SET storage_method = 'vercel-blob' WHERE storage_method IS NULL;
UPDATE public.mail_cleanup SET storage_method = 'vercel-blob' WHERE storage_method IS NULL;
ALTER TABLE public.mail_attachments ALTER COLUMN storage_method SET DEFAULT 'vercel-blob',
  ALTER COLUMN storage_method SET NOT NULL;
ALTER TABLE public.mail_cleanup ALTER COLUMN storage_method SET DEFAULT 'vercel-blob',
  ALTER COLUMN storage_method SET NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.mail_attachments'::regclass
    AND conname = 'mail_attachments_storage_method_check') THEN
    ALTER TABLE public.mail_attachments ADD CONSTRAINT mail_attachments_storage_method_check
      CHECK (storage_method IN ('vercel-blob','cloudflare'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.mail_cleanup'::regclass
    AND conname = 'mail_cleanup_storage_method_check') THEN
    ALTER TABLE public.mail_cleanup ADD CONSTRAINT mail_cleanup_storage_method_check
      CHECK (storage_method IN ('vercel-blob','cloudflare'));
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS public.mail_send_attempts (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  payload_hash text NOT NULL,
  message_id text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'prepared' CHECK (status IN
    ('prepared','submitting','accepted','partially-accepted','rejected','submission-unknown')),
  provider_result jsonb,
  email_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id,id),
  CHECK (jsonb_typeof(payload) = 'object')
);
-- SET NULL only on email_id (not user_id), supported by current Neon PostgreSQL.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.mail_send_attempts'::regclass
    AND conname = 'mail_send_attempts_email_fk') THEN
    ALTER TABLE public.mail_send_attempts ADD CONSTRAINT mail_send_attempts_email_fk
      FOREIGN KEY (user_id,email_id) REFERENCES public.emails(user_id,id) ON DELETE SET NULL (email_id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS mail_send_attempts_email ON public.mail_send_attempts(user_id,email_id);
-- Durable pending/unknown send holds, separate from completed message references.
CREATE TABLE IF NOT EXISTS public.mail_send_attachments (
  user_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  attachment_id uuid NOT NULL,
  PRIMARY KEY (user_id,attempt_id,attachment_id),
  FOREIGN KEY (user_id,attempt_id) REFERENCES public.mail_send_attempts(user_id,id) ON DELETE CASCADE,
  FOREIGN KEY (user_id,attachment_id) REFERENCES public.mail_attachments(user_id,id)
);
CREATE INDEX IF NOT EXISTS mail_send_attachments_blob ON public.mail_send_attachments(user_id,attachment_id);

-- App lock order: owner advisory lock, then profile KEY SHARE. Account deletion
-- must call SELECT public.mail_lock(owner) BEFORE deleting either the profile
-- or auth user, with the lock and both deletes in the SAME SQL transaction.
-- A row DELETE trigger cannot enforce advisory-before-row lock ordering: direct
-- console/auth cascades may already hold row locks before the trigger runs.
-- Such external deletes can deadlock with mail work; retry the whole transaction.
CREATE OR REPLACE FUNCTION public.mail_lock(p_owner uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF p_owner IS NULL THEN RAISE EXCEPTION 'Owner required' USING ERRCODE = '22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text, 731947));
  PERFORM 1 FROM public.profiles WHERE id = p_owner FOR KEY SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Owner not found' USING ERRCODE = 'P0002'; END IF;
  -- Only protocol-participating owners need the global budget lock for dynamic
  -- reference/hold transfers; pure Blob owners keep their existing concurrency.
  -- The owner lock also serializes the first R2 reservation with legacy changes.
  -- This relation resolves at runtime; setup does not call mail_lock before its
  -- ledger is created below.
  IF EXISTS (SELECT 1 FROM public.mail_r2_uploads WHERE user_id = p_owner AND state <> 'retired') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('mail-r2-preview-budget-v1',731947));
  END IF;
END $$;

-- Parser supplies canonical IDs; SQL rejects unsafe/obviously invalid forms too.
-- Case is preserved. This is validation, not a replacement RFC header parser.
CREATE OR REPLACE FUNCTION public.mail_valid_id(p_id text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT coalesce(p_id <> '' AND length(p_id) <= 998
    AND p_id !~ '[[:space:][:cntrl:]<>]' AND p_id ~ '^[^@]+@[^@]+$', false)
$$;
CREATE OR REPLACE FUNCTION public.mail_resolve_conversation(p_owner uuid,p_id uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT id FROM public.conversations WHERE user_id = p_owner AND id = p_id
  UNION ALL
  SELECT conversation_id FROM public.conversation_redirects
    WHERE user_id = p_owner AND old_id = p_id
  LIMIT 1
$$;

-- Only called under mail_lock. Redirects always point directly at a live target;
-- flattening incoming redirects on each merge prevents chains and cycles.
CREATE OR REPLACE FUNCTION public.mail_merge(p_owner uuid,p_a uuid,p_b uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE v_keep uuid; v_drop uuid;
BEGIN
  PERFORM public.mail_lock(p_owner);
  p_a := public.mail_resolve_conversation(p_owner,p_a);
  p_b := public.mail_resolve_conversation(p_owner,p_b);
  IF p_a IS NULL OR p_b IS NULL THEN RAISE EXCEPTION 'Conversation not found' USING ERRCODE = 'P0002'; END IF;
  IF p_a = p_b THEN RETURN p_a; END IF;
  SELECT id INTO v_keep FROM public.conversations
    WHERE user_id = p_owner AND id IN (p_a,p_b) ORDER BY created_at,id LIMIT 1;
  v_drop := CASE WHEN v_keep = p_a THEN p_b ELSE p_a END;
  UPDATE public.conversations SET is_pinned = is_pinned OR
    (SELECT is_pinned FROM public.conversations WHERE user_id = p_owner AND id = v_drop),
    is_priority = is_priority OR
    (SELECT is_priority FROM public.conversations WHERE user_id = p_owner AND id = v_drop),
    updated_at = now() WHERE user_id = p_owner AND id = v_keep;
  UPDATE public.emails SET conversation_id = v_keep WHERE user_id = p_owner AND conversation_id = v_drop;
  UPDATE public.conversation_redirects SET conversation_id = v_keep
    WHERE user_id = p_owner AND conversation_id = v_drop;
  INSERT INTO public.conversation_redirects(user_id,old_id,conversation_id) VALUES (p_owner,v_drop,v_keep);
  DELETE FROM public.conversations WHERE user_id = p_owner AND id = v_drop;
  RETURN v_keep;
END $$;

-- Paths must never be reused, including paths already in mail_cleanup.
-- Attachment-service staging/expiry must take mail_lock and check BOTH
-- email_attachments and mail_send_attachments before removing metadata/bytes.

-- The server alone supplies trusted normalized fields and outgoing captured
-- source_conversation_id; never pass arbitrary client JSON through unchanged.
-- p_source_id is an owner-checked source EMAIL ID, only for outgoing replies.
-- Forward/new callers MUST pass NULL. All parser arrays contain bare canonical
-- IDs. Attachments are metadata objects with UUID id; stored fields come from
-- mail_attachments, never from caller-supplied paths/checksums/sizes.
CREATE OR REPLACE FUNCTION public.mail_ingest(
  p_owner uuid,p_message jsonb,p_delivery_key text DEFAULT NULL,p_source_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  v_email public.emails%ROWTYPE;
  v_id uuid := gen_random_uuid();
  v_conv uuid;
  v_other uuid;
  v_mid text;
  v_type text;
  v_parent text[];
  v_refs text[];
  v_ids uuid[];
  v_attachments jsonb;
  v_envelope text[];
  v_original timestamptz;
  v_received timestamptz;
  v_sent timestamptz;
  v_count integer;
  v_direct_count integer;
  v_reference_conversations integer;
  v_ambiguous_id boolean;
  v_collision boolean := false;
  v_child record;
  v_ref record;
BEGIN
  PERFORM public.mail_lock(p_owner);
  IF jsonb_typeof(p_message) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Message object required' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(array_agg(DISTINCT x), '{}'::text[]) INTO v_envelope
    FROM jsonb_array_elements_text(coalesce(p_message->'envelope_recipients','[]')) x;
  IF p_delivery_key IS NOT NULL THEN
    SELECT e.* INTO v_email FROM public.mail_delivery_keys d JOIN public.emails e
      ON (e.user_id,e.id) = (d.user_id,d.email_id)
      WHERE d.user_id = p_owner AND d.delivery_key = p_delivery_key;
    IF FOUND THEN
      UPDATE public.emails SET envelope_recipients = ARRAY(
        SELECT DISTINCT x FROM unnest(envelope_recipients || v_envelope) x ORDER BY x)
        WHERE user_id = p_owner AND id = v_email.id RETURNING * INTO v_email;
      RETURN jsonb_build_object('email',to_jsonb(v_email),'created',false);
    END IF;
  END IF;
  v_type := p_message->>'type';
  IF v_type IS NULL OR v_type NOT IN ('incoming','outgoing') THEN
    RAISE EXCEPTION 'Invalid message type' USING ERRCODE = '22023';
  END IF;
  v_mid := CASE WHEN public.mail_valid_id(p_message->>'normalized_message_id')
    THEN p_message->>'normalized_message_id' END;
  SELECT coalesce(array_agg(x ORDER BY n), '{}'::text[]) INTO v_parent
    FROM jsonb_array_elements_text(coalesce(p_message->'parent_ids','[]')) WITH ORDINALITY a(x,n)
    WHERE public.mail_valid_id(x);
  SELECT coalesce(array_agg(x ORDER BY n), '{}'::text[]) INTO v_refs
    FROM jsonb_array_elements_text(coalesce(p_message->'reference_ids','[]')) WITH ORDINALITY a(x,n)
    WHERE public.mail_valid_id(x);
  -- Malformed optional dates do not discard incoming mail.
  BEGIN v_original := (p_message->>'original_date')::timestamptz;
    EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN v_original := NULL;
  END;
  v_received := CASE WHEN v_type = 'incoming' THEN now() END;
  v_sent := CASE WHEN v_type = 'outgoing' THEN now() END;
  BEGIN
    IF v_type = 'incoming' THEN v_received := coalesce((p_message->>'received_at')::timestamptz,now());
    ELSE v_sent := coalesce((p_message->>'sent_at')::timestamptz,now()); END IF;
    EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN NULL;
  END;
  SELECT coalesce(array_agg(DISTINCT (x->>'id')::uuid), '{}'::uuid[]) INTO v_ids
    FROM jsonb_array_elements(coalesce(p_message->'attachments','[]')) x;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p_message->'attachments','[]')) x
    WHERE x->>'id' IS NULL) THEN RAISE EXCEPTION 'Attachment id required' USING ERRCODE = '22023'; END IF;
  SELECT count(*),coalesce(jsonb_agg(jsonb_build_object(
    'id',a.id,'path',a.path,'storage_method',a.storage_method,'filename',a.filename,'size',a.size,'content_type',a.content_type,
    'checksum',a.checksum,'content_id',a.content_id,'disposition',a.disposition) ORDER BY a.id),'[]')
    INTO v_count,v_attachments FROM public.mail_attachments a
    WHERE a.user_id = p_owner AND a.id = ANY(v_ids) AND a.state = 'ready'
      AND NOT EXISTS (SELECT 1 FROM public.mail_cleanup q WHERE q.path = a.path);
  IF v_count <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'Attachment unavailable or not owned/ready' USING ERRCODE = '22023';
  END IF;
  -- Conservative fallback only with independently useful stable evidence.
  -- Attachment UUIDs/paths and envelope recipients vary across retries, so use
  -- verified digests + metadata instead. No date/digest/content means no dedup.
  -- The prefix "fingerprint:" is reserved; provider keys must use another prefix.
  IF p_delivery_key IS NULL AND v_type = 'incoming' AND v_mid IS NOT NULL
    AND v_original IS NOT NULL AND coalesce(p_message->>'from_email','') <> ''
    AND (p_message->>'body' IS NOT NULL OR p_message->>'html_body' IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM public.mail_attachments WHERE user_id = p_owner
      AND id = ANY(v_ids) AND coalesce(checksum,'') = '') THEN
    SELECT 'fingerprint:' || encode(sha256(convert_to(jsonb_build_object(
      'message_id',v_mid,'date_epoch',extract(epoch FROM v_original),
      'from',p_message->>'from_email','to',p_message->>'to_email',
      'cc',p_message->>'cc_email','bcc',p_message->>'bcc_email',
      'recipients',p_message->'recipients','subject',p_message->>'subject',
      'body',p_message->>'body','html_body',p_message->>'html_body',
      'parent_ids',v_parent,'reference_ids',v_refs,
      'attachments',coalesce((SELECT jsonb_agg(j ORDER BY j::text) FROM (
        SELECT jsonb_build_object('checksum',checksum,'size',size,'filename',filename,
          'content_type',content_type,'content_id',content_id,'disposition',disposition) j
        FROM public.mail_attachments WHERE user_id = p_owner AND id = ANY(v_ids)
      ) a),'[]'::jsonb))::text,'UTF8')),'hex') INTO p_delivery_key;
    SELECT e.* INTO v_email FROM public.mail_delivery_keys d JOIN public.emails e
      ON (e.user_id,e.id) = (d.user_id,d.email_id)
      WHERE d.user_id = p_owner AND d.delivery_key = p_delivery_key;
    IF FOUND THEN
      UPDATE public.emails SET envelope_recipients = ARRAY(
        SELECT DISTINCT x FROM unnest(envelope_recipients || v_envelope) x ORDER BY x)
        WHERE user_id = p_owner AND id = v_email.id RETURNING * INTO v_email;
      RETURN jsonb_build_object('email',to_jsonb(v_email),'created',false);
    END IF;
  END IF;
  IF p_source_id IS NOT NULL THEN
    IF v_type <> 'outgoing' THEN RAISE EXCEPTION 'Source only valid for outgoing replies' USING ERRCODE = '22023'; END IF;
    SELECT conversation_id INTO v_conv FROM public.emails WHERE user_id = p_owner AND id = p_source_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Source not found' USING ERRCODE = 'P0002'; END IF;
  END IF;
  IF v_conv IS NULL AND v_type = 'outgoing' AND p_message->>'source_conversation_id' IS NOT NULL THEN
    v_conv := public.mail_resolve_conversation(p_owner,(p_message->>'source_conversation_id')::uuid);
  END IF;
  IF v_mid IS NOT NULL THEN
    SELECT EXISTS(SELECT 1 FROM public.emails WHERE user_id = p_owner AND normalized_message_id = v_mid)
      INTO v_collision;
    IF v_collision THEN
      UPDATE public.emails SET metadata = metadata || '{"message_id_collision":true}'::jsonb
        WHERE user_id = p_owner AND normalized_message_id = v_mid;
    END IF;
  END IF;
  SELECT count(DISTINCT e.conversation_id) INTO v_reference_conversations
    FROM public.emails e WHERE e.user_id = p_owner AND e.normalized_message_id = ANY(v_refs);
  SELECT EXISTS (SELECT 1 FROM public.emails e WHERE e.user_id = p_owner
    AND e.normalized_message_id = ANY(v_parent || v_refs)
    GROUP BY e.normalized_message_id HAVING count(*) > 1) INTO v_ambiguous_id;
  -- Colliding identifiers (even if both copies share one conversation) are not
  -- evidence. Known unambiguous parents must all identify ONE conversation.
  IF v_conv IS NULL THEN
    SELECT count(DISTINCT conversation_id),(array_agg(DISTINCT conversation_id))[1]
      INTO v_direct_count,v_other FROM public.emails e
      WHERE e.user_id = p_owner AND e.normalized_message_id = ANY(v_parent)
        AND NOT (v_collision AND e.normalized_message_id = v_mid)
        AND NOT coalesce((e.metadata->>'message_id_collision')::boolean,false)
        AND (SELECT count(*) FROM public.emails z WHERE z.user_id = p_owner
          AND z.normalized_message_id = e.normalized_message_id) = 1;
    IF v_direct_count = 1 THEN v_conv := v_other; END IF;
    IF v_conv IS NULL AND v_direct_count = 0 THEN
      FOR v_ref IN SELECT x FROM unnest(v_refs) WITH ORDINALITY a(x,n) ORDER BY n DESC LOOP
        SELECT count(*),(array_agg(e.conversation_id))[1] INTO v_count,v_other
          FROM public.emails e WHERE e.user_id = p_owner AND e.normalized_message_id = v_ref.x
          AND NOT (v_collision AND e.normalized_message_id = v_mid)
          AND NOT coalesce((e.metadata->>'message_id_collision')::boolean,false);
        IF v_count = 1 THEN v_conv := v_other; EXIT; END IF;
      END LOOP;
    END IF;
  END IF;
  IF v_conv IS NULL THEN
    INSERT INTO public.conversations(user_id) VALUES(p_owner) RETURNING id INTO v_conv;
  END IF;
  INSERT INTO public.emails(id,user_id,conversation_id,from_email,to_email,cc_email,bcc_email,
    subject,body,html_body,message_id,in_reply_to,"references",normalized_message_id,
    original_date,original_date_raw,recipients,envelope_recipients,attachments,metadata,
    received_at,sent_at,is_read,type)
  VALUES(v_id,p_owner,v_conv,coalesce(p_message->>'from_email',''),coalesce(p_message->>'to_email',''),
    p_message->>'cc_email',p_message->>'bcc_email',coalesce(p_message->>'subject',''),
    p_message->>'body',p_message->>'html_body',p_message->>'message_id',p_message->>'in_reply_to',
    p_message->>'references',v_mid,v_original,p_message->>'original_date_raw',
    coalesce(p_message->'recipients','{"from":[],"to":[],"cc":[],"bcc":[]}'),v_envelope,v_attachments,
    jsonb_build_object('message_id_collision',v_collision,
      'reference_conversation_count',v_reference_conversations,'ambiguous_header_id',v_ambiguous_id,
      'threading_reason',CASE WHEN v_collision THEN 'id-collision' WHEN coalesce(v_direct_count,0)>1
        THEN 'ambiguous-direct-parents' ELSE 'header-assignment' END)
      -- Trusted server-filtered raw header whitelist only: message-id,
      -- in-reply-to, references, date, from, to, cc, bcc, reply-to.
      -- Never retain the full webhook payload here.
      || CASE WHEN jsonb_typeof(p_message->'original_headers') = 'object'
        THEN jsonb_build_object('original_headers',p_message->'original_headers')
        ELSE '{}'::jsonb END,
    v_received,v_sent,v_type = 'outgoing',v_type);
  INSERT INTO public.email_references(user_id,email_id,kind,position,normalized_id)
    SELECT p_owner,v_id,'parent',n::integer,x FROM unnest(v_parent) WITH ORDINALITY a(x,n)
    UNION ALL SELECT p_owner,v_id,'reference',n::integer,x FROM unnest(v_refs) WITH ORDINALITY a(x,n);
  INSERT INTO public.email_attachments(user_id,email_id,attachment_id)
    SELECT p_owner,v_id,x FROM unnest(v_ids) x;
  IF p_delivery_key IS NOT NULL THEN
    INSERT INTO public.mail_delivery_keys VALUES(p_owner,p_delivery_key,v_id);
  END IF;
  -- Only unique SINGLE direct-parent children qualify for a late merge. No
  -- References-only merge and no merge when the arriving ID is colliding.
  IF v_mid IS NOT NULL AND NOT v_collision THEN
    FOR v_child IN
      SELECT DISTINCT e.id FROM public.email_references r JOIN public.emails e
        ON (e.user_id,e.id) = (r.user_id,r.email_id)
      WHERE r.user_id = p_owner AND r.normalized_id = v_mid AND r.kind = 'parent'
        AND e.id <> v_id AND (SELECT count(DISTINCT normalized_id)
          FROM public.email_references c WHERE c.user_id = p_owner
          AND c.email_id = e.id AND c.kind = 'parent') = 1
    LOOP
      SELECT conversation_id INTO v_other FROM public.emails WHERE user_id = p_owner AND id = v_child.id;
      -- A known contradictory nearest reference blocks merging established groups.
      v_count := 0;
      FOR v_ref IN SELECT normalized_id FROM public.email_references
        WHERE user_id = p_owner AND email_id = v_child.id AND kind = 'reference'
        ORDER BY position DESC LOOP
        SELECT count(*),(array_agg(conversation_id))[1] INTO v_direct_count,v_other
          FROM public.emails WHERE user_id = p_owner AND normalized_message_id = v_ref.normalized_id
          AND NOT coalesce((metadata->>'message_id_collision')::boolean,false);
        IF v_direct_count = 1 THEN
          IF v_other <> v_conv THEN v_count := 1; END IF;
          EXIT;
        END IF;
      END LOOP;
      SELECT conversation_id INTO v_other FROM public.emails WHERE user_id = p_owner AND id = v_child.id;
      IF v_count = 0 THEN
        v_conv := public.mail_merge(p_owner,v_conv,v_other);
        UPDATE public.emails SET metadata = metadata || '{"late_parent":"merged"}'::jsonb
          WHERE user_id = p_owner AND id = v_child.id;
      ELSE
        UPDATE public.emails SET metadata = metadata || '{"late_parent":"reference-conflict"}'::jsonb
          WHERE user_id = p_owner AND id = v_child.id;
      END IF;
    END LOOP;
  END IF;
  UPDATE public.conversations SET updated_at = now() WHERE user_id = p_owner AND id = v_conv;
  SELECT * INTO v_email FROM public.emails WHERE user_id = p_owner AND id = v_id;
  RETURN jsonb_build_object('email',to_jsonb(v_email),'created',true);
END $$;

-- A single canonical owner-scoped snapshot is used by compose, prepare and claim.
-- Exclude Bcc and mutable folder/read state; include every visible field rendered
-- in the forwarded body and each message's ordered attachment identities.
CREATE OR REPLACE FUNCTION public.mail_forward_snapshot(p_owner uuid,p_source uuid,p_mode text)
-- VOLATILE ensures checks after mail_lock see a fresh snapshot even when the
-- outer SELECT began while another owner-locked write was still in progress.
RETURNS jsonb LANGUAGE sql VOLATILE SET search_path = pg_catalog, public AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',e.id,'from_email',e.from_email,'to_email',e.to_email,'cc_email',e.cc_email,
    'subject',e.subject,'body',e.body,'html_body',e.html_body,
    'original_date',e.original_date,'received_at',e.received_at,'sent_at',e.sent_at,
    'attachment_ids',coalesce((SELECT jsonb_agg(a.attachment_id ORDER BY a.attachment_id)
      FROM public.email_attachments a WHERE a.user_id = p_owner AND a.email_id = e.id),'[]'::jsonb))
    ORDER BY coalesce(e.original_date,e.received_at,e.sent_at),coalesce(e.received_at,e.sent_at),e.id),'[]'::jsonb)
  FROM public.emails e WHERE e.user_id = p_owner AND
    (CASE WHEN p_mode = 'message' THEN e.id = p_source
      WHEN p_mode = 'all' THEN e.conversation_id =
        (SELECT s.conversation_id FROM public.emails s WHERE s.user_id = p_owner AND s.id = p_source)
      ELSE false END);
$$;

-- p_payload is the exact mail_ingest message object, plus optional source_id
-- (owner-checked source email UUID for reply/reply-all; NULL for new/forward).
CREATE OR REPLACE FUNCTION public.mail_prepare_send(
  p_owner uuid,p_id uuid,p_hash text,p_message_id text,p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE v_attempt public.mail_send_attempts%ROWTYPE; v_ids uuid[]; v_count integer; v_source_conv uuid;
BEGIN
  PERFORM public.mail_lock(p_owner);
  SELECT * INTO v_attempt FROM public.mail_send_attempts WHERE user_id = p_owner AND id = p_id;
  IF FOUND THEN
    IF v_attempt.payload_hash IS DISTINCT FROM p_hash THEN
      RAISE EXCEPTION 'Send attempt payload conflict' USING ERRCODE = '23505';
    END IF;
    RETURN to_jsonb(v_attempt);
  END IF;
  IF p_hash IS NULL OR p_hash = '' OR p_message_id IS NULL OR p_message_id = ''
    OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Hash, Message-ID and payload required' USING ERRCODE = '22023';
  END IF;
  -- Ignore any caller-supplied captured membership; derive it from the source.
  p_payload := p_payload - 'source_conversation_id';
  IF p_payload->>'source_id' IS NOT NULL THEN
    SELECT conversation_id INTO v_source_conv FROM public.emails
      WHERE user_id = p_owner AND id = (p_payload->>'source_id')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Source not found' USING ERRCODE = 'P0002'; END IF;
    p_payload := p_payload || jsonb_build_object('source_conversation_id',v_source_conv);
  END IF;
  IF p_payload ? 'forward_snapshot' THEN
    IF p_payload->>'forward_mode' NOT IN ('message','all') OR
      p_payload->>'forward_anchor_id' IS NULL OR
      jsonb_typeof(p_payload->'forward_snapshot') IS DISTINCT FROM 'array' OR
      jsonb_array_length(p_payload->'forward_snapshot') = 0 OR
      jsonb_array_length(p_payload->'forward_snapshot') > 200 OR
      p_payload->'forward_snapshot' IS DISTINCT FROM public.mail_forward_snapshot(
        p_owner,(p_payload->>'forward_anchor_id')::uuid,p_payload->>'forward_mode') THEN
      RAISE EXCEPTION 'Forward source changed; prepare a new composition' USING ERRCODE = 'P0002';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_payload->'forward_snapshot') x
      WHERE x->>'id' = p_payload->>'forward_anchor_id') THEN
      RAISE EXCEPTION 'Forward anchor missing' USING ERRCODE = 'P0002';
    END IF;
  END IF;
  SELECT coalesce(array_agg(DISTINCT (x->>'id')::uuid),'{}'::uuid[]) INTO v_ids
    FROM jsonb_array_elements(coalesce(p_payload->'attachments','[]')) x;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p_payload->'attachments','[]')) x
    WHERE x->>'id' IS NULL) THEN RAISE EXCEPTION 'Attachment id required' USING ERRCODE = '22023'; END IF;
  IF p_payload ? 'forward_snapshot' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_payload->'forward_snapshot') e,
      jsonb_array_elements_text(e->'attachment_ids') a(id)
    WHERE NOT (a.id::uuid = ANY(v_ids))) THEN
    RAISE EXCEPTION 'Forward attachment missing from send' USING ERRCODE = 'P0002';
  END IF;
  SELECT count(*) INTO v_count FROM public.mail_attachments a WHERE a.user_id = p_owner
    AND a.id = ANY(v_ids) AND a.state = 'ready'
    AND NOT EXISTS (SELECT 1 FROM public.mail_cleanup q WHERE q.path = a.path);
  IF v_count <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'Attachment unavailable or not owned/ready' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.mail_send_attempts(user_id,id,payload_hash,message_id,payload)
    VALUES(p_owner,p_id,p_hash,p_message_id,p_payload) RETURNING * INTO v_attempt;
  INSERT INTO public.mail_send_attachments(user_id,attempt_id,attachment_id)
    SELECT p_owner,p_id,x FROM unnest(v_ids) x;
  RETURN to_jsonb(v_attempt);
END $$;
CREATE OR REPLACE FUNCTION public.mail_claim_send(p_owner uuid,p_id uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE v_payload jsonb;
BEGIN
  PERFORM public.mail_lock(p_owner);
  SELECT payload INTO v_payload FROM public.mail_send_attempts
    WHERE user_id = p_owner AND id = p_id AND status = 'prepared';
  IF FOUND AND v_payload ? 'forward_snapshot' AND
    v_payload->'forward_snapshot' IS DISTINCT FROM public.mail_forward_snapshot(
      p_owner,(v_payload->>'forward_anchor_id')::uuid,v_payload->>'forward_mode') THEN
    RAISE EXCEPTION 'Forward source no longer available' USING ERRCODE = 'P0002';
  END IF;
  UPDATE public.mail_send_attempts SET status = 'submitting',updated_at = now()
    WHERE user_id = p_owner AND id = p_id AND status = 'prepared';
  RETURN FOUND;
END $$;
CREATE OR REPLACE FUNCTION public.mail_finish_send(p_owner uuid,p_id uuid,p_status text,p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE v_attempt public.mail_send_attempts%ROWTYPE; v_result jsonb; v_source uuid; v_payload jsonb;
BEGIN
  PERFORM public.mail_lock(p_owner);
  SELECT * INTO v_attempt FROM public.mail_send_attempts WHERE user_id = p_owner AND id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Attempt not found' USING ERRCODE = 'P0002'; END IF;
  -- Terminal results are immutable, including after the outgoing mail is deleted.
  IF v_attempt.status IN ('accepted','partially-accepted','rejected') THEN RETURN to_jsonb(v_attempt); END IF;
  IF p_status IS NULL OR p_status NOT IN ('accepted','partially-accepted','rejected','submission-unknown')
    OR v_attempt.status NOT IN ('submitting','submission-unknown') THEN
    RAISE EXCEPTION 'Invalid send status transition' USING ERRCODE = '22023';
  END IF;
  IF p_status IN ('accepted','partially-accepted') THEN
    v_source := (v_attempt.payload->>'source_id')::uuid;
    -- Retain source membership captured at prepare time even after its message
    -- is deleted: see source_conversation_id recorded below.
    IF v_source IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.emails
      WHERE user_id = p_owner AND id = v_source) THEN v_source := NULL; END IF;
    v_payload := v_attempt.payload || jsonb_build_object('type','outgoing','message_id',v_attempt.message_id);
    v_result := public.mail_ingest(p_owner,v_payload,'send:' || p_id::text,v_source);
    UPDATE public.emails SET metadata = metadata || jsonb_build_object('send_attempt_id',p_id,
      'send_status',p_status,'provider_result',p_result)
      WHERE user_id = p_owner AND id = (v_result->'email'->>'id')::uuid;
    UPDATE public.mail_send_attempts SET email_id = (v_result->'email'->>'id')::uuid
      WHERE user_id = p_owner AND id = p_id;
  END IF;
  UPDATE public.mail_send_attempts SET status = p_status,provider_result = p_result,updated_at = now()
    WHERE user_id = p_owner AND id = p_id RETURNING * INTO v_attempt;
  IF p_status <> 'submission-unknown' THEN
    DELETE FROM public.mail_send_attachments WHERE user_id = p_owner AND attempt_id = p_id;
    -- Only collect this attempt's released objects; other ready/unattached upload
    -- records belong to the attachment service's staged-expiry workflow.
    WITH unused AS (
      DELETE FROM public.mail_attachments a WHERE a.user_id = p_owner
        AND a.id IN (SELECT (x->>'id')::uuid FROM jsonb_array_elements(v_attempt.payload->'attachments') x)
        AND NOT EXISTS (SELECT 1 FROM public.email_attachments e WHERE e.user_id = p_owner AND e.attachment_id = a.id)
        AND NOT EXISTS (SELECT 1 FROM public.mail_send_attachments s WHERE s.user_id = p_owner AND s.attachment_id = a.id)
      RETURNING path,storage_method
    ) INSERT INTO public.mail_cleanup(path,storage_method) SELECT path,storage_method FROM unused ON CONFLICT (path) DO NOTHING;
  END IF;
  RETURN to_jsonb(v_attempt);
END $$;

-- Permanent deletion ONLY; trash/move is a separate server mutation.
-- Returns {deleted:boolean, email_id:uuid, conversation_id:uuid}.
CREATE OR REPLACE FUNCTION public.mail_delete_message(p_owner uuid,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE v_email public.emails%ROWTYPE; v_ids uuid[];
BEGIN
  PERFORM public.mail_lock(p_owner);
  SELECT * INTO v_email FROM public.emails WHERE user_id = p_owner AND id = p_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('deleted',false,'email_id',p_id); END IF;
  IF v_email.folder <> 'trash' THEN RAISE EXCEPTION 'Message must be in Trash' USING ERRCODE = '22023'; END IF;
  SELECT array_agg(attachment_id) INTO v_ids FROM public.email_attachments WHERE user_id = p_owner AND email_id = p_id;
  -- Completed attempts retain audit fields, but no body/attachment byte claims.
  UPDATE public.mail_send_attempts SET payload = payload - 'attachments' - 'body' - 'html_body',updated_at = now()
    WHERE user_id = p_owner AND email_id = p_id AND status IN ('accepted','partially-accepted');
  DELETE FROM public.emails WHERE user_id = p_owner AND id = p_id;
  WITH unused AS (
    DELETE FROM public.mail_attachments a WHERE a.user_id = p_owner AND a.id = ANY(v_ids)
      AND NOT EXISTS (SELECT 1 FROM public.email_attachments e WHERE e.user_id = p_owner AND e.attachment_id = a.id)
      AND NOT EXISTS (SELECT 1 FROM public.mail_send_attachments s WHERE s.user_id = p_owner AND s.attachment_id = a.id)
    RETURNING path,storage_method
  ) INSERT INTO public.mail_cleanup(path,storage_method) SELECT path,storage_method FROM unused ON CONFLICT (path) DO NOTHING;
  DELETE FROM public.conversations c WHERE c.user_id = p_owner AND c.id = v_email.conversation_id
    AND NOT EXISTS (SELECT 1 FROM public.emails e WHERE e.user_id = p_owner AND e.conversation_id = c.id);
  RETURN jsonb_build_object('deleted',true,'email_id',p_id,'conversation_id',v_email.conversation_id);
END $$;

-- Last defense for external console deletes/auth cascades: queue object cleanup
-- transactionally before mail rows disappear. The deleting transaction already
-- holds a profile row lock here, so this trigger CANNOT guarantee advisory-first
-- ordering. App deletion must prelock via mail_lock; external callers must safely
-- retry the entire transaction on deadlock (SQLSTATE 40P01).
CREATE OR REPLACE FUNCTION public.mail_before_profile_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(OLD.id::text,731947));
  -- Provider submission runs outside the DB transaction. Preserve the account
  -- and blobs while a submitting request may still be using them. Five minutes
  -- exceeds the send route's 120-second maxDuration; stale claims do not block.
  IF EXISTS (SELECT 1 FROM public.mail_send_attempts
    WHERE user_id = OLD.id AND status = 'submitting'
      AND updated_at > now() - interval '5 minutes') THEN
    RAISE EXCEPTION 'Mail submission in progress; retry account deletion later'
      USING ERRCODE = '55006';
  END IF;
  INSERT INTO public.mail_cleanup(path,storage_method) SELECT path,storage_method FROM public.mail_attachments WHERE user_id = OLD.id
    ON CONFLICT (path) DO NOTHING;
  -- Explicit order avoids NO ACTION composite-FK checks during account cascade.
  DELETE FROM public.mail_send_attachments WHERE user_id = OLD.id;
  DELETE FROM public.mail_send_attempts WHERE user_id = OLD.id;
  DELETE FROM public.emails WHERE user_id = OLD.id;
  DELETE FROM public.conversation_redirects WHERE user_id = OLD.id;
  DELETE FROM public.conversations WHERE user_id = OLD.id;
  DELETE FROM public.mail_attachments WHERE user_id = OLD.id;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS mail_before_profile_delete ON public.profiles;
CREATE TRIGGER mail_before_profile_delete BEFORE DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.mail_before_profile_delete();

-- Outgoing fenced R2 preview protocol. No provider activation is performed here.
-- Backfill NULL only: rerunning setup must never relabel a fenced object.
ALTER TABLE public.mail_attachments ADD COLUMN IF NOT EXISTS storage_protocol text;
ALTER TABLE public.mail_attachments ADD COLUMN IF NOT EXISTS bucket_epoch text;
ALTER TABLE public.mail_cleanup ADD COLUMN IF NOT EXISTS storage_protocol text;
ALTER TABLE public.mail_cleanup ADD COLUMN IF NOT EXISTS bucket_epoch text;
ALTER TABLE public.mail_cleanup ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT now();
UPDATE public.mail_attachments SET storage_protocol = 'legacy-v1' WHERE storage_protocol IS NULL;
UPDATE public.mail_cleanup SET storage_protocol = 'legacy-v1' WHERE storage_protocol IS NULL;
ALTER TABLE public.mail_attachments ALTER COLUMN storage_protocol SET DEFAULT 'legacy-v1',
  ALTER COLUMN storage_protocol SET NOT NULL;
ALTER TABLE public.mail_cleanup ALTER COLUMN storage_protocol SET DEFAULT 'legacy-v1',
  ALTER COLUMN storage_protocol SET NOT NULL;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['mail_attachments','mail_cleanup'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = ('public.' || t)::regclass
      AND conname = t || '_protocol_check') THEN
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (
        (storage_protocol = ''legacy-v1'' AND bucket_epoch IS NULL AND path NOT LIKE ''outgoing-fenced/%%'') OR
        (storage_protocol = ''r2-fenced-v1'' AND storage_method = ''cloudflare''
         AND bucket_epoch IS NOT NULL AND bucket_epoch ~ ''^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$''
         AND path ~ ''^outgoing-fenced/v1/[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$''))',t,t || '_protocol_check');
    END IF;
  END LOOP;
END $$;

-- Permanent marker registry and live authority in one table. Deliberately NO FK:
-- attachment/account deletion must not erase a token contract or pending charge.
-- Retired rows retain only opaque id/path, epoch, protocol/provider and state.
CREATE TABLE IF NOT EXISTS public.mail_r2_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  path text NOT NULL UNIQUE CHECK (path ~ '^outgoing-fenced/v1/[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'),
  bucket_epoch text NOT NULL CHECK (bucket_epoch ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'),
  storage_method text NOT NULL DEFAULT 'cloudflare' CHECK (storage_method = 'cloudflare'),
  storage_protocol text NOT NULL DEFAULT 'r2-fenced-v1' CHECK (storage_protocol = 'r2-fenced-v1'),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','issued','admitted','verified','retiring','retired')),
  user_id uuid, audience text, size bigint, filename text, content_type text, checksum text,
  created_at timestamptz DEFAULT now(), expires_at timestamptz,
  token_hash text CHECK (token_hash ~ '^[0-9a-f]{64}$'), issued_at timestamptz,
  admitted_at timestamptz, admission_id uuid, lease_id uuid, lease_until timestamptz,
  CHECK ((state = 'retired' AND user_id IS NULL AND size IS NULL AND audience IS NULL
    AND filename IS NULL AND content_type IS NULL AND checksum IS NULL AND token_hash IS NULL
    AND created_at IS NULL AND expires_at IS NULL AND issued_at IS NULL AND admitted_at IS NULL
    AND admission_id IS NULL AND lease_id IS NULL AND lease_until IS NULL) OR
    (state <> 'retired' AND user_id IS NOT NULL AND size IS NOT NULL AND size BETWEEN 0 AND 4194304
      AND filename IS NOT NULL AND length(filename) BETWEEN 1 AND 200
      AND content_type IS NOT NULL AND content_type ~ '^[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+$'
      AND checksum IS NOT NULL AND checksum ~ '^[0-9a-f]{64}$'
      AND audience IS NOT NULL AND audience ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'
      AND created_at IS NOT NULL AND expires_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS mail_r2_uploads_owner ON public.mail_r2_uploads(user_id,state);
CREATE INDEX IF NOT EXISTS mail_r2_uploads_epoch ON public.mail_r2_uploads(bucket_epoch,state);
CREATE INDEX IF NOT EXISTS mail_r2_cleanup_due ON public.mail_cleanup(next_attempt_at) WHERE storage_protocol = 'r2-fenced-v1';
CREATE TABLE IF NOT EXISTS public.mail_r2_issue_rates (
  user_id uuid PRIMARY KEY, window_start timestamptz NOT NULL, attempts integer NOT NULL CHECK (attempts > 0),
  attempt_times timestamptz[] NOT NULL DEFAULT '{}'::timestamptz[]
);
ALTER TABLE public.mail_r2_issue_rates ADD COLUMN IF NOT EXISTS attempt_times timestamptz[] NOT NULL DEFAULT '{}'::timestamptz[];
-- One persistent, owner-free cursor per bucket epoch. A lease only coordinates
-- audit work; it is not a remote-write fence. Marker repairs remain idempotent.
CREATE TABLE IF NOT EXISTS public.mail_r2_audits (
  bucket_epoch text PRIMARY KEY CHECK (bucket_epoch ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'),
  cursor text DEFAULT '' CHECK (cursor IS NULL OR cursor = '' OR
    cursor ~ '^outgoing-fenced/v1/[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'),
  next_run_at timestamptz NOT NULL DEFAULT now(),
  lease_id uuid, lease_until timestamptz, last_completed_at timestamptz,
  missing_count bigint NOT NULL DEFAULT 0 CHECK (missing_count >= 0),
  unexpected_count bigint NOT NULL DEFAULT 0 CHECK (unexpected_count >= 0),
  scanned_count bigint NOT NULL DEFAULT 0 CHECK (scanned_count >= 0),
  CHECK ((lease_id IS NULL) = (lease_until IS NULL))
);
CREATE INDEX IF NOT EXISTS mail_r2_retired_audit_page ON public.mail_r2_uploads(bucket_epoch,path) WHERE state = 'retired';
ALTER TABLE public.mail_r2_audits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mail_r2_audits FROM PUBLIC, authenticated;
ALTER TABLE public.mail_r2_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_r2_issue_rates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mail_r2_uploads, public.mail_r2_issue_rates FROM PUBLIC, authenticated;

-- Every mutator locks owner BEFORE this shared environment lock. Use separate
-- PL/pgSQL statements after waiting, so READ COMMITTED obtains fresh snapshots.
CREATE OR REPLACE FUNCTION public.mail_r2_lock(p_owner uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF p_owner IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(p_owner::text,731947));
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mail-r2-preview-budget-v1',731947));
END $$;
CREATE OR REPLACE FUNCTION public.mail_r2_error(p_code text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$
  SELECT jsonb_build_object('error',p_code)
$$;
CREATE OR REPLACE FUNCTION public.mail_r2_metadata(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT jsonb_build_object('id',u.id,'path',u.path,'size',u.size,'filename',u.filename,
    'content_type',u.content_type,'checksum',u.checksum,'storage_method',u.storage_method,
    'storage_protocol',u.storage_protocol,'bucket_epoch',u.bucket_epoch,'expires_at',u.expires_at)
    || CASE WHEN u.admission_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('admission_id',u.admission_id) END
  FROM public.mail_r2_uploads u WHERE u.id = p_id
$$;
CREATE OR REPLACE FUNCTION public.mail_r2_unreferenced(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.email_attachments WHERE attachment_id = p_id)
    AND NOT EXISTS (SELECT 1 FROM public.mail_send_attachments WHERE attachment_id = p_id)
$$;
CREATE OR REPLACE FUNCTION public.mail_r2_eligible(p_owner uuid,p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (SELECT 1 FROM public.mail_r2_uploads u
    JOIN public.mail_attachments a ON a.id = u.id AND a.user_id = u.user_id
    JOIN public.profiles p ON p.id = u.user_id
    WHERE u.id = p_id AND u.user_id = p_owner AND u.state NOT IN ('retiring','retired')
      AND a.path = u.path AND a.storage_method = u.storage_method
      AND a.storage_protocol = u.storage_protocol AND a.bucket_epoch = u.bucket_epoch
      AND a.size = u.size AND a.checksum = u.checksum AND a.content_type = u.content_type
      AND a.filename = u.filename
      AND NOT EXISTS (SELECT 1 FROM public.mail_cleanup q WHERE q.path = u.path))
$$;

-- Old SQL producers pass path/provider only, including data-modifying CTEs.
-- The durable ledger, not visibility of the deleted attachment, enriches them.
CREATE OR REPLACE FUNCTION public.mail_r2_enrich_cleanup() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE u public.mail_r2_uploads%ROWTYPE;
BEGIN
  SELECT * INTO u FROM public.mail_r2_uploads WHERE path = NEW.path;
  IF FOUND THEN
    PERFORM public.mail_r2_lock(u.user_id);
    SELECT * INTO u FROM public.mail_r2_uploads WHERE path = NEW.path FOR UPDATE;
    NEW.storage_method := u.storage_method; NEW.storage_protocol := u.storage_protocol;
    NEW.bucket_epoch := u.bucket_epoch;
    IF u.state = 'retired' THEN RETURN NULL; END IF;
    UPDATE public.mail_r2_uploads SET state = 'retiring',lease_id = NULL,lease_until = NULL WHERE id = u.id;
  ELSIF NEW.path LIKE 'outgoing-fenced/%' OR NEW.storage_protocol = 'r2-fenced-v1' THEN
    RAISE EXCEPTION 'Missing fenced authority' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS mail_r2_enrich_cleanup ON public.mail_cleanup;
CREATE TRIGGER mail_r2_enrich_cleanup BEFORE INSERT OR UPDATE ON public.mail_cleanup
  FOR EACH ROW EXECUTE FUNCTION public.mail_r2_enrich_cleanup();
CREATE OR REPLACE FUNCTION public.mail_r2_before_attachment_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.storage_protocol = 'r2-fenced-v1' THEN
    PERFORM public.mail_r2_lock(OLD.user_id);
    IF NOT EXISTS (SELECT 1 FROM public.mail_r2_uploads WHERE id = OLD.id AND path = OLD.path
      AND bucket_epoch = OLD.bucket_epoch AND user_id = OLD.user_id AND state <> 'retired') THEN
      RAISE EXCEPTION 'Missing fenced authority' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.mail_cleanup(path,storage_method,storage_protocol,bucket_epoch)
      VALUES (OLD.path,OLD.storage_method,OLD.storage_protocol,OLD.bucket_epoch)
      ON CONFLICT (path) DO UPDATE SET storage_protocol = EXCLUDED.storage_protocol,bucket_epoch = EXCLUDED.bucket_epoch;
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS mail_r2_before_attachment_delete ON public.mail_attachments;
CREATE TRIGGER mail_r2_before_attachment_delete BEFORE DELETE ON public.mail_attachments
  FOR EACH ROW EXECUTE FUNCTION public.mail_r2_before_attachment_delete();

-- Dynamic charge transfer: a ledger row is counted once, including when its
-- attachment was deleted; references/holds remove only the unreferenced charge.
CREATE OR REPLACE VIEW public.mail_r2_charges AS
  SELECT u.id,u.user_id,u.size,u.bucket_epoch FROM public.mail_r2_uploads u
    WHERE u.state <> 'retired' AND (u.state = 'retiring' OR public.mail_r2_unreferenced(u.id))
  UNION ALL
  SELECT a.id,a.user_id,a.size,NULL::text FROM public.mail_attachments a
    WHERE a.storage_protocol = 'legacy-v1' AND public.mail_r2_unreferenced(a.id);
REVOKE ALL ON TABLE public.mail_r2_charges FROM PUBLIC, authenticated;

CREATE OR REPLACE FUNCTION public.mail_r2_reserve(p_owner uuid,p_filename text,p_type text,p_size bigint,p_checksum text,p_epoch text,p_audience text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE v_id uuid := gen_random_uuid(); v_path text := 'outgoing-fenced/v1/' || gen_random_uuid()::text;
BEGIN
  IF p_owner IS NULL OR p_size IS NULL OR p_size < 0 OR p_checksum IS NULL OR p_checksum !~ '^[0-9a-fA-F]{64}$'
    OR p_filename IS NULL OR length(p_filename) > 10000 OR p_type IS NULL OR length(p_type) > 1000 THEN
    RETURN public.mail_r2_error('invalid_metadata'); END IF;
  IF p_size > 4194304 THEN RETURN public.mail_r2_error('too_large'); END IF;
  IF p_epoch IS NULL OR p_audience IS NULL OR p_epoch !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'
    OR p_audience !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$' THEN RETURN public.mail_r2_error('invalid_context'); END IF;
  p_filename := coalesce(nullif(left(btrim(regexp_replace(p_filename,'[[:cntrl:]"/\\\\]','_','g')),200),''),'attachment');
  p_type := lower(btrim(split_part(p_type,';',1)));
  IF p_type !~ '^[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+$' THEN p_type := 'application/octet-stream'; END IF;
  PERFORM public.mail_r2_lock(p_owner);
  PERFORM 1 FROM public.profiles WHERE id = p_owner FOR KEY SHARE;
  IF NOT FOUND THEN RETURN public.mail_r2_error('unavailable'); END IF;
  -- Single configured epoch only; marker rows deliberately prevent silent rotation.
  IF EXISTS (SELECT 1 FROM public.mail_r2_uploads WHERE bucket_epoch <> p_epoch)
    OR EXISTS (SELECT 1 FROM public.mail_r2_audits WHERE bucket_epoch <> p_epoch) THEN RETURN public.mail_r2_error('invalid_context'); END IF;
  IF (SELECT count(*) FROM public.mail_r2_charges WHERE user_id = p_owner) >= 40
    OR (SELECT coalesce(sum(size),0) FROM public.mail_r2_charges WHERE user_id = p_owner) + p_size > 41943040
    OR (SELECT coalesce(sum(size),0) FROM public.mail_r2_charges WHERE bucket_epoch = p_epoch) + p_size > 104857600
    OR (SELECT count(*) FROM public.mail_r2_uploads WHERE state <> 'retired') >= 200
    OR (SELECT count(*) FROM public.mail_r2_uploads) >= 10000 THEN RETURN public.mail_r2_error('capacity'); END IF;
  INSERT INTO public.mail_attachments(id,user_id,path,storage_method,storage_protocol,bucket_epoch,size,filename,content_type,checksum,disposition)
    VALUES(v_id,p_owner,v_path,'cloudflare','r2-fenced-v1',p_epoch,p_size,p_filename,p_type,lower(p_checksum),'attachment');
  INSERT INTO public.mail_r2_uploads(id,user_id,path,bucket_epoch,audience,size,filename,content_type,checksum,expires_at)
    VALUES(v_id,p_owner,v_path,p_epoch,p_audience,p_size,p_filename,p_type,lower(p_checksum),clock_timestamp() + interval '24 hours');
  RETURN public.mail_r2_metadata(v_id);
END $$;
CREATE OR REPLACE FUNCTION public.mail_r2_issue(p_owner uuid,p_id uuid,p_hash text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE u public.mail_r2_uploads%ROWTYPE; v_attempts integer;
BEGIN
  IF p_owner IS NULL OR p_id IS NULL THEN RETURN public.mail_r2_error('invalid_metadata'); END IF;
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-fA-F]{64}$' THEN RETURN public.mail_r2_error('invalid_token'); END IF;
  PERFORM public.mail_r2_lock(p_owner);
  PERFORM 1 FROM public.profiles WHERE id = p_owner FOR KEY SHARE;
  IF NOT FOUND THEN RETURN public.mail_r2_error('unavailable'); END IF;
  -- Sliding minute, including denied/replayed attempts. Retain at most eleven
  -- timestamps: ten prior attempts suffice to prove the current one over limit.
  INSERT INTO public.mail_r2_issue_rates(user_id,window_start,attempts,attempt_times)
    VALUES(p_owner,clock_timestamp(),1,ARRAY[clock_timestamp()])
    ON CONFLICT (user_id) DO UPDATE SET
      attempts = least(mail_r2_issue_rates.attempts + 1,1000000),window_start = clock_timestamp(),
      attempt_times = ARRAY(SELECT t FROM unnest(mail_r2_issue_rates.attempt_times) t
        WHERE t > clock_timestamp() - interval '1 minute' ORDER BY t DESC LIMIT 10) || clock_timestamp()
    RETURNING cardinality(attempt_times) INTO v_attempts;
  IF v_attempts > 10 THEN RETURN public.mail_r2_error('capacity'); END IF;
  SELECT * INTO u FROM public.mail_r2_uploads WHERE id = p_id AND user_id = p_owner FOR UPDATE;
  IF NOT FOUND OR NOT public.mail_r2_eligible(p_owner,p_id) OR u.state <> 'reserved' THEN RETURN public.mail_r2_error('unavailable'); END IF;
  IF u.expires_at <= clock_timestamp() THEN RETURN public.mail_r2_error('expired'); END IF;
  UPDATE public.mail_r2_uploads SET state = 'issued',token_hash = lower(p_hash),issued_at = clock_timestamp(),
    expires_at = least(expires_at,clock_timestamp() + interval '5 minutes') WHERE id = p_id;
  RETURN public.mail_r2_metadata(p_id);
END $$;
CREATE OR REPLACE FUNCTION public.mail_r2_admit(p_id uuid,p_hash text,p_type text,p_epoch text,p_audience text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE u public.mail_r2_uploads%ROWTYPE; v_owner uuid;
BEGIN
  IF p_id IS NULL THEN RETURN public.mail_r2_error('invalid_metadata'); END IF;
  SELECT user_id INTO v_owner FROM public.mail_r2_uploads WHERE id = p_id;
  IF v_owner IS NULL THEN RETURN public.mail_r2_error('invalid_token'); END IF;
  PERFORM public.mail_r2_lock(v_owner);
  SELECT * INTO u FROM public.mail_r2_uploads WHERE id = p_id FOR UPDATE;
  IF u.token_hash IS NULL OR p_hash IS NULL OR u.token_hash IS DISTINCT FROM lower(p_hash) THEN RETURN public.mail_r2_error('invalid_token'); END IF;
  IF u.bucket_epoch IS DISTINCT FROM p_epoch OR u.audience IS DISTINCT FROM p_audience THEN RETURN public.mail_r2_error('invalid_context'); END IF;
  IF u.content_type IS DISTINCT FROM p_type THEN RETURN public.mail_r2_error('invalid_type'); END IF;
  IF u.state <> 'issued' OR NOT public.mail_r2_eligible(v_owner,p_id) THEN RETURN public.mail_r2_error('unavailable'); END IF;
  IF u.expires_at <= clock_timestamp() THEN RETURN public.mail_r2_error('expired'); END IF;
  IF (SELECT count(*) FROM public.mail_r2_uploads WHERE user_id = v_owner AND state = 'admitted' AND admitted_at > clock_timestamp() - interval '10 minutes') >= 2
    OR (SELECT count(*) FROM public.mail_r2_uploads WHERE bucket_epoch = p_epoch AND state = 'admitted' AND admitted_at > clock_timestamp() - interval '10 minutes') >= 8 THEN RETURN public.mail_r2_error('busy'); END IF;
  UPDATE public.mail_r2_uploads SET state = 'admitted',admitted_at = clock_timestamp(),admission_id = gen_random_uuid() WHERE id = p_id;
  RETURN public.mail_r2_metadata(p_id);
END $$;
CREATE OR REPLACE FUNCTION public.mail_r2_claim_verification(p_owner uuid,p_id uuid,p_lease uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE u public.mail_r2_uploads%ROWTYPE;
BEGIN
  IF p_owner IS NULL OR p_id IS NULL OR p_lease IS NULL THEN RETURN public.mail_r2_error('invalid_metadata'); END IF;
  PERFORM public.mail_r2_lock(p_owner);
  SELECT * INTO u FROM public.mail_r2_uploads WHERE id = p_id AND user_id = p_owner FOR UPDATE;
  IF NOT FOUND OR u.state NOT IN ('admitted','verified') OR NOT public.mail_r2_eligible(p_owner,p_id) THEN RETURN public.mail_r2_error('unavailable'); END IF;
  IF u.state = 'admitted' AND u.admitted_at <= clock_timestamp() - interval '10 minutes' THEN RETURN public.mail_r2_error('expired'); END IF;
  IF u.lease_until > clock_timestamp()
    OR (SELECT count(*) FROM public.mail_r2_uploads WHERE user_id = p_owner AND lease_until > clock_timestamp()) >= 1
    OR (SELECT count(*) FROM public.mail_r2_uploads WHERE bucket_epoch = u.bucket_epoch AND lease_until > clock_timestamp()) >= 4 THEN RETURN public.mail_r2_error('busy'); END IF;
  -- 60-second read deadline plus 30-second crash/scheduling safety allowance.
  UPDATE public.mail_r2_uploads SET lease_id = p_lease,lease_until = clock_timestamp() + interval '90 seconds' WHERE id = p_id;
  RETURN public.mail_r2_metadata(p_id);
END $$;
CREATE OR REPLACE FUNCTION public.mail_r2_finish_verification(p_owner uuid,p_id uuid,p_lease uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE u public.mail_r2_uploads%ROWTYPE;
BEGIN
  IF p_owner IS NULL OR p_id IS NULL OR p_lease IS NULL THEN RETURN public.mail_r2_error('invalid_metadata'); END IF;
  PERFORM public.mail_r2_lock(p_owner);
  SELECT * INTO u FROM public.mail_r2_uploads WHERE id = p_id AND user_id = p_owner FOR UPDATE;
  IF NOT FOUND OR u.state NOT IN ('admitted','verified') OR NOT public.mail_r2_eligible(p_owner,p_id)
    OR u.lease_id IS DISTINCT FROM p_lease OR u.lease_until IS NULL OR u.lease_until <= clock_timestamp()
    OR (u.state = 'admitted' AND u.admitted_at <= clock_timestamp() - interval '10 minutes') THEN RETURN public.mail_r2_error('unavailable'); END IF;
  UPDATE public.mail_attachments SET state = 'ready',created_at = clock_timestamp() WHERE id = p_id AND user_id = p_owner;
  UPDATE public.mail_r2_uploads SET state = 'verified',lease_id = NULL,lease_until = NULL WHERE id = p_id;
  RETURN public.mail_r2_metadata(p_id);
END $$;
CREATE OR REPLACE FUNCTION public.mail_r2_release_verification(p_owner uuid,p_id uuid,p_lease uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF p_owner IS NULL OR p_id IS NULL OR p_lease IS NULL THEN RETURN public.mail_r2_error('invalid_metadata'); END IF;
  PERFORM public.mail_r2_lock(p_owner);
  UPDATE public.mail_r2_uploads SET lease_id = NULL,lease_until = NULL
    WHERE id = p_id AND user_id = p_owner AND lease_id = p_lease;
  RETURN jsonb_build_object('ok',true);
END $$;
CREATE OR REPLACE FUNCTION public.mail_r2_cancel(p_owner uuid,p_id uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE u public.mail_r2_uploads%ROWTYPE;
BEGIN
  IF p_owner IS NULL OR p_id IS NULL THEN RETURN public.mail_r2_error('invalid_metadata'); END IF;
  PERFORM public.mail_r2_lock(p_owner);
  SELECT * INTO u FROM public.mail_r2_uploads WHERE id = p_id AND user_id = p_owner FOR UPDATE;
  IF NOT FOUND THEN RETURN public.mail_r2_error('unavailable'); END IF;
  IF NOT public.mail_r2_unreferenced(p_id) THEN RETURN public.mail_r2_error('unavailable'); END IF;
  DELETE FROM public.mail_attachments WHERE id = p_id AND user_id = p_owner AND state IN ('staged','ready');
  IF u.state <> 'retired' THEN
    INSERT INTO public.mail_cleanup(path,storage_method,storage_protocol,bucket_epoch)
      VALUES(u.path,u.storage_method,u.storage_protocol,u.bucket_epoch) ON CONFLICT (path) DO NOTHING;
  END IF;
  RETURN jsonb_build_object('ok',true);
END $$;
CREATE OR REPLACE FUNCTION public.mail_r2_recover() RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE v_ids uuid[]; v_owner uuid; u public.mail_r2_uploads%ROWTYPE;
BEGIN
  SELECT array_agg(id) INTO v_ids FROM (SELECT id FROM public.mail_r2_uploads
    WHERE state IN ('reserved','issued','admitted','verified') AND public.mail_r2_unreferenced(id) AND
      ((state IN ('reserved','issued') AND expires_at <= clock_timestamp())
       OR (state = 'admitted' AND admitted_at <= clock_timestamp() - interval '10 minutes')
       OR (state = 'verified' AND EXISTS (SELECT 1 FROM public.mail_attachments a WHERE a.id = mail_r2_uploads.id AND a.created_at <= clock_timestamp() - interval '24 hours'))
       OR NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = user_id))
    ORDER BY id LIMIT 100) candidates;
  -- Prelock ALL owners in deterministic order before taking the shared lock.
  -- Acquiring another owner while holding global would invert lock ordering.
  FOR v_owner IN SELECT DISTINCT user_id FROM public.mail_r2_uploads WHERE id = ANY(v_ids) AND user_id IS NOT NULL ORDER BY user_id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended(v_owner::text,731947));
  END LOOP;
  PERFORM public.mail_r2_lock(NULL);
  FOR u IN SELECT * FROM public.mail_r2_uploads WHERE id = ANY(v_ids) FOR UPDATE LOOP
    IF u.state IN ('reserved','issued','admitted','verified') AND public.mail_r2_unreferenced(u.id) AND
      ((u.state IN ('reserved','issued') AND u.expires_at <= clock_timestamp())
       OR (u.state = 'admitted' AND u.admitted_at <= clock_timestamp() - interval '10 minutes')
       OR (u.state = 'verified' AND EXISTS (SELECT 1 FROM public.mail_attachments a WHERE a.id = u.id AND a.created_at <= clock_timestamp() - interval '24 hours'))
       OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = u.user_id)) THEN
      DELETE FROM public.mail_attachments WHERE id = u.id;
      INSERT INTO public.mail_cleanup(path,storage_method,storage_protocol,bucket_epoch)
        VALUES(u.path,u.storage_method,u.storage_protocol,u.bucket_epoch) ON CONFLICT (path) DO NOTHING;
    END IF;
  END LOOP;
  DELETE FROM public.mail_r2_issue_rates WHERE window_start <= clock_timestamp() - interval '2 minutes';
  RETURN jsonb_build_object('ok',true);
END $$;
CREATE OR REPLACE FUNCTION public.mail_r2_confirm_retired(p_path text,p_epoch text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE u public.mail_r2_uploads%ROWTYPE; v_owner uuid;
BEGIN
  SELECT user_id INTO v_owner FROM public.mail_r2_uploads WHERE path = p_path AND bucket_epoch = p_epoch;
  PERFORM public.mail_r2_lock(v_owner);
  SELECT * INTO u FROM public.mail_r2_uploads WHERE path = p_path AND bucket_epoch = p_epoch FOR UPDATE;
  IF NOT FOUND THEN RETURN public.mail_r2_error('unavailable'); END IF;
  IF u.state = 'retired' THEN RETURN jsonb_build_object('ok',true); END IF;
  IF u.state <> 'retiring' OR EXISTS (SELECT 1 FROM public.mail_attachments WHERE path = p_path)
    OR NOT EXISTS (SELECT 1 FROM public.mail_cleanup WHERE path = p_path AND storage_protocol = 'r2-fenced-v1' AND bucket_epoch = p_epoch) THEN RETURN public.mail_r2_error('unavailable'); END IF;
  -- Only definitive marker PUT success may call this. State transition releases
  -- dynamic accounting exactly once; the row remains a lifetime marker slot.
  UPDATE public.mail_r2_uploads SET state = 'retired',user_id = NULL,audience = NULL,size = NULL,
    filename = NULL,content_type = NULL,checksum = NULL,token_hash = NULL,created_at = NULL,
    expires_at = NULL,issued_at = NULL,admitted_at = NULL,admission_id = NULL,lease_id = NULL,lease_until = NULL WHERE id = u.id;
  DELETE FROM public.mail_cleanup WHERE path = p_path AND bucket_epoch = p_epoch;

  RETURN jsonb_build_object('ok',true);
END $$;
CREATE OR REPLACE FUNCTION public.mail_r2_fail_retirement(p_path text,p_epoch text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE v_owner uuid;
BEGIN
  SELECT user_id INTO v_owner FROM public.mail_r2_uploads WHERE path = p_path AND bucket_epoch = p_epoch;
  PERFORM public.mail_r2_lock(v_owner);
  UPDATE public.mail_cleanup q SET attempts = least(attempts + 1,1000000),last_error = 'retirement_failed',
    next_attempt_at = clock_timestamp() + make_interval(secs => least(3600.0,60.0 * power(2.0,least(attempts,6)) * (1.0 + random() * 0.2)))
    WHERE q.path = p_path AND q.bucket_epoch = p_epoch AND q.storage_protocol = 'r2-fenced-v1'
      AND EXISTS (SELECT 1 FROM public.mail_r2_uploads u WHERE u.path = q.path AND u.bucket_epoch = p_epoch AND u.state = 'retiring');
  RETURN jsonb_build_object('ok',true);
END $$;

CREATE OR REPLACE FUNCTION public.mail_r2_claim_audit(p_epoch text,p_lease uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE a public.mail_r2_audits%ROWTYPE; v_paths text[];
BEGIN
  IF p_epoch IS NULL OR p_epoch !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$' THEN RETURN public.mail_r2_error('invalid_context'); END IF;
  IF p_lease IS NULL THEN RETURN public.mail_r2_error('invalid_metadata'); END IF;
  PERFORM public.mail_r2_lock(NULL);
  IF EXISTS (SELECT 1 FROM public.mail_r2_uploads WHERE bucket_epoch <> p_epoch)
    OR EXISTS (SELECT 1 FROM public.mail_r2_audits WHERE bucket_epoch <> p_epoch) THEN RETURN public.mail_r2_error('invalid_context'); END IF;
  INSERT INTO public.mail_r2_audits(bucket_epoch) VALUES(p_epoch) ON CONFLICT (bucket_epoch) DO NOTHING;
  SELECT * INTO a FROM public.mail_r2_audits WHERE bucket_epoch = p_epoch FOR UPDATE;
  IF a.next_run_at > clock_timestamp() OR a.lease_until > clock_timestamp() THEN RETURN jsonb_build_object('busy',true); END IF;
  SELECT coalesce(array_agg(page.path ORDER BY page.path),'{}'::text[]) INTO v_paths FROM (
    SELECT u.path FROM public.mail_r2_uploads u
    WHERE u.bucket_epoch = p_epoch AND u.storage_protocol = 'r2-fenced-v1' AND u.state = 'retired'
      AND u.path > coalesce(a.cursor,'')
      AND NOT EXISTS (SELECT 1 FROM public.mail_attachments live WHERE live.path = u.path)
    ORDER BY u.path LIMIT 100
  ) page;
  UPDATE public.mail_r2_audits SET lease_id = p_lease,lease_until = clock_timestamp() + interval '60 seconds'
    WHERE bucket_epoch = p_epoch;
  -- Empty is a granted page, not busy: the caller must finish it as complete.
  -- Claim never advances the cursor, including after a previous lease expires.
  RETURN jsonb_build_object('paths',to_jsonb(v_paths));
END $$;
CREATE OR REPLACE FUNCTION public.mail_r2_finish_audit(p_epoch text,p_lease uuid,p_last_path text,p_scanned integer,p_missing integer,p_unexpected integer,p_complete boolean) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE a public.mail_r2_audits%ROWTYPE; v_paths text[];
BEGIN
  IF p_epoch IS NULL OR p_epoch !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$' THEN RETURN public.mail_r2_error('invalid_context'); END IF;
  IF p_lease IS NULL OR p_scanned IS NULL OR p_scanned NOT BETWEEN 0 AND 100
    OR p_missing IS NULL OR p_missing NOT BETWEEN 0 AND p_scanned
    OR p_unexpected IS NULL OR p_unexpected NOT BETWEEN 0 AND p_scanned
    OR p_missing + p_unexpected > p_scanned OR p_complete IS NULL
    OR (p_scanned = 0 AND p_last_path IS NOT NULL) OR (p_scanned > 0 AND p_last_path IS NULL)
    OR (p_last_path IS NOT NULL AND (length(p_last_path) <> 55 OR p_last_path !~ '^outgoing-fenced/v1/[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$'))
    OR (p_complete AND p_scanned <> 0) THEN RETURN public.mail_r2_error('invalid_metadata'); END IF;
  PERFORM public.mail_r2_lock(NULL);
  SELECT * INTO a FROM public.mail_r2_audits WHERE bucket_epoch = p_epoch FOR UPDATE;
  IF NOT FOUND OR a.lease_id IS DISTINCT FROM p_lease OR a.lease_until IS NULL OR a.lease_until <= clock_timestamp() THEN RETURN public.mail_r2_error('unavailable'); END IF;
  SELECT coalesce(array_agg(page.path ORDER BY page.path),'{}'::text[]) INTO v_paths FROM (
    SELECT u.path FROM public.mail_r2_uploads u
    WHERE u.bucket_epoch = p_epoch AND u.storage_protocol = 'r2-fenced-v1' AND u.state = 'retired'
      AND u.path > coalesce(a.cursor,'')
      AND NOT EXISTS (SELECT 1 FROM public.mail_attachments live WHERE live.path = u.path)
    ORDER BY u.path LIMIT 100
  ) page;
  -- Only a processed prefix of the bounded page may advance the cursor. A newly
  -- retired key inserted into that prefix causes a safe retry, never a skipped key.
  IF p_scanned > 0 AND v_paths[p_scanned] IS DISTINCT FROM p_last_path THEN RETURN public.mail_r2_error('unavailable'); END IF;
  -- Even a full 100-key page cannot prove end-of-cycle. Require a subsequent
  -- empty page; a concurrent new retirement also prevents premature completion.
  IF p_complete AND cardinality(v_paths) <> 0 THEN RETURN public.mail_r2_error('unavailable'); END IF;
  UPDATE public.mail_r2_audits SET
    cursor = CASE WHEN p_complete THEN '' ELSE coalesce(p_last_path,a.cursor,'') END,
    next_run_at = CASE WHEN p_complete THEN clock_timestamp() + interval '24 hours' ELSE clock_timestamp() END,
    last_completed_at = CASE WHEN p_complete THEN clock_timestamp() ELSE last_completed_at END,
    missing_count = missing_count + p_missing,unexpected_count = unexpected_count + p_unexpected,
    scanned_count = scanned_count + p_scanned,lease_id = NULL,lease_until = NULL
    WHERE bucket_epoch = p_epoch AND lease_id = p_lease AND lease_until > clock_timestamp();
  IF NOT FOUND THEN RETURN public.mail_r2_error('unavailable'); END IF;
  RETURN jsonb_build_object('ok',true);
END $$;
CREATE OR REPLACE FUNCTION public.mail_r2_health(p_epoch text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE v_result jsonb;
BEGIN
  IF p_epoch IS NULL OR p_epoch !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$' THEN RETURN public.mail_r2_error('invalid_context'); END IF;
  IF EXISTS (SELECT 1 FROM public.mail_r2_uploads WHERE bucket_epoch <> p_epoch)
    OR EXISTS (SELECT 1 FROM public.mail_r2_audits WHERE bucket_epoch <> p_epoch) THEN RETURN public.mail_r2_error('invalid_context'); END IF;
  -- One statement snapshot. No key, owner, filename, checksum, lease or token is
  -- returned; pending age includes delayed retries, not only currently due work.
  SELECT jsonb_build_object(
    'activeObjects',(SELECT count(*) FROM public.mail_r2_uploads WHERE bucket_epoch = p_epoch AND state <> 'retired'),
    'unreferencedBytes',(SELECT coalesce(sum(size),0) FROM public.mail_r2_charges WHERE bucket_epoch = p_epoch),
    'pendingRetirements',(SELECT count(*) FROM public.mail_cleanup WHERE bucket_epoch = p_epoch AND storage_protocol = 'r2-fenced-v1'),
    'oldestPendingSeconds',(SELECT coalesce(greatest(0,floor(extract(epoch FROM clock_timestamp() - min(created_at)))),0)::bigint
      FROM public.mail_cleanup WHERE bucket_epoch = p_epoch AND storage_protocol = 'r2-fenced-v1'),
    'markerSlots',(SELECT count(*) FROM public.mail_r2_uploads WHERE bucket_epoch = p_epoch),
    'confirmedMarkers',(SELECT count(*) FROM public.mail_r2_uploads WHERE bucket_epoch = p_epoch AND state = 'retired'),
    'missingMarkers',coalesce((SELECT missing_count FROM public.mail_r2_audits WHERE bucket_epoch = p_epoch),0),
    'unexpectedMarkers',coalesce((SELECT unexpected_count FROM public.mail_r2_audits WHERE bucket_epoch = p_epoch),0),
    'lastAuditCompletedAt',(SELECT last_completed_at FROM public.mail_r2_audits WHERE bucket_epoch = p_epoch)
  ) INTO v_result;
  RETURN v_result;
END $$;

-- Explicitly scoped grants, never ALTER DEFAULT PRIVILEGES for unrelated
-- functions. The creating DB owner retains its normal implicit privileges.
DO $$
DECLARE t text; f record;
BEGIN
  FOREACH t IN ARRAY ARRAY['conversations','emails','conversation_redirects','email_references',
    'mail_delivery_keys','mail_attachments','email_attachments','mail_cleanup',
    'mail_send_attempts','mail_send_attachments'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, authenticated',t);
    IF t NOT IN ('mail_cleanup','mail_delivery_keys','mail_send_attachments') THEN
      EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated',t);
      IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
        AND tablename = t AND policyname = 'Mail owner select') THEN
        EXECUTE format('CREATE POLICY "Mail owner select" ON public.%I FOR SELECT TO authenticated USING (user_id = auth.uid())',t);
      END IF;
    END IF;
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND left(p.proname,5) = 'mail_' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, authenticated',f.signature);
  END LOOP;
END $$;

-- =======================
-- Triggers & functions
-- =======================

-- Auto-update updated_at
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'public.profiles'::regclass
      AND tgname = 'update_profiles_updated_at'
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER update_profiles_updated_at
      BEFORE UPDATE ON public.profiles
      FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
  END IF;
END;
$$;

-- Neon Auth owns neon_auth."user" and does not grant this app permission to
-- attach triggers to it. The server creates profiles through its direct SQL
-- connection, deriving identity/email/role from trusted server-side auth data.
-- Authenticated clients cannot create profiles or change identity/role columns.

-- Check if an alias already exists
CREATE OR REPLACE FUNCTION public.alias_exists(alias_param TEXT)
RETURNS BOOLEAN AS $$
  SELECT EXISTS(
    SELECT 1 FROM public.profiles WHERE alias = alias_param
  );
$$ LANGUAGE sql STABLE SECURITY DEFINER;

-- ==========================
-- Row Level Security (RLS)
-- ==========================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;


-- Profile identity is server-controlled. Table revocation alone does NOT remove
-- old column grants, so revoke INSERT/UPDATE at both levels on every setup run.
-- Revoke PUBLIC too, since authenticated would otherwise inherit those grants.
REVOKE INSERT, UPDATE ON TABLE public.profiles FROM PUBLIC, authenticated;
DO $$
DECLARE v_columns text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO v_columns
    FROM pg_attribute WHERE attrelid = 'public.profiles'::regclass
      AND attnum > 0 AND NOT attisdropped;
  EXECUTE format('REVOKE INSERT (%s), UPDATE (%s) ON TABLE public.profiles FROM PUBLIC, authenticated',
    v_columns, v_columns);
END;
$$;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT ON TABLE public.profiles TO authenticated;
GRANT UPDATE (forward_to, forward_to_recipients, forwarding_reconciled_at, dns_record_id, updated_at)
  ON TABLE public.profiles TO authenticated;
-- The owner-matching INSERT policy below is inert without an INSERT grant.


-- Create policies only when absent. Do not drop and recreate them on every run:
-- doing so can introduce a window without protection and can overwrite an
-- operator's intentional policy changes.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'Users can read own profile') THEN
    CREATE POLICY "Users can read own profile" ON public.profiles
      FOR SELECT USING (auth.uid() = id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'Users can update own profile') THEN
    CREATE POLICY "Users can update own profile" ON public.profiles
      FOR UPDATE USING (auth.uid() = id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'Users can insert own profile') THEN
    CREATE POLICY "Users can insert own profile" ON public.profiles
      FOR INSERT WITH CHECK (auth.uid() = id);
  END IF;


END;
$$;

-- =======================
-- Check everything is ok
-- =======================
SELECT 'Setup complete! Run:' AS message;
SELECT 'SELECT * FROM profiles;' AS query1;
SELECT 'SELECT * FROM emails LIMIT 5;' AS query2;

SELECT to_regclass('public.emails') AS emails_table,
       to_regclass('public.profiles') AS profiles_table,
       to_regclass('public.push_subscriptions') AS push_subscriptions_table,
       to_regclass('public.alias_invitations') AS alias_invitations_table;

SELECT n.nspname AS schema_name,
       c.relname AS table_name,
       c.relrowsecurity AS rls_enabled,
       COUNT(p.policyname) AS policy_count
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_policies p ON p.schemaname = n.nspname AND p.tablename = c.relname
WHERE n.nspname = 'public' AND c.relname IN ('profiles', 'emails')
GROUP BY n.nspname, c.relname, c.relrowsecurity
ORDER BY c.relname;

select trigger_name
from information_schema.triggers
where event_object_table = 'profiles'
order by trigger_name;

select routine_name
from information_schema.routines
where routine_schema = 'public'
  and routine_name in ('update_updated_at_column', 'alias_exists')
order by routine_name;

-- Refresh the Neon Data API/PostgREST schema cache after applying DDL.
NOTIFY pgrst, 'reload schema';
COMMIT;
