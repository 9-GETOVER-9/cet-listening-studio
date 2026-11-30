BEGIN;

CREATE FUNCTION pg_temp.ok(actual boolean, description text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'message regression: %', description;
  END IF;
END;
$$;

CREATE FUNCTION pg_temp.denied(statement text, expected_state text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE statement;
  RAISE EXCEPTION 'message regression: unexpectedly permitted %', statement;
EXCEPTION
  WHEN others THEN
    IF SQLSTATE <> expected_state THEN
      RAISE;
    END IF;
END;
$$;

SELECT set_config('test.dm.a', '00000000-0000-0000-0009-000000000001', true);
SELECT set_config('test.dm.b', '00000000-0000-0000-0009-000000000002', true);
SELECT set_config('test.dm.c', '00000000-0000-0000-0009-000000000003', true);
SELECT set_config('test.dm.operator', '00000000-0000-0000-0009-000000000004', true);

INSERT INTO auth.users(id, email, email_confirmed_at)
VALUES (current_setting('test.dm.a')::uuid, 'dm-a@example.test', now()),
       (current_setting('test.dm.b')::uuid, 'dm-b@example.test', now()),
       (current_setting('test.dm.c')::uuid, 'dm-c@example.test', now()),
       (current_setting('test.dm.operator')::uuid, 'dm-op@example.test', now());

INSERT INTO public.studio_public_profiles (user_id, display_name)
VALUES (current_setting('test.dm.a')::uuid, 'Eve'),
       (current_setting('test.dm.b')::uuid, 'Nina'),
       (current_setting('test.dm.c')::uuid, 'Kevin')
ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name;

INSERT INTO public.studio_operators (user_id) VALUES (current_setting('test.dm.operator')::uuid);
INSERT INTO public.studio_flags (key, enabled) VALUES ('messages', true)
ON CONFLICT (key) DO UPDATE SET enabled = excluded.enabled;

SET LOCAL ROLE anon;
SELECT pg_temp.denied('SELECT public.studio_message_access()', '42501');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', current_setting('test.dm.a'), true);
SELECT pg_temp.ok((public.studio_message_access()->>'enabled')::boolean, 'enabled flag reaches a signed-in client');
SELECT set_config('test.dm.thread',
  public.studio_request_messages(current_setting('test.dm.b')::uuid)::text, true);
SELECT pg_temp.ok(
  public.studio_message_target(current_setting('test.dm.b')::uuid)->'thread'->>'state' = 'pending',
  'request waits for the recipient');
SELECT pg_temp.denied(format(
  'SELECT public.studio_send_message(%L, %L, gen_random_uuid())', current_setting('test.dm.thread'), 'hello'
), 'P0001');
SELECT pg_temp.denied(format(
  'SELECT public.studio_respond_message_request(%L, true)', current_setting('test.dm.thread')
), '42501');

SELECT set_config('request.jwt.claim.sub', current_setting('test.dm.b'), true);
SELECT pg_temp.ok(
  public.studio_request_messages(current_setting('test.dm.a')::uuid)::text = current_setting('test.dm.thread'),
  'reverse request returns the same thread');
SELECT pg_temp.ok(
  public.studio_message_target(current_setting('test.dm.a')::uuid)->'thread'->>'state' = 'pending',
  'reverse request does not silently accept the invitation');
SELECT public.studio_respond_message_request(current_setting('test.dm.thread')::uuid, true);
SELECT set_config('test.dm.third_thread',
  public.studio_request_messages(current_setting('test.dm.c')::uuid)::text, true);

SELECT set_config('request.jwt.claim.sub', current_setting('test.dm.c'), true);
SELECT public.studio_respond_message_request(current_setting('test.dm.third_thread')::uuid, false);
SELECT pg_temp.denied(format(
  'SELECT public.studio_list_messages(%L)', current_setting('test.dm.thread')
), '42501');

SELECT set_config('request.jwt.claim.sub', current_setting('test.dm.b'), true);
SELECT pg_temp.denied(format(
  'SELECT public.studio_request_messages(%L)', current_setting('test.dm.c')
), 'P0001');
SELECT pg_temp.denied(format(
  'SELECT public.studio_send_message(%L, %L, gen_random_uuid())', current_setting('test.dm.third_thread'), 'hello'
), 'P0001');

SELECT set_config('request.jwt.claim.sub', current_setting('test.dm.a'), true);
SELECT pg_temp.denied(format(
  'SELECT public.studio_send_message(%L, %L, gen_random_uuid())', current_setting('test.dm.thread'), repeat('🙂', 1001)
), '22023');
SELECT pg_temp.denied(format(
  'SELECT public.studio_send_message(%L, %L, gen_random_uuid())', current_setting('test.dm.thread'), E' \n\t '
), '22023');
SELECT pg_temp.denied('SELECT * FROM public.studio_dm_messages', '42501');
SELECT set_config('test.dm.client_id', gen_random_uuid()::text, true);
SELECT set_config('test.dm.message',
  public.studio_send_message(current_setting('test.dm.thread')::uuid, '第一条 <img src=x>',
    current_setting('test.dm.client_id')::uuid)->>'id', true);
SELECT pg_temp.ok(
  public.studio_send_message(current_setting('test.dm.thread')::uuid, '第一条 <img src=x>',
    current_setting('test.dm.client_id')::uuid)->>'id' = current_setting('test.dm.message'),
  'retrying the same client token returns the original message');
SELECT public.studio_send_message(current_setting('test.dm.thread')::uuid, '第二条', gen_random_uuid());
SELECT set_config('test.dm.selected',
  public.studio_send_message(current_setting('test.dm.thread')::uuid, '第三条', gen_random_uuid())->>'id', true);
SELECT set_config('test.dm.latest',
  public.studio_send_message(current_setting('test.dm.thread')::uuid, '第四条', gen_random_uuid())->>'id', true);

SELECT set_config('request.jwt.claim.sub', current_setting('test.dm.b'), true);
SELECT pg_temp.ok(
  public.studio_list_messages(current_setting('test.dm.thread')::uuid, p_limit => 1)->0->>'id' = current_setting('test.dm.latest'),
  'most recent history page honors its limit');
SELECT pg_temp.ok(
  public.studio_list_messages(current_setting('test.dm.thread')::uuid, p_before_id => current_setting('test.dm.selected')::bigint)
  ->0->>'body' = '第一条 <img src=x>',
  'keyset pagination returns older text with literal markup');
SELECT pg_temp.ok(
  public.studio_list_messages(current_setting('test.dm.thread')::uuid, p_after_id => current_setting('test.dm.message')::bigint, p_limit => 2)
  ->1->>'id' = current_setting('test.dm.selected'),
  'incremental poll reads in order and does not skip intervening messages');
SELECT pg_temp.ok(
  public.studio_list_inbox()->0->>'unread' = 'true', 'recipient sees unread status');
SELECT public.studio_mark_messages_read(current_setting('test.dm.thread')::uuid, current_setting('test.dm.latest')::bigint);
SELECT public.studio_mark_messages_read(current_setting('test.dm.thread')::uuid, current_setting('test.dm.message')::bigint);
SELECT pg_temp.ok(
  public.studio_message_target(current_setting('test.dm.a')::uuid)->'thread'->>'unread' = 'false',
  'an older acknowledgement does not roll the read marker backward');
SELECT set_config('test.dm.report',
  public.studio_report_message(current_setting('test.dm.selected')::bigint, '测试举报')::text, true);
SELECT pg_temp.ok(
  public.studio_report_message(current_setting('test.dm.selected')::bigint, '重复提交')::text = current_setting('test.dm.report'),
  'retries cannot create duplicate reports');
SELECT pg_temp.denied('SELECT public.studio_message_report_queue()', '42501');
SELECT public.studio_block_messages(current_setting('test.dm.thread')::uuid);
SELECT pg_temp.denied(format(
  'SELECT public.studio_send_message(%L, %L, gen_random_uuid())', current_setting('test.dm.thread'), 'blocked'
), 'P0001');

SELECT set_config('request.jwt.claim.sub', current_setting('test.dm.a'), true);
SELECT pg_temp.denied(format(
  'SELECT public.studio_send_message(%L, %L, gen_random_uuid())', current_setting('test.dm.thread'), 'blocked'
), 'P0001');
SELECT pg_temp.denied(format(
  'SELECT public.studio_request_messages(%L)', current_setting('test.dm.b')
), 'P0001');
SELECT pg_temp.ok(jsonb_array_length(public.studio_list_messages(current_setting('test.dm.thread')::uuid)) = 4,
  'blocking preserves participant access to the existing history');
SELECT pg_temp.ok(
  public.studio_message_target(current_setting('test.dm.b')::uuid)->'thread'->>'peer_read_id' = current_setting('test.dm.latest'),
  'sender sees the recipient read marker');

SELECT set_config('request.jwt.claim.sub', current_setting('test.dm.operator'), true);
SELECT pg_temp.denied(format(
  'SELECT public.studio_list_messages(%L)', current_setting('test.dm.thread')
), '42501');
SELECT pg_temp.denied('SELECT * FROM public.studio_dm_messages', '42501');
SELECT pg_temp.ok(
  jsonb_array_length(public.studio_message_report_queue()) = 1
  AND NOT (public.studio_message_report_queue()->0 ? 'evidence'),
  'operator report queue contains metadata only');
SELECT pg_temp.ok(
  jsonb_array_length(public.studio_review_message_report(current_setting('test.dm.report')::uuid)->'evidence') = 3,
  'operator sees the selected message and at most two preceding excerpts');
SELECT public.studio_resolve_message_report(current_setting('test.dm.report')::uuid, 'reviewed');
SELECT pg_temp.ok(jsonb_array_length(public.studio_message_report_queue()) = 0, 'resolved report leaves the pending queue');

RESET ROLE;
SELECT pg_temp.ok((SELECT count(*) = 2 FROM public.studio_dm_report_audit
  WHERE report_id = current_setting('test.dm.report')::uuid AND actor_id = current_setting('test.dm.operator')::uuid),
  'review and resolution each write an audit entry');

UPDATE public.studio_flags SET enabled = false WHERE key = 'messages';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', current_setting('test.dm.a'), true);
SELECT pg_temp.ok(NOT (public.studio_message_access()->>'enabled')::boolean, 'disabled flag reaches a signed-in client');
SELECT pg_temp.denied('SELECT public.studio_list_inbox()', '42501');
RESET ROLE;

ROLLBACK;
