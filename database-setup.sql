-- ============================================
-- SQL DATABASE EMAIL MULTI-USER SETUP
-- ============================================

-- =================
-- Emails table
-- =================

-- Create emails table
CREATE TABLE IF NOT EXISTS public.emails (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  from_email TEXT NOT NULL,
  to_email TEXT NOT NULL,
  cc_email TEXT,
  bcc_email TEXT,
  subject TEXT NOT NULL,
  body TEXT,
  html_body TEXT,
  received_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  is_read BOOLEAN DEFAULT FALSE,
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  folder TEXT NOT NULL DEFAULT 'inbox' CHECK (folder IN ('inbox', 'trash', 'archived')),
  type TEXT CHECK (type IN ('incoming', 'outgoing')) NOT NULL,
  attachments JSONB DEFAULT '[]'::jsonb,
  message_id TEXT,
  metadata JSONB DEFAULT '{}'::jsonb
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_emails_created_at ON public.emails(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_emails_type ON public.emails(type);
CREATE INDEX IF NOT EXISTS idx_emails_is_read ON public.emails(is_read);
CREATE INDEX IF NOT EXISTS idx_emails_from ON public.emails(from_email);
CREATE INDEX IF NOT EXISTS idx_emails_to ON public.emails(to_email);

-- ===================
-- Profiles table
-- ===================

-- Create profiles table keyed to Neon Auth users. The authenticated signup API
-- inserts the profile using the server-side database connection.
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  alias TEXT UNIQUE NOT NULL,
  email TEXT NOT NULL,
  forward_to TEXT,
  forward_to_recipients TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  forwarding_reconciled_at TIMESTAMPTZ,
  dns_record_id TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Add the multi-recipient field to existing databases and migrate the legacy value.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS forward_to_recipients TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  ADD COLUMN IF NOT EXISTS forwarding_reconciled_at TIMESTAMPTZ;

UPDATE public.profiles
SET forward_to_recipients = ARRAY[forward_to]
WHERE forward_to IS NOT NULL
  AND cardinality(forward_to_recipients) = 0;

-- Indexes
CREATE INDEX IF NOT EXISTS idx_profiles_alias ON public.profiles(alias);
CREATE INDEX IF NOT EXISTS idx_profiles_email ON public.profiles(email);
CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role);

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
-- The application upserts on endpoint; this also upgrades older versions of the table.
CREATE UNIQUE INDEX IF NOT EXISTS push_subscriptions_endpoint_key
  ON public.push_subscriptions(endpoint);

-- Link emails to profiles. Keep the column addition separate so this also
-- upgrades databases where the emails table already existed.
ALTER TABLE public.emails
  ADD COLUMN IF NOT EXISTS user_id UUID,
  ADD COLUMN IF NOT EXISTS cc_email TEXT,
  ADD COLUMN IF NOT EXISTS bcc_email TEXT,
  ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS folder TEXT NOT NULL DEFAULT 'inbox',
  ADD COLUMN IF NOT EXISTS in_reply_to TEXT,
  ADD COLUMN IF NOT EXISTS "references" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.emails'::regclass
      AND conname = 'emails_folder_check'
  ) THEN
    ALTER TABLE public.emails
      ADD CONSTRAINT emails_folder_check
      CHECK (folder IN ('inbox', 'trash', 'archived'));
  END IF;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.emails'::regclass
      AND conname = 'emails_user_id_fkey'
  ) THEN
    ALTER TABLE public.emails
      ADD CONSTRAINT emails_user_id_fkey
      FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_emails_user_id ON public.emails(user_id);
CREATE INDEX IF NOT EXISTS idx_emails_user_folder_created_at
  ON public.emails(user_id, folder, created_at DESC);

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
-- attach triggers to it. The signup API creates profiles through the authenticated
-- Data API under the owner-matching RLS policy below.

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
ALTER TABLE public.emails ENABLE ROW LEVEL SECURITY;

-- Profile creation uses the authenticated Data API with an owner-matching RLS policy.
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.emails TO authenticated;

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

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'emails' AND policyname = 'Users can read own emails') THEN
    CREATE POLICY "Users can read own emails" ON public.emails
      FOR SELECT USING (user_id = auth.uid());
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'emails' AND policyname = 'Users can insert own emails') THEN
    CREATE POLICY "Users can insert own emails" ON public.emails
      FOR INSERT WITH CHECK (user_id = auth.uid());
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'emails' AND policyname = 'Users can update own emails') THEN
    CREATE POLICY "Users can update own emails" ON public.emails
      FOR UPDATE USING (user_id = auth.uid());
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