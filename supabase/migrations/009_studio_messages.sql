-- Private messages. All access is through purpose-specific authenticated RPCs.
-- Operators can read the bounded evidence attached to an individual report.
CREATE TABLE public.studio_dm_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_low uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  user_high uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  requester_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
  blocked boolean NOT NULL DEFAULT false,
  low_read_id bigint NOT NULL DEFAULT 0,
  high_read_id bigint NOT NULL DEFAULT 0,
  low_last_sent_id bigint NOT NULL DEFAULT 0,
  high_last_sent_id bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (user_low, user_high),
  CHECK (user_low < user_high),
  CHECK (requester_id IN (user_low, user_high))
);

CREATE INDEX studio_dm_threads_low_inbox ON public.studio_dm_threads (user_low, updated_at DESC, id DESC);
CREATE INDEX studio_dm_threads_high_inbox ON public.studio_dm_threads (user_high, updated_at DESC, id DESC);
CREATE INDEX studio_dm_threads_request_rate ON public.studio_dm_threads (requester_id, created_at DESC);

CREATE TABLE public.studio_dm_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  thread_id uuid NOT NULL REFERENCES public.studio_dm_threads(id) ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000 AND body ~ '[^[:space:]]'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (thread_id, sender_id, client_id)
);

CREATE INDEX studio_dm_messages_history ON public.studio_dm_messages (thread_id, id DESC);
CREATE INDEX studio_dm_messages_send_rate ON public.studio_dm_messages (sender_id, created_at DESC);

CREATE TABLE public.studio_dm_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id bigint NOT NULL REFERENCES public.studio_dm_messages(id) ON DELETE CASCADE,
  reporter_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reported_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  evidence jsonb NOT NULL CHECK (jsonb_array_length(evidence) BETWEEN 1 AND 3),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'reviewed', 'dismissed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at timestamptz,
  UNIQUE (message_id, reporter_id)
);

CREATE INDEX studio_dm_reports_pending ON public.studio_dm_reports (created_at, id) WHERE status = 'pending';
CREATE INDEX studio_dm_reports_rate ON public.studio_dm_reports (reporter_id, created_at DESC);

CREATE TABLE public.studio_dm_report_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  report_id uuid NOT NULL REFERENCES public.studio_dm_reports(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('opened', 'reviewed', 'dismissed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.studio_dm_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.studio_dm_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.studio_dm_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.studio_dm_report_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.studio_dm_threads, public.studio_dm_messages,
  public.studio_dm_reports, public.studio_dm_report_audit FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.studio_dm_messages_id_seq, public.studio_dm_report_audit_id_seq
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.studio_dm_session()
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := auth.uid();
BEGIN
  IF actor IS NULL THEN
    RAISE EXCEPTION '请先登录' USING ERRCODE = '42501';
  END IF;
  IF NOT coalesce(public.studio_feature_enabled('messages'), false) THEN
    RAISE EXCEPTION '私信暂未开放' USING ERRCODE = '42501';
  END IF;
  RETURN actor;
END
$$;

CREATE FUNCTION public.studio_dm_operator()
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.is_studio_operator(), false) THEN
    RAISE EXCEPTION '没有私信举报审阅权限' USING ERRCODE = '42501';
  END IF;
  RETURN auth.uid();
END
$$;

-- All state-changing operations on a pair use this row lock. Specifically, the
-- recipient's decision, blocking, sending and read markers share a lock.
CREATE FUNCTION public.studio_dm_lock_thread(p_thread uuid, p_actor uuid)
RETURNS public.studio_dm_threads
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  conversation public.studio_dm_threads;
BEGIN
  SELECT * INTO conversation
  FROM public.studio_dm_threads
  WHERE id = p_thread AND p_actor IN (user_low, user_high)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION '未找到会话' USING ERRCODE = '42501';
  END IF;

  RETURN conversation;
END
$$;

CREATE FUNCTION public.studio_dm_thread_payload(p_thread public.studio_dm_threads, p_actor uuid)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', p_thread.id,
    'peer_id', peer.id,
    'display_name', coalesce(nullif(profile.display_name, ''), '社区成员'),
    'state', CASE WHEN p_thread.blocked THEN 'blocked' ELSE p_thread.status END,
    'incoming', p_thread.status = 'pending' AND p_thread.requester_id <> p_actor,
    'unread', CASE WHEN p_actor = p_thread.user_low THEN p_thread.high_last_sent_id > p_thread.low_read_id
      ELSE p_thread.low_last_sent_id > p_thread.high_read_id END,
    'peer_read_id', CASE WHEN p_actor = p_thread.user_low THEN p_thread.high_read_id ELSE p_thread.low_read_id END,
    'updated_at', p_thread.updated_at
  )
  FROM (SELECT CASE WHEN p_actor = p_thread.user_low THEN p_thread.user_high ELSE p_thread.user_low END AS id) AS peer
  LEFT JOIN public.studio_public_profiles profile ON profile.user_id = peer.id;
$$;

CREATE FUNCTION public.studio_dm_message_payload(p_message public.studio_dm_messages)
RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', p_message.id,
    'sender_id', p_message.sender_id,
    'body', p_message.body,
    'created_at', p_message.created_at
  );
$$;

CREATE FUNCTION public.studio_message_access()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION '请先登录' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'enabled', coalesce(public.studio_feature_enabled('messages'), false),
    'operator', coalesce(public.is_studio_operator(), false)
  );
END
$$;

CREATE FUNCTION public.studio_list_inbox(
  p_before_time timestamptz DEFAULT NULL,
  p_before_thread_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 40
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := public.studio_dm_session();
BEGIN
  IF (p_before_time IS NULL) <> (p_before_thread_id IS NULL) THEN
    RAISE EXCEPTION '私信列表游标无效' USING ERRCODE = '22023';
  END IF;

  RETURN (
    SELECT coalesce(jsonb_agg(public.studio_dm_thread_payload(t, actor) ORDER BY t.updated_at DESC, t.id DESC), '[]'::jsonb)
    FROM (
      SELECT *
      FROM public.studio_dm_threads
      WHERE actor IN (user_low, user_high)
        AND (p_before_time IS NULL OR (updated_at, id) < (p_before_time, p_before_thread_id))
      ORDER BY updated_at DESC, id DESC
      LIMIT greatest(1, least(coalesce(p_limit, 40), 100))
    ) AS t
  );
END
$$;

CREATE FUNCTION public.studio_message_target(p_peer uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := public.studio_dm_session();
  conversation public.studio_dm_threads;
  display text;
BEGIN
  IF p_peer IS NULL OR actor = p_peer THEN RETURN NULL; END IF;

  SELECT * INTO conversation FROM public.studio_dm_threads
  WHERE user_low = least(actor, p_peer) AND user_high = greatest(actor, p_peer);

  IF FOUND THEN
    RETURN jsonb_build_object('display_name', public.studio_dm_thread_payload(conversation, actor)->>'display_name',
      'thread', public.studio_dm_thread_payload(conversation, actor));
  END IF;

  SELECT profile.display_name INTO display
  FROM public.studio_public_profiles AS profile WHERE profile.user_id = p_peer;

  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('display_name', coalesce(nullif(display, ''), '社区成员'), 'thread', NULL);
END
$$;

CREATE FUNCTION public.studio_request_messages(p_peer uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := public.studio_dm_session();
  conversation public.studio_dm_threads;
  user_a uuid := least(actor, p_peer);
  user_b uuid := greatest(actor, p_peer);
  now_at timestamptz;
BEGIN
  PERFORM public.studio_require_posting();

  IF p_peer IS NULL OR actor = p_peer OR NOT EXISTS (
    SELECT 1 FROM public.studio_public_profiles WHERE user_id = p_peer
  ) THEN
    RAISE EXCEPTION '该账号无法接收私信邀请' USING ERRCODE = '22023';
  END IF;

  -- Serialize rate-limit checks across different recipients.
  PERFORM pg_advisory_xact_lock(hashtextextended('studio-dm-request:' || actor::text, 0));

  SELECT * INTO conversation FROM public.studio_dm_threads WHERE user_low = user_a AND user_high = user_b FOR UPDATE;
  IF NOT FOUND THEN
    now_at := clock_timestamp();
    IF (SELECT count(*) FROM public.studio_dm_threads WHERE requester_id = actor AND created_at > now_at - interval '1 hour') >= 5
      OR (SELECT count(*) FROM public.studio_dm_threads WHERE requester_id = actor AND created_at > now_at - interval '1 day') >= 20 THEN
      RAISE EXCEPTION '私信邀请过于频繁，请稍后再试';
    END IF;

    INSERT INTO public.studio_dm_threads (user_low, user_high, requester_id)
    VALUES (user_a, user_b, actor)
    ON CONFLICT (user_low, user_high) DO NOTHING
    RETURNING * INTO conversation;

    IF NOT FOUND THEN
      SELECT * INTO STRICT conversation FROM public.studio_dm_threads
      WHERE user_low = user_a AND user_high = user_b FOR UPDATE;
    END IF;
  END IF;

  IF conversation.blocked OR conversation.status = 'rejected' THEN
    RAISE EXCEPTION '此会话无法再发起邀请';
  END IF;

  RETURN conversation.id;
END
$$;

CREATE FUNCTION public.studio_respond_message_request(p_thread_id uuid, p_accept boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := public.studio_dm_session();
  conversation public.studio_dm_threads := public.studio_dm_lock_thread(p_thread_id, actor);
  decision text;
BEGIN
  IF conversation.requester_id = actor THEN
    RAISE EXCEPTION '只有邀请接收方可以回应' USING ERRCODE = '42501';
  END IF;
  IF p_accept IS NULL THEN
    RAISE EXCEPTION '请选择接受或拒绝邀请' USING ERRCODE = '22023';
  END IF;

  decision := CASE WHEN p_accept THEN 'accepted' ELSE 'rejected' END;
  IF conversation.blocked THEN RAISE EXCEPTION '此会话已停止收发'; END IF;
  IF conversation.status = decision THEN RETURN; END IF;
  IF conversation.status <> 'pending' THEN RAISE EXCEPTION '该邀请已处理'; END IF;

  IF p_accept THEN PERFORM public.studio_require_posting(); END IF;

  UPDATE public.studio_dm_threads SET status = decision, updated_at = clock_timestamp() WHERE id = p_thread_id;
END
$$;

CREATE FUNCTION public.studio_block_messages(p_thread_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := public.studio_dm_session();
  conversation public.studio_dm_threads := public.studio_dm_lock_thread(p_thread_id, actor);
BEGIN
  IF conversation.blocked THEN RETURN; END IF;
  UPDATE public.studio_dm_threads SET blocked = true, updated_at = clock_timestamp() WHERE id = p_thread_id;
END
$$;

CREATE FUNCTION public.studio_send_message(p_thread_id uuid, p_body text, p_client_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := public.studio_dm_session();
  conversation public.studio_dm_threads;
  message public.studio_dm_messages;
  body_text text := regexp_replace(p_body, '^[[:space:]]+|[[:space:]]+$', '', 'g');
BEGIN
  PERFORM public.studio_require_posting();

  IF p_client_id IS NULL OR body_text IS NULL OR char_length(body_text) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION '请输入 1 至 1000 个字符的私信' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('studio-dm-send:' || actor::text, 0));
  conversation := public.studio_dm_lock_thread(p_thread_id, actor);

  IF conversation.blocked OR conversation.status <> 'accepted' THEN
    RAISE EXCEPTION '此会话当前无法发送私信';
  END IF;

  SELECT * INTO message FROM public.studio_dm_messages
  WHERE thread_id = p_thread_id AND sender_id = actor AND client_id = p_client_id;
  IF FOUND THEN
    IF message.body <> body_text THEN
      RAISE EXCEPTION '发送凭证已用于其他私信' USING ERRCODE = '22023';
    END IF;
    RETURN public.studio_dm_message_payload(message);
  END IF;

  IF (SELECT count(*) FROM public.studio_dm_messages
    WHERE sender_id = actor AND created_at > clock_timestamp() - interval '1 minute') >= 30 THEN
    RAISE EXCEPTION '发送过于频繁，请稍后再试';
  END IF;

  INSERT INTO public.studio_dm_messages (thread_id, sender_id, client_id, body)
  VALUES (p_thread_id, actor, p_client_id, body_text)
  RETURNING * INTO message;

  UPDATE public.studio_dm_threads
  SET updated_at = message.created_at,
      low_last_sent_id = CASE WHEN actor = user_low THEN message.id ELSE low_last_sent_id END,
      high_last_sent_id = CASE WHEN actor = user_high THEN message.id ELSE high_last_sent_id END
  WHERE id = p_thread_id;

  RETURN public.studio_dm_message_payload(message);
END
$$;

CREATE FUNCTION public.studio_list_messages(
  p_thread_id uuid,
  p_before_id bigint DEFAULT NULL,
  p_after_id bigint DEFAULT NULL,
  p_limit integer DEFAULT 40
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := public.studio_dm_session();
  page_size integer := greatest(1, least(coalesce(p_limit, 40), 100));
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.studio_dm_threads WHERE id = p_thread_id AND actor IN (user_low, user_high)) THEN
    RAISE EXCEPTION '未找到会话' USING ERRCODE = '42501';
  END IF;

  IF p_before_id IS NOT NULL AND p_after_id IS NOT NULL THEN
    RAISE EXCEPTION '请选择一个私信历史游标' USING ERRCODE = '22023';
  END IF;

  IF p_after_id IS NOT NULL THEN
    RETURN (
      SELECT coalesce(jsonb_agg(public.studio_dm_message_payload(m) ORDER BY m.id), '[]'::jsonb)
      FROM (
        SELECT * FROM public.studio_dm_messages WHERE thread_id = p_thread_id AND id > p_after_id
        ORDER BY id LIMIT page_size
      ) AS m
    );
  END IF;

  RETURN (
    SELECT coalesce(jsonb_agg(public.studio_dm_message_payload(m) ORDER BY m.id), '[]'::jsonb)
    FROM (
      SELECT * FROM public.studio_dm_messages WHERE thread_id = p_thread_id AND (p_before_id IS NULL OR id < p_before_id)
      ORDER BY id DESC LIMIT page_size
    ) AS m
  );
END
$$;

CREATE FUNCTION public.studio_mark_messages_read(p_thread_id uuid, p_message_id bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := public.studio_dm_session();
  conversation public.studio_dm_threads := public.studio_dm_lock_thread(p_thread_id, actor);
BEGIN
  IF p_message_id IS NULL OR p_message_id <= 0 OR NOT EXISTS (
    SELECT 1 FROM public.studio_dm_messages WHERE thread_id = p_thread_id AND id = p_message_id
  ) THEN
    RAISE EXCEPTION '私信已读位置无效' USING ERRCODE = '22023';
  END IF;

  IF actor = conversation.user_low AND p_message_id > conversation.low_read_id THEN
    UPDATE public.studio_dm_threads SET low_read_id = p_message_id WHERE id = p_thread_id;
  ELSIF actor = conversation.user_high AND p_message_id > conversation.high_read_id THEN
    UPDATE public.studio_dm_threads SET high_read_id = p_message_id WHERE id = p_thread_id;
  END IF;
END
$$;

CREATE FUNCTION public.studio_report_message(p_message_id bigint, p_reason text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := public.studio_dm_session();
  selected_message public.studio_dm_messages;
  reason_text text := regexp_replace(p_reason, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  report_id uuid;
  snapshot jsonb;
BEGIN
  IF reason_text IS NULL OR char_length(reason_text) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION '请输入 1 至 500 个字符的举报理由' USING ERRCODE = '22023';
  END IF;

  SELECT message.* INTO selected_message
  FROM public.studio_dm_messages AS message
  JOIN public.studio_dm_threads AS thread ON thread.id = message.thread_id
  WHERE message.id = p_message_id AND actor IN (thread.user_low, thread.user_high)
    AND message.sender_id <> actor;

  IF NOT FOUND THEN RAISE EXCEPTION '该私信无法举报' USING ERRCODE = '42501'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('studio-dm-report:' || actor::text, 0));
  SELECT id INTO report_id FROM public.studio_dm_reports WHERE message_id = p_message_id AND reporter_id = actor;
  IF FOUND THEN RETURN report_id; END IF;

  IF (SELECT count(*) FROM public.studio_dm_reports
    WHERE reporter_id = actor AND created_at > clock_timestamp() - interval '1 day') >= 10 THEN
    RAISE EXCEPTION '举报过于频繁，请稍后再试';
  END IF;

  SELECT jsonb_agg(jsonb_build_object(
    'id', evidence.id,
    'sender_id', evidence.sender_id,
    'created_at', evidence.created_at,
    'selected', evidence.id = p_message_id,
    'body', CASE WHEN evidence.id = p_message_id THEN evidence.body ELSE left(evidence.body, 320) END,
    'truncated', evidence.id <> p_message_id AND char_length(evidence.body) > 320
  ) ORDER BY evidence.id)
  INTO snapshot
  FROM (
    SELECT * FROM public.studio_dm_messages
    WHERE thread_id = selected_message.thread_id AND id <= p_message_id
    ORDER BY id DESC LIMIT 3
  ) AS evidence;

  INSERT INTO public.studio_dm_reports (message_id, reporter_id, reported_user_id, reason, evidence)
  VALUES (p_message_id, actor, selected_message.sender_id, reason_text, snapshot)
  RETURNING id INTO report_id;

  RETURN report_id;
END
$$;

CREATE FUNCTION public.studio_message_report_queue(p_limit integer DEFAULT 50)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM public.studio_dm_operator();
  RETURN (
    SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.created_at, r.id), '[]'::jsonb)
    FROM (
      SELECT id, message_id, reporter_id, reported_user_id, reason, status, created_at
      FROM public.studio_dm_reports WHERE status = 'pending'
      ORDER BY created_at, id
      LIMIT greatest(1, least(coalesce(p_limit, 50), 100))
    ) AS r
  );
END
$$;

CREATE FUNCTION public.studio_review_message_report(p_report_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := public.studio_dm_operator();
  report public.studio_dm_reports;
BEGIN
  SELECT * INTO report FROM public.studio_dm_reports WHERE id = p_report_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION '未找到举报记录' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.studio_dm_report_audit (report_id, actor_id, action) VALUES (p_report_id, actor, 'opened');

  RETURN to_jsonb(report);
END
$$;

CREATE FUNCTION public.studio_resolve_message_report(p_report_id uuid, p_resolution text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := public.studio_dm_operator();
BEGIN
  IF p_resolution IS NULL OR p_resolution NOT IN ('reviewed', 'dismissed') THEN
    RAISE EXCEPTION '请选择举报处理结果' USING ERRCODE = '22023';
  END IF;

  UPDATE public.studio_dm_reports SET status = p_resolution, resolved_at = clock_timestamp()
  WHERE id = p_report_id AND status = 'pending';

  IF FOUND THEN
    INSERT INTO public.studio_dm_report_audit (report_id, actor_id, action) VALUES (p_report_id, actor, p_resolution);
  ELSIF NOT EXISTS (SELECT 1 FROM public.studio_dm_reports WHERE id = p_report_id AND status = p_resolution) THEN
    RAISE EXCEPTION '该举报不存在或已处理';
  END IF;
END
$$;

REVOKE ALL ON FUNCTION public.studio_dm_session(), public.studio_dm_operator(),
  public.studio_dm_lock_thread(uuid, uuid), public.studio_dm_thread_payload(public.studio_dm_threads, uuid),
  public.studio_dm_message_payload(public.studio_dm_messages)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.studio_message_access(), public.studio_list_inbox(timestamptz, uuid, integer),
  public.studio_message_target(uuid), public.studio_request_messages(uuid),
  public.studio_respond_message_request(uuid, boolean), public.studio_block_messages(uuid),
  public.studio_send_message(uuid, text, uuid), public.studio_list_messages(uuid, bigint, bigint, integer),
  public.studio_mark_messages_read(uuid, bigint), public.studio_report_message(bigint, text),
  public.studio_message_report_queue(integer), public.studio_review_message_report(uuid),
  public.studio_resolve_message_report(uuid, text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.studio_message_access(), public.studio_list_inbox(timestamptz, uuid, integer),
  public.studio_message_target(uuid), public.studio_request_messages(uuid),
  public.studio_respond_message_request(uuid, boolean), public.studio_block_messages(uuid),
  public.studio_send_message(uuid, text, uuid), public.studio_list_messages(uuid, bigint, bigint, integer),
  public.studio_mark_messages_read(uuid, bigint), public.studio_report_message(bigint, text),
  public.studio_message_report_queue(integer), public.studio_review_message_report(uuid),
  public.studio_resolve_message_report(uuid, text)
TO authenticated;
