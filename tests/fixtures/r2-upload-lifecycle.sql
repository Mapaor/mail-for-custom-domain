-- Synthetic fixtures only; run exclusively in the disposable local cluster.
CREATE FUNCTION pg_temp.check_result(ok boolean, diagnostic text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'R2 integration: %', diagnostic; END IF; END $$;
INSERT INTO neon_auth."user"(id) VALUES
 ('11111111-1111-4111-8111-111111111111'),('22222222-2222-4222-8222-222222222222'),
 ('33333333-3333-4333-8333-333333333333');
INSERT INTO public.profiles(id,alias,email,role) VALUES
 ('11111111-1111-4111-8111-111111111111','r2-fixture','r2-fixture@example.test','admin'),
 ('22222222-2222-4222-8222-222222222222','r2-quota','r2-quota@example.test','admin'),
 ('33333333-3333-4333-8333-333333333333','r2-race','r2-race@example.test','admin');
DO $$
DECLARE owner_id uuid := '11111111-1111-4111-8111-111111111111';
  v jsonb; object_id uuid; object_path text; lease uuid := gen_random_uuid(); attempt uuid := gen_random_uuid();
BEGIN
  v := public.mail_r2_reserve(owner_id,'fixture.txt','text/plain',3,repeat('a',64),'preview-v1','https://mail-preview.vercel.app');
  PERFORM pg_temp.check_result(NOT(v ? 'error'),'reserve');
  object_id := (v->>'id')::uuid; object_path := v->>'path';
  PERFORM pg_temp.check_result(object_path LIKE 'outgoing-fenced/v1/%','opaque key');
  PERFORM pg_temp.check_result(public.mail_r2_claim_verification(owner_id,object_id,lease)->>'error' = 'unavailable','no completion before admission');
  v := public.mail_r2_issue(owner_id,object_id,repeat('b',64));
  PERFORM pg_temp.check_result(NOT(v ? 'error'),'issue');
  PERFORM pg_temp.check_result(public.mail_r2_issue(owner_id,object_id,repeat('c',64))->>'error' = 'unavailable','issue replay');
  PERFORM pg_temp.check_result(public.mail_r2_admit(object_id,repeat('c',64),'text/plain','preview-v1','https://mail-preview.vercel.app')->>'error' = 'invalid_token','wrong token');
  v := public.mail_r2_admit(object_id,repeat('b',64),'text/plain','preview-v1','https://mail-preview.vercel.app');
  PERFORM pg_temp.check_result(NOT(v ? 'error') AND v ? 'admission_id','admit');
  PERFORM pg_temp.check_result(public.mail_r2_admit(object_id,repeat('b',64),'text/plain','preview-v1','https://mail-preview.vercel.app')->>'error' = 'unavailable','admission replay');
  PERFORM pg_temp.check_result(NOT(public.mail_r2_claim_verification(owner_id,object_id,lease) ? 'error'),'verification lease');
  PERFORM pg_temp.check_result(public.mail_r2_claim_verification(owner_id,object_id,gen_random_uuid())->>'error' = 'busy','concurrent verification blocked');
  PERFORM pg_temp.check_result(NOT(public.mail_r2_finish_verification(owner_id,object_id,lease) ? 'error'),'ready transition');
  PERFORM pg_temp.check_result((SELECT state = 'ready' FROM public.mail_attachments WHERE id = object_id),'ready persisted');
  INSERT INTO public.mail_send_attempts(user_id,id,payload_hash,message_id,payload)
    VALUES(owner_id,attempt,'fixture-hash','fixture@example.test','{}');
  INSERT INTO public.mail_send_attachments(user_id,attempt_id,attachment_id) VALUES(owner_id,attempt,object_id);
  PERFORM pg_temp.check_result(public.mail_r2_cancel(owner_id,object_id)->>'error' = 'unavailable','send hold protects bytes');
  PERFORM pg_temp.check_result(NOT EXISTS(SELECT 1 FROM public.mail_r2_charges WHERE id = object_id),'referenced charge transfer');
  DELETE FROM public.mail_send_attachments WHERE user_id = owner_id AND attempt_id = attempt;
  -- Exercise the old data-modifying CTE producer plus new before-delete triggers.
  WITH expired AS (DELETE FROM public.mail_attachments WHERE id = object_id RETURNING path,storage_method)
    INSERT INTO public.mail_cleanup(path,storage_method) SELECT path,storage_method FROM expired ON CONFLICT(path) DO NOTHING;
  PERFORM pg_temp.check_result((SELECT storage_protocol = 'r2-fenced-v1' AND bucket_epoch = 'preview-v1' FROM public.mail_cleanup WHERE path = object_path),'legacy producer enrichment');
  PERFORM pg_temp.check_result((SELECT size = 3 FROM public.mail_r2_charges WHERE id = object_id),'pending bytes charged');
  PERFORM pg_temp.check_result(public.mail_r2_finish_verification(owner_id,object_id,lease)->>'error' = 'unavailable','cleanup wins completion');
  PERFORM public.mail_r2_fail_retirement(object_path,'preview-v1');
  PERFORM pg_temp.check_result((SELECT attempts = 1 AND next_attempt_at > now() FROM public.mail_cleanup WHERE path = object_path),'durable retry backoff');
  -- This SQL call stands in for a definitive successful marker PUT; no R2 is used.
  PERFORM pg_temp.check_result(NOT(public.mail_r2_confirm_retired(object_path,'preview-v1') ? 'error'),'retirement confirmation');
  PERFORM pg_temp.check_result(NOT(public.mail_r2_confirm_retired(object_path,'preview-v1') ? 'error'),'retirement idempotence');
  PERFORM pg_temp.check_result(NOT EXISTS(SELECT 1 FROM public.mail_r2_charges WHERE id = object_id),'charge released');
  PERFORM pg_temp.check_result((SELECT state = 'retired' AND user_id IS NULL AND token_hash IS NULL AND checksum IS NULL FROM public.mail_r2_uploads WHERE id = object_id),'compact permanent registry');
  PERFORM pg_temp.check_result(NOT EXISTS(SELECT 1 FROM public.mail_cleanup WHERE path = object_path),'cleanup removed after confirmation');
END $$;
DO $$
DECLARE owner_id uuid := '11111111-1111-4111-8111-111111111111'; v jsonb; object_id uuid; object_path text;
BEGIN
  v := public.mail_r2_reserve(owner_id,'delete.txt','text/plain',7,repeat('a',64),'preview-v1','https://mail-preview.vercel.app');
  object_id := (v->>'id')::uuid; object_path := v->>'path';
  PERFORM public.mail_lock(owner_id);
  DELETE FROM public.profiles WHERE id = owner_id;
  PERFORM pg_temp.check_result((SELECT state = 'retiring' AND user_id = owner_id FROM public.mail_r2_uploads WHERE id = object_id),'owner deletion preserves authority');
  PERFORM pg_temp.check_result((SELECT size = 7 FROM public.mail_r2_charges WHERE id = object_id),'removed owner still charged');
  PERFORM pg_temp.check_result((SELECT storage_protocol = 'r2-fenced-v1' FROM public.mail_cleanup WHERE path = object_path),'owner delete queues marker');
  PERFORM public.mail_r2_confirm_retired(object_path,'preview-v1');
  PERFORM pg_temp.check_result((SELECT user_id IS NULL AND state = 'retired' FROM public.mail_r2_uploads WHERE id = object_id),'removed owner retirement');
END $$;
DO $$
DECLARE owner_id uuid := '22222222-2222-4222-8222-222222222222'; v jsonb; object_id uuid; object_path text;
BEGIN
  FOR i IN 1..40 LOOP
    v := public.mail_r2_reserve(owner_id,'quota.txt','text/plain',0,repeat('a',64),'preview-v1','https://mail-preview.vercel.app');
    PERFORM pg_temp.check_result(NOT(v ? 'error'),'inclusive count quota');
  END LOOP;
  PERFORM pg_temp.check_result(public.mail_r2_reserve(owner_id,'quota.txt','text/plain',0,repeat('a',64),'preview-v1','https://mail-preview.vercel.app')->>'error' = 'capacity','one over count quota');
  SELECT id,path INTO object_id,object_path FROM public.mail_r2_uploads WHERE user_id = owner_id LIMIT 1;
  PERFORM public.mail_r2_cancel(owner_id,object_id);
  PERFORM pg_temp.check_result(public.mail_r2_reserve(owner_id,'quota.txt','text/plain',0,repeat('a',64),'preview-v1','https://mail-preview.vercel.app')->>'error' = 'capacity','cleanup pending still counted');
  PERFORM public.mail_r2_confirm_retired(object_path,'preview-v1');
  PERFORM pg_temp.check_result(NOT(public.mail_r2_reserve(owner_id,'quota.txt','text/plain',0,repeat('a',64),'preview-v1','https://mail-preview.vercel.app') ? 'error'),'capacity released after marker');
END $$;
DO $$
DECLARE owner_id uuid := '33333333-3333-4333-8333-333333333333'; v jsonb; object_id uuid; object_path text;
BEGIN
  v := public.mail_r2_reserve(owner_id,'expire.txt','text/plain',0,repeat('a',64),'preview-v1','https://mail-preview.vercel.app');
  object_id := (v->>'id')::uuid; object_path := v->>'path';
  PERFORM public.mail_r2_issue(owner_id,object_id,repeat('d',64));
  UPDATE public.mail_r2_uploads SET expires_at = clock_timestamp() - interval '1 second' WHERE id = object_id;
  PERFORM pg_temp.check_result(public.mail_r2_admit(object_id,repeat('d',64),'text/plain','preview-v1','https://mail-preview.vercel.app')->>'error' = 'expired','expired admission');
  PERFORM public.mail_r2_recover();
  PERFORM pg_temp.check_result((SELECT state = 'retiring' FROM public.mail_r2_uploads WHERE id = object_id),'expired issuance recovered');
  PERFORM public.mail_r2_confirm_retired(object_path,'preview-v1');
END $$;
DO $$
DECLARE v jsonb; lease uuid := gen_random_uuid(); n integer; last_path text;
BEGIN
  v := public.mail_r2_claim_audit('preview-v1',lease);
  n := jsonb_array_length(v->'paths');
  PERFORM pg_temp.check_result(n >= 3,'audit enumerates confirmed markers');
  last_path := (v->'paths')->>(n-1);
  PERFORM pg_temp.check_result(NOT(public.mail_r2_finish_audit('preview-v1',lease,last_path,n,0,0,false) ? 'error'),'audit prefix committed');
  PERFORM pg_temp.check_result(public.mail_r2_finish_audit('preview-v1',lease,last_path,n,0,0,false)->>'error' = 'unavailable','audit finish replay rejected');
  lease := gen_random_uuid();
  v := public.mail_r2_claim_audit('preview-v1',lease);
  PERFORM pg_temp.check_result(jsonb_array_length(v->'paths') = 0,'audit follow-up page empty');
  PERFORM pg_temp.check_result(NOT(public.mail_r2_finish_audit('preview-v1',lease,NULL,0,0,0,true) ? 'error'),'audit cycle completion');
  PERFORM pg_temp.check_result(public.mail_r2_claim_audit('preview-v1',gen_random_uuid())->>'busy' = 'true','daily audit not due');
  v := public.mail_r2_health('preview-v1');
  PERFORM pg_temp.check_result((v->>'confirmedMarkers')::integer >= 3 AND v->>'lastAuditCompletedAt' IS NOT NULL,'redacted health counts');
END $$;
SELECT 'R2 SQL lifecycle, cleanup, account deletion, quota, expiry and audit assertions passed' AS result;
