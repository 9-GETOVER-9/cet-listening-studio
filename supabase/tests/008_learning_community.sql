-- Run after Studio access and community migrations in an isolated database.
BEGIN;
INSERT INTO auth.users (id) VALUES
  ('18118181-1111-1111-1111-111111111111'),
  ('28228282-2222-2222-2222-222222222222'),
  ('38338383-3333-3333-3333-333333333333');
INSERT INTO public.studio_operators (user_id) VALUES ('38338383-3333-3333-3333-333333333333');

SET LOCAL ROLE anon;
DO $$
BEGIN
  ASSERT NOT (public.community_access()->>'enabled')::boolean;
  BEGIN
    PERFORM public.community_list_posts('discussion');
    RAISE EXCEPTION 'Pre-launch community data was public';
  EXCEPTION WHEN SQLSTATE 'PT404' THEN NULL;
  END;
  BEGIN
    PERFORM public.community_create_post('discussion', 'title', 'body');
    RAISE EXCEPTION 'Anonymous create worked';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;
RESET ROLE;

UPDATE public.studio_flags SET enabled = true WHERE key = 'community';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '18118181-1111-1111-1111-111111111111', true);
DO $$
DECLARE
  post_id uuid;
  rival_id uuid;
  reply_id uuid;
BEGIN
  PERFORM public.studio_set_display_name('练习者甲');
  ASSERT NOT (public.community_access()->>'operator')::boolean;
  BEGIN
    PERFORM public.community_create_post('discussion', 'bad', 'unsafe', '/card/%2e%2e');
    RAISE EXCEPTION 'Unsafe lesson association worked';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.community_create_post('discussion', 'bad', 'unsafe', '/card/NCE?index=4&index=5');
    RAISE EXCEPTION 'Duplicate lesson option worked';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.community_create_post('discussion', 'bad', 'unsafe', '/card/NCE?index=4&');
    RAISE EXCEPTION 'Malformed lesson option worked';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.community_create_post('discussion', 'bad', 'unsafe', '/admin-9x7k');
    RAISE EXCEPTION 'Arbitrary same-site path worked';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  post_id := public.community_create_post('suggestion', '  功能提议  ', E'\n提议内容\n', '/nce/shadowing/NCE_Book2_Lesson01?start=1&end=6&mode=hidden');
  rival_id := public.community_create_post('suggestion', '另一条建议', '另一条内容');
  reply_id := public.community_add_reply(post_id, '回复');
  PERFORM set_config('community_test.post_id', post_id::text, true);
  PERFORM set_config('community_test.rival_id', rival_id::text, true);
  PERFORM set_config('community_test.reply_id', reply_id::text, true);

  ASSERT public.community_get_post(post_id)->'post'->>'title' = '功能提议';
  ASSERT public.community_get_post(post_id)->'post'->>'body' = '提议内容';
  ASSERT public.community_get_post(post_id)->'post'->>'status' = 'pending';
  ASSERT public.community_get_post(post_id)->'post'->>'author_name' = '练习者甲';
  ASSERT public.community_get_post(post_id)->'post'->>'reply_count' = '1';
  ASSERT public.community_get_post(post_id)->'replies'->0->>'id' = reply_id::text;
  ASSERT public.community_set_vote(post_id, true)->>'vote_count' = '1';
  ASSERT public.community_set_vote(post_id, true)->>'vote_count' = '1';
  ASSERT public.community_set_vote(post_id, false)->>'vote_count' = '0';
  ASSERT public.community_set_vote(post_id, false)->>'vote_count' = '0';
  ASSERT public.community_set_vote(post_id, true)->>'vote_count' = '1';

  ASSERT public.community_list_posts('suggestion', 'top', 0, 1)->'posts'->0->>'id' = post_id::text;
  ASSERT (public.community_list_posts('suggestion', 'top', 0, 1)->>'has_more')::boolean;
  ASSERT public.community_list_posts('suggestion', 'top', 1, 1)->'posts'->0->>'id' = rival_id::text;
  ASSERT NOT (public.community_list_posts('suggestion', 'top', 1, 1)->>'has_more')::boolean;
  BEGIN
    PERFORM public.community_set_status(post_id, 'shipped');
    RAISE EXCEPTION 'Regular account changed a suggestion status';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.community_posts SET vote_count = 99 WHERE id = post_id;
    RAISE EXCEPTION 'Direct post tampering worked';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  FOR iteration IN 1..4 LOOP
    PERFORM public.community_create_post('discussion', '短讨论', '讨论内容');
  END LOOP;
  BEGIN
    PERFORM public.community_create_post('discussion', '超出的讨论', '讨论内容');
    RAISE EXCEPTION 'Posting rate limit failed';
  EXCEPTION WHEN SQLSTATE 'PT429' THEN NULL;
  END;
END;
$$;

SELECT set_config('request.jwt.claim.sub', '28228282-2222-2222-2222-222222222222', true);
DO $$
DECLARE
  post_id uuid := current_setting('community_test.post_id')::uuid;
  rival_id uuid := current_setting('community_test.rival_id')::uuid;
  reply_id uuid := current_setting('community_test.reply_id')::uuid;
BEGIN
  ASSERT NOT (public.community_get_post(post_id)->'post'->>'voted')::boolean;
  PERFORM public.community_report(post_id, reply_id, '请审核这条回复');
  PERFORM public.community_report(post_id, reply_id, '重复举报');
  BEGIN
    PERFORM public.community_report(rival_id, reply_id, 'other thread');
    RAISE EXCEPTION 'Reply report referenced a mismatched post';
  EXCEPTION WHEN SQLSTATE 'PT404' THEN NULL;
  END;
  BEGIN
    PERFORM public.community_list_reports();
    RAISE EXCEPTION 'Regular account read private reports';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

SELECT set_config('request.jwt.claim.sub', '38338383-3333-3333-3333-333333333333', true);
DO $$
DECLARE
  post_id uuid := current_setting('community_test.post_id')::uuid;
  reply_id uuid := current_setting('community_test.reply_id')::uuid;
BEGIN
  ASSERT (public.community_access()->>'operator')::boolean;
  ASSERT jsonb_array_length(public.community_list_reports()->'reports') = 1;
  PERFORM public.community_set_hidden(post_id, reply_id, true, '已核实违规');
  ASSERT public.community_get_post(post_id)->'post'->>'reply_count' = '0';
  ASSERT public.community_get_post(post_id)->'replies' = '[]'::jsonb;
  ASSERT public.community_list_reports()->'reports' = '[]'::jsonb;
  ASSERT public.community_list_reports(false)->'reports'->0->>'state' = 'resolved';
  ASSERT public.community_list_audit()->'entries'->0->>'action' = 'reply_hidden';

  PERFORM public.community_set_hidden(post_id, reply_id, false, '复审后恢复');
  ASSERT public.community_get_post(post_id)->'replies'->0->>'id' = reply_id::text;
  PERFORM public.community_set_status(post_id, 'shipped');
  ASSERT public.community_get_post(post_id)->'post'->>'status' = 'shipped';
  PERFORM public.community_set_hidden(post_id, NULL, true, '处理主帖');
  ASSERT public.community_get_post(post_id) IS NULL;
  ASSERT public.community_list_posts('suggestion', 'top')->'posts'->0->>'id' <> post_id::text;
  PERFORM public.community_set_hidden(post_id, NULL, false, '恢复主帖');
  PERFORM public.studio_set_posting_ban('28228282-2222-2222-2222-222222222222', now() + interval '1 hour', '限制发言测试');
END;
$$;

SELECT set_config('request.jwt.claim.sub', '28228282-2222-2222-2222-222222222222', true);
DO $$
BEGIN
  ASSERT public.community_get_post(current_setting('community_test.post_id')::uuid) IS NOT NULL;
  BEGIN
    PERFORM public.community_add_reply(current_setting('community_test.post_id')::uuid, '限制期间发言');
    RAISE EXCEPTION 'Banned account replied publicly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);
SET LOCAL ROLE anon;
DO $$
DECLARE
  post_id uuid := current_setting('community_test.post_id')::uuid;
BEGIN
  ASSERT public.community_get_post(post_id)->'post'->>'author_name' = '练习者甲';
  ASSERT public.community_get_post(post_id)->'post'->>'status' = 'shipped';
  ASSERT public.community_get_post(post_id)->'post'->>'vote_count' = '1';
  ASSERT NOT (public.community_get_post(post_id)->'post'->>'voted')::boolean;
  BEGIN
    PERFORM 1 FROM public.community_moderation_audit;
    RAISE EXCEPTION 'Audit rows were selectable publicly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

RESET ROLE;
DELETE FROM auth.users WHERE id = '18118181-1111-1111-1111-111111111111';
DO $$
BEGIN
  ASSERT public.community_get_post(current_setting('community_test.post_id')::uuid)->'post'->>'vote_count' = '0';
END;
$$;
ROLLBACK;
