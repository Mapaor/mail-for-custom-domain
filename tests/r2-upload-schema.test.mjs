import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Structural migration checks only. These do NOT execute PostgreSQL or establish
// transactional isolation, trigger visibility, or provider fence conformance.
const sql = fs.readFileSync(new URL('../database-setup.sql', import.meta.url), 'utf8');
function body(name) {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.notEqual(start, -1, `missing ${name}`);
  const end = sql.indexOf('END $$;', start);
  assert.notEqual(end, -1);
  return sql.slice(start, end);
}

test('migration is additive, preserves existing fenced protocols and reserves the namespace', () => {
  for (const table of ['mail_attachments', 'mail_cleanup']) {
    assert.ok(sql.includes(`ALTER TABLE public.${table} ADD COLUMN IF NOT EXISTS storage_protocol text`));
    assert.ok(sql.includes(`UPDATE public.${table} SET storage_protocol = 'legacy-v1' WHERE storage_protocol IS NULL`));
  }
  assert.match(sql, /storage_protocol = ''legacy-v1'' AND bucket_epoch IS NULL AND path NOT LIKE ''outgoing-fenced/);
  assert.match(sql, /storage_protocol = ''r2-fenced-v1'' AND storage_method = ''cloudflare''/);
  assert.doesNotMatch(sql, /DROP TABLE|TRUNCATE/i);
});

test('durable ledger survives owner/attachment deletion and is server-only', () => {
  const ledger = sql.slice(sql.indexOf('CREATE TABLE IF NOT EXISTS public.mail_r2_uploads'), sql.indexOf('CREATE INDEX IF NOT EXISTS mail_r2_uploads_owner'));
  assert.doesNotMatch(ledger, /REFERENCES|ON DELETE CASCADE/);
  assert.match(ledger, /id uuid PRIMARY KEY DEFAULT gen_random_uuid\(\)/);
  assert.match(ledger, /state IN \('reserved','issued','admitted','verified','retiring','retired'\)/);
  assert.match(ledger, /token_hash text CHECK/);
  assert.match(sql, /ALTER TABLE public\.mail_r2_uploads ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE ALL ON TABLE public\.mail_r2_uploads, public\.mail_r2_issue_rates FROM PUBLIC, authenticated/);
  assert.match(sql, /REVOKE ALL ON TABLE public\.mail_r2_charges FROM PUBLIC, authenticated/);
  assert.doesNotMatch(sql, /GRANT .*ON (?:TABLE )?public\.mail_r2_/);
  assert.match(sql, /left\(p\.proname,5\) = 'mail_'/);
  assert.ok(sql.indexOf('CREATE OR REPLACE FUNCTION public.mail_r2_fail_retirement') < sql.indexOf("left(p.proname,5) = 'mail_'"));
});

test('reservation has independent random upload/object UUIDs and Preview-only ceilings', () => {
  const reserve = body('mail_r2_reserve');
  assert.match(reserve, /v_id uuid := gen_random_uuid\(\); v_path text := 'outgoing-fenced\/v1\/' \|\| gen_random_uuid\(\)/);
  assert.doesNotMatch(reserve, /v_path[^;]*p_owner/);
  assert.match(reserve, /p_size > 4194304/);
  assert.match(reserve, /mail_r2_lock\(p_owner\)/);
  for (const ceiling of ['>= 40', '> 41943040', '> 104857600', '>= 200', '>= 10000']) assert.ok(reserve.includes(ceiling));
  assert.match(reserve, /WHERE bucket_epoch <> p_epoch/);
  assert.match(reserve, /INSERT INTO public\.mail_attachments/);
  assert.match(reserve, /INSERT INTO public\.mail_r2_uploads/);
});

test('only protocol-participating owners acquire the shared budget lock during ordinary mail work', () => {
  const lock = body('mail_lock');
  const participation = "IF EXISTS (SELECT 1 FROM public.mail_r2_uploads WHERE user_id = p_owner AND state <> 'retired') THEN";
  assert.ok(lock.indexOf('p_owner::text') < lock.indexOf('FROM public.profiles'));
  assert.ok(lock.indexOf('Owner not found') < lock.indexOf(participation));
  assert.match(lock, /IF EXISTS \(SELECT 1 FROM public\.mail_r2_uploads WHERE user_id = p_owner AND state <> 'retired'\) THEN\s+PERFORM pg_advisory_xact_lock\(hashtextextended\('mail-r2-preview-budget-v1',731947\)\);\s+END IF;/);
  assert.equal(lock.match(/mail-r2-preview-budget-v1/g)?.length, 1);
  // No reference predicate: referenced, pending and other non-retired ledger
  // states all require serialization, even if the owner currently has no charge.
  assert.doesNotMatch(lock, /mail_r2_unreferenced|mail_r2_charges/);
  const r2Lock = body('mail_r2_lock');
  assert.match(r2Lock, /IF p_owner IS NOT NULL THEN\s+PERFORM pg_advisory_xact_lock\(hashtextextended\(p_owner::text,731947\)\);\s+END IF;\s+PERFORM pg_advisory_xact_lock\(hashtextextended\('mail-r2-preview-budget-v1',731947\)\);/);
  assert.doesNotMatch(r2Lock, /IF EXISTS|mail_r2_uploads/);
});

test('setup does not invoke the forward-referencing lock before creating the ledger', () => {
  const ledgerStart = sql.indexOf('CREATE TABLE IF NOT EXISTS public.mail_r2_uploads');
  assert.ok(sql.indexOf('CREATE OR REPLACE FUNCTION public.mail_lock') < ledgerStart);
  const precedingSetup = sql.slice(0, ledgerStart)
    .replace(/CREATE OR REPLACE FUNCTION\b[\s\S]*?\$\$[\s\S]*?\$\$[^;]*;/g, '')
    .replace(/--[^\n]*/g, '');
  assert.doesNotMatch(precedingSetup, /\b(?:SELECT|PERFORM)\s+public\.mail_lock\s*\(/);
});

test('environment byte capacity counts only fenced epoch charges while owner capacity includes legacy charges', () => {
  const reserve = body('mail_r2_reserve');
  assert.match(reserve, /\(SELECT count\(\*\) FROM public\.mail_r2_charges WHERE user_id = p_owner\) >= 40/);
  assert.match(reserve, /\(SELECT coalesce\(sum\(size\),0\) FROM public\.mail_r2_charges WHERE user_id = p_owner\) \+ p_size > 41943040/);
  assert.match(reserve, /\(SELECT coalesce\(sum\(size\),0\) FROM public\.mail_r2_charges WHERE bucket_epoch = p_epoch\) \+ p_size > 104857600/);
  assert.doesNotMatch(reserve, /FROM public\.mail_r2_charges\) \+ p_size/);
});

test('charging counts live ledger rows once, pending deletion and legacy unreferenced attachments', () => {
  const view = sql.slice(sql.indexOf('CREATE OR REPLACE VIEW public.mail_r2_charges'), sql.indexOf('REVOKE ALL ON TABLE public.mail_r2_charges'));
  assert.match(view, /u\.state <> 'retired'/);
  assert.match(view, /u\.state = 'retiring' OR public\.mail_r2_unreferenced\(u\.id\)/);
  assert.match(view, /UNION ALL/);
  assert.match(view, /a\.storage_protocol = 'legacy-v1'/);
  assert.match(sql, /NOT EXISTS \(SELECT 1 FROM public\.email_attachments WHERE attachment_id = p_id\)/);
  assert.match(sql, /NOT EXISTS \(SELECT 1 FROM public\.mail_send_attachments WHERE attachment_id = p_id\)/);
});

test('all attachment deletes and old path-only cleanup producers are fenced by triggers', () => {
  assert.match(sql, /CREATE TRIGGER mail_r2_before_attachment_delete BEFORE DELETE ON public\.mail_attachments/);
  const deletion = body('mail_r2_before_attachment_delete');
  assert.match(deletion, /OLD\.storage_protocol = 'r2-fenced-v1'/);
  assert.match(deletion, /VALUES \(OLD\.path,OLD\.storage_method,OLD\.storage_protocol,OLD\.bucket_epoch\)/);
  assert.match(sql, /CREATE TRIGGER mail_r2_enrich_cleanup BEFORE INSERT OR UPDATE ON public\.mail_cleanup/);
  const cleanup = body('mail_r2_enrich_cleanup');
  assert.match(cleanup, /FROM public\.mail_r2_uploads WHERE path = NEW\.path FOR UPDATE/);
  assert.match(cleanup, /NEW\.bucket_epoch := u\.bucket_epoch/);
  assert.match(cleanup, /SET state = 'retiring'/);
  assert.match(cleanup, /Missing fenced authority/);
  assert.match(body('mail_before_profile_delete'), /INSERT INTO public\.mail_cleanup/);
});

test('issuance and admission are irreversible, expiry-bound and replay refuses another grant', () => {
  const issue = body('mail_r2_issue');
  assert.match(issue, /u\.state <> 'reserved'/);
  assert.match(issue, /interval '5 minutes'/);
  assert.match(issue, /SET state = 'issued',token_hash = lower\(p_hash\)/);
  assert.match(issue, /v_attempts > 10/);
  assert.match(issue, /RETURNING cardinality\(attempt_times\)/);
  const admit = body('mail_r2_admit');
  assert.match(admit, /mail_r2_lock\(v_owner\)/);
  assert.match(admit, /WHERE id = p_id FOR UPDATE/);
  for (const check of ['u.token_hash IS DISTINCT FROM lower(p_hash)', 'u.bucket_epoch IS DISTINCT FROM p_epoch', 'u.audience IS DISTINCT FROM p_audience', 'u.content_type IS DISTINCT FROM p_type', "u.state <> 'issued'", 'u.expires_at <= clock_timestamp()']) assert.ok(admit.includes(check));
  assert.match(admit, />= 2/);
  assert.match(admit, />= 8/);
  assert.match(admit, /admission_id = gen_random_uuid\(\)/);
  assert.doesNotMatch(sql, /SET state = 'reserved'/);
  assert.doesNotMatch(admit + issue, /STORAGE_METHOD|104857600|10000 THEN/);
});

test('verification leases are bounded and completion rechecks authority before ready', () => {
  const claim = body('mail_r2_claim_verification');
  assert.match(claim, /interval '90 seconds'/);
  assert.match(claim, />= 1/);
  assert.match(claim, />= 4/);
  const finish = body('mail_r2_finish_verification');
  assert.match(finish, /NOT public\.mail_r2_eligible/);
  assert.match(finish, /u\.lease_id IS DISTINCT FROM p_lease/);
  assert.match(finish, /u\.lease_until <= clock_timestamp\(\)/);
  assert.match(finish, /mail_attachments SET state = 'ready'/);
  assert.match(finish, /mail_r2_uploads SET state = 'verified'/);
  assert.match(body('mail_r2_release_verification'), /AND lease_id = p_lease/);
  assert.match(body('mail_r2_cancel'), /NOT public\.mail_r2_unreferenced\(p_id\)/);
});

test('recovery prelocks every owner before global, rechecks and cannot starve behind references', () => {
  const recover = body('mail_r2_recover');
  assert.match(recover, /LIMIT 100/);
  assert.match(recover, /public\.mail_r2_unreferenced\(id\)/);
  assert.match(recover, /public\.mail_r2_unreferenced\(u\.id\)/);
  assert.match(recover, /interval '10 minutes'/);
  assert.match(recover, /interval '24 hours'/);
  assert.ok(recover.indexOf('FOR v_owner IN SELECT DISTINCT user_id') < recover.indexOf('mail_r2_lock(NULL)'));
  assert.ok(recover.indexOf('mail_r2_lock(NULL)') < recover.indexOf('FOR u IN SELECT'));
  assert.match(recover, /WHERE id = ANY\(v_ids\) FOR UPDATE/);
});

test('retirement alone releases accounting, compacts private fields and preserves marker registry', () => {
  const confirm = body('mail_r2_confirm_retired');
  assert.match(confirm, /IF u\.state = 'retired' THEN RETURN/);
  assert.match(confirm, /u\.state <> 'retiring' OR EXISTS \(SELECT 1 FROM public\.mail_attachments/);
  assert.match(confirm, /NOT EXISTS \(SELECT 1 FROM public\.mail_cleanup/);
  for (const field of ['user_id', 'audience', 'size', 'filename', 'content_type', 'checksum', 'token_hash', 'created_at', 'expires_at', 'issued_at', 'admitted_at', 'admission_id', 'lease_id', 'lease_until']) assert.ok(confirm.includes(`${field} = NULL`));
  assert.doesNotMatch(sql, /DELETE FROM public\.mail_r2_uploads/);
  assert.match(confirm, /DELETE FROM public\.mail_cleanup/);
  const fail = body('mail_r2_fail_retirement');
  assert.match(fail, /last_error = 'retirement_failed'/);
  assert.match(fail, /least\(3600\.0,60\.0/);
  assert.match(fail, /random\(\)/);
  assert.doesNotMatch(fail, /state = 'retired'|DELETE FROM/);
});

test('marker audit cursor is persistent, owner-free, bounded to opaque paths and server-only', () => {
  const audit = sql.slice(sql.indexOf('CREATE TABLE IF NOT EXISTS public.mail_r2_audits'), sql.indexOf('CREATE INDEX IF NOT EXISTS mail_r2_retired_audit_page'));
  assert.match(audit, /bucket_epoch text PRIMARY KEY CHECK/);
  assert.match(audit, /cursor text DEFAULT '' CHECK/);
  assert.match(audit, /next_run_at timestamptz NOT NULL DEFAULT now\(\)/);
  assert.match(audit, /lease_id uuid, lease_until timestamptz, last_completed_at timestamptz/);
  for (const field of ['missing_count', 'unexpected_count', 'scanned_count']) assert.ok(audit.includes(`${field} bigint NOT NULL DEFAULT 0 CHECK (${field} >= 0)`));
  assert.doesNotMatch(audit, /user_id|owner|filename|checksum|token|REFERENCES/);
  assert.match(sql, /ALTER TABLE public\.mail_r2_audits ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /REVOKE ALL ON TABLE public\.mail_r2_audits FROM PUBLIC, authenticated/);
  assert.match(sql, /ON public\.mail_r2_uploads\(bucket_epoch,path\) WHERE state = 'retired'/);
});

test('audit claim safely creates one epoch cursor, serializes, bounds a page and never advances it', () => {
  const claim = body('mail_r2_claim_audit');
  assert.ok(claim.indexOf('mail_r2_lock(NULL)') < claim.indexOf('INSERT INTO public.mail_r2_audits'));
  assert.match(claim, /INSERT INTO public\.mail_r2_audits\(bucket_epoch\) VALUES\(p_epoch\) ON CONFLICT \(bucket_epoch\) DO NOTHING/);
  assert.match(claim, /WHERE bucket_epoch = p_epoch FOR UPDATE/);
  assert.match(claim, /a\.next_run_at > clock_timestamp\(\) OR a\.lease_until > clock_timestamp\(\)/);
  assert.match(claim, /RETURN jsonb_build_object\('busy',true\)/);
  assert.match(claim, /lease_until = clock_timestamp\(\) \+ interval '60 seconds'/);
  assert.match(claim, /jsonb_build_object\('paths',to_jsonb\(v_paths\)\)/);
  assert.doesNotMatch(claim, /SET cursor|scanned_count =|missing_count =|last_completed_at =/);
  assert.ok(sql.indexOf('CREATE OR REPLACE FUNCTION public.mail_r2_claim_audit') < sql.indexOf("left(p.proname,5) = 'mail_'"));
});

test('audit claim and finish use only confirmed-retired same-epoch keys with no live attachment', () => {
  for (const name of ['mail_r2_claim_audit', 'mail_r2_finish_audit']) {
    const fn = body(name);
    assert.match(fn, /u\.bucket_epoch = p_epoch AND u\.storage_protocol = 'r2-fenced-v1' AND u\.state = 'retired'/);
    assert.match(fn, /u\.path > coalesce\(a\.cursor,''\)/);
    assert.match(fn, /NOT EXISTS \(SELECT 1 FROM public\.mail_attachments live WHERE live\.path = u\.path\)/);
    assert.match(fn, /ORDER BY u\.path LIMIT 100/);
    assert.doesNotMatch(fn, /UPDATE public\.mail_r2_uploads|INSERT INTO public\.mail_cleanup|DELETE FROM/);
  }
});

test('audit finish validates the processed prefix and a live lease, without replay double counting', () => {
  const finish = body('mail_r2_finish_audit');
  assert.match(finish, /p_scanned NOT BETWEEN 0 AND 100/);
  assert.match(finish, /p_missing \+ p_unexpected > p_scanned/);
  assert.match(finish, /a\.lease_id IS DISTINCT FROM p_lease/);
  assert.match(finish, /a\.lease_until <= clock_timestamp\(\)/);
  assert.match(finish, /v_paths\[p_scanned\] IS DISTINCT FROM p_last_path/);
  assert.match(finish, /WHERE bucket_epoch = p_epoch AND lease_id = p_lease AND lease_until > clock_timestamp\(\)/);
  assert.match(finish, /missing_count = missing_count \+ p_missing,unexpected_count = unexpected_count \+ p_unexpected/);
  assert.match(finish, /scanned_count = scanned_count \+ p_scanned,lease_id = NULL,lease_until = NULL/);
  assert.match(finish, /IF NOT FOUND THEN RETURN public\.mail_r2_error\('unavailable'\)/);
});

test('daily audit completes only on an empty follow-up page and partial timeouts cannot skip progress', () => {
  const finish = body('mail_r2_finish_audit');
  assert.match(finish, /p_complete AND p_scanned <> 0/);
  assert.match(finish, /p_complete AND cardinality\(v_paths\) <> 0/);
  assert.match(finish, /cursor = CASE WHEN p_complete THEN '' ELSE coalesce\(p_last_path,a\.cursor,''\) END/);
  assert.match(finish, /next_run_at = CASE WHEN p_complete THEN clock_timestamp\(\) \+ interval '24 hours' ELSE clock_timestamp\(\) END/);
  assert.match(finish, /last_completed_at = CASE WHEN p_complete THEN clock_timestamp\(\) ELSE last_completed_at END/);
});

test('audit and reservation epoch bindings cannot silently diverge or rotate', () => {
  for (const name of ['mail_r2_reserve', 'mail_r2_claim_audit', 'mail_r2_health']) {
    const fn = body(name);
    assert.match(fn, /EXISTS \(SELECT 1 FROM public\.mail_r2_uploads WHERE bucket_epoch <> p_epoch\)/);
    assert.match(fn, /EXISTS \(SELECT 1 FROM public\.mail_r2_audits WHERE bucket_epoch <> p_epoch\)/);
    assert.match(fn, /mail_r2_error\('invalid_context'\)/);
  }
});

test('health exposes only scoped aggregates, lifetime incident counts and audit completion time', () => {
  const health = body('mail_r2_health');
  const keys = [...health.matchAll(/^\s*'([A-Za-z]+)',/gm)].map(match => match[1]);
  assert.deepEqual(keys, ['activeObjects', 'unreferencedBytes', 'pendingRetirements', 'oldestPendingSeconds',
    'markerSlots', 'confirmedMarkers', 'missingMarkers', 'unexpectedMarkers', 'lastAuditCompletedAt']);
  assert.match(health, /mail_r2_charges WHERE bucket_epoch = p_epoch/);
  assert.match(health, /state <> 'retired'/);
  assert.match(health, /state = 'retired'/);
  assert.match(health, /clock_timestamp\(\) - min\(created_at\)/);
  assert.match(health, /SELECT missing_count FROM public\.mail_r2_audits WHERE bucket_epoch = p_epoch/);
  assert.match(health, /SELECT unexpected_count FROM public\.mail_r2_audits WHERE bucket_epoch = p_epoch/);
  assert.doesNotMatch(health, /next_attempt_at|jsonb_agg|array_agg|UPDATE public\.|INSERT INTO|DELETE FROM/);
  assert.ok(sql.indexOf('CREATE OR REPLACE FUNCTION public.mail_r2_health') < sql.indexOf("left(p.proname,5) = 'mail_'"));
});
