BEGIN;

CREATE FUNCTION public.community_lesson_kind(p_path text)
RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT
SET search_path = ''
AS $$
DECLARE
  route text := split_part(p_path, '?', 1);
  kind text;
  pair text;
  field text;
  value text;
  seen text[] := array[]::text[];
BEGIN
  IF char_length(p_path) > 350 OR p_path COLLATE "C" ~ '[^A-Za-z0-9_./?=&-]' THEN RETURN NULL; END IF;
  IF p_path = '/ielts/reading-538' THEN RETURN 'ielts_reading'; END IF;
  IF p_path = '/ielts/listening' THEN RETURN 'ielts_listening'; END IF;

  IF route COLLATE "C" ~ '^/card/[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$' THEN kind := 'card';
  ELSIF route COLLATE "C" ~ '^/nce/shadowing/[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$' THEN kind := 'shadowing';
  ELSE RETURN NULL;
  END IF;
  IF p_path = route THEN RETURN kind; END IF;
  IF split_part(p_path, '?', 2) = '' OR length(p_path) - length(replace(p_path, '?', '')) <> 1 THEN RETURN NULL; END IF;

  FOREACH pair IN ARRAY string_to_array(split_part(p_path, '?', 2), '&') LOOP
    field := split_part(pair, '=', 1);
    value := split_part(pair, '=', 2);
    IF length(pair) - length(replace(pair, '=', '')) <> 1 OR field = ANY(seen) THEN RETURN NULL; END IF;
    IF (kind = 'card' AND field = 'targetCardId') OR (kind = 'shadowing' AND field = 'targetId') THEN
      IF value COLLATE "C" !~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$' THEN RETURN NULL; END IF;
    ELSIF (kind = 'card' AND field = 'index') OR (kind = 'shadowing' AND field IN ('start', 'end')) THEN
      IF value COLLATE "C" !~ '^[0-9]{1,6}$' THEN RETURN NULL; END IF;
    ELSIF kind = 'shadowing' AND field = 'mode' THEN
      IF value NOT IN ('visible', 'hidden') THEN RETURN NULL; END IF;
    ELSE RETURN NULL;
    END IF;
    seen := array_append(seen, field);
  END LOOP;

  RETURN kind;
END;
$$;

CREATE TABLE public.community_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('discussion', 'suggestion')),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  lesson_path text CHECK (lesson_path IS NULL OR public.community_lesson_kind(lesson_path) IS NOT NULL),
  status text,
  vote_count integer NOT NULL DEFAULT 0 CHECK (vote_count >= 0),
  reply_count integer NOT NULL DEFAULT 0 CHECK (reply_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  hidden_at timestamptz,
  CHECK ((kind = 'discussion' AND status IS NULL) OR
         (kind = 'suggestion' AND status IS NOT NULL AND status IN ('pending', 'in_progress', 'shipped')))
);

CREATE INDEX community_posts_latest_idx ON public.community_posts (kind, created_at DESC, id DESC) WHERE hidden_at IS NULL;
CREATE INDEX community_posts_rank_idx ON public.community_posts (kind, vote_count DESC, created_at DESC, id DESC) WHERE hidden_at IS NULL;

CREATE TABLE public.community_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES public.community_posts(id) ON DELETE CASCADE,
  author_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  hidden_at timestamptz
);

CREATE INDEX community_replies_post_idx ON public.community_replies (post_id, created_at, id);

CREATE TABLE public.community_votes (
  post_id uuid NOT NULL REFERENCES public.community_posts(id) ON DELETE CASCADE,
  voter_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, voter_id)
);

CREATE INDEX community_votes_voter_idx ON public.community_votes (voter_id);

-- Maintain the stored ranking and handle cascaded vote deletion when a user is deleted.
CREATE FUNCTION public.community_sync_vote_count()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE public.community_posts SET vote_count = vote_count + 1 WHERE id = NEW.post_id;
  ELSE
    UPDATE public.community_posts SET vote_count = vote_count - 1 WHERE id = OLD.post_id;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER community_vote_count_after_change
AFTER INSERT OR DELETE ON public.community_votes
FOR EACH ROW EXECUTE FUNCTION public.community_sync_vote_count();

CREATE TABLE public.community_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES public.community_posts(id) ON DELETE CASCADE,
  reply_id uuid REFERENCES public.community_replies(id) ON DELETE CASCADE,
  reporter_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'resolved', 'dismissed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX community_report_post_once ON public.community_reports (post_id, reporter_id) WHERE reply_id IS NULL AND state = 'open';
CREATE UNIQUE INDEX community_report_reply_once ON public.community_reports (reply_id, reporter_id) WHERE reply_id IS NOT NULL AND state = 'open';
CREATE INDEX community_reports_state_idx ON public.community_reports (state, created_at DESC, id DESC);

CREATE TABLE public.community_moderation_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid NOT NULL,
  post_id uuid NOT NULL,
  reply_id uuid,
  report_id uuid,
  action text NOT NULL CHECK (action IN ('post_hidden', 'post_restored', 'reply_hidden', 'reply_restored', 'report_dismissed', 'suggestion_status')),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  previous_status text,
  new_status text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.community_rate_limits (
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  action text NOT NULL,
  window_start timestamptz NOT NULL,
  action_count integer NOT NULL CHECK (action_count > 0),
  PRIMARY KEY (actor_id, action)
);

-- All application reads and writes go through narrowly scoped functions.
ALTER TABLE public.community_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_moderation_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.community_posts, public.community_replies, public.community_votes,
  public.community_reports, public.community_moderation_audit, public.community_rate_limits
FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.community_require_enabled()
RETURNS void
LANGUAGE plpgsql STABLE
SET search_path = ''
AS $$
BEGIN
  IF NOT public.studio_feature_enabled('community') THEN
    RAISE EXCEPTION USING ERRCODE = 'PT404', MESSAGE = 'community_disabled';
  END IF;
END;
$$;

CREATE FUNCTION public.community_require_operator()
RETURNS uuid
LANGUAGE plpgsql STABLE
SET search_path = ''
AS $$
BEGIN
  PERFORM public.community_require_enabled();
  IF auth.uid() IS NULL OR NOT public.is_studio_operator() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'community_forbidden';
  END IF;
  RETURN auth.uid();
END;
$$;

CREATE FUNCTION public.community_rate_limit(p_actor uuid, p_action text, p_max integer, p_window interval)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  stamp timestamptz := clock_timestamp();
BEGIN
  INSERT INTO public.community_rate_limits AS limits (actor_id, action, window_start, action_count)
  VALUES (p_actor, p_action, stamp, 1)
  ON CONFLICT (actor_id, action) DO UPDATE
  SET window_start = CASE WHEN limits.window_start + p_window <= stamp THEN stamp ELSE limits.window_start END,
      action_count = CASE WHEN limits.window_start + p_window <= stamp THEN 1 ELSE limits.action_count + 1 END
  WHERE limits.window_start + p_window <= stamp OR limits.action_count < p_max;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'PT429', MESSAGE = 'community_rate_limit';
  END IF;
END;
$$;

CREATE FUNCTION public.community_post_data(p_post public.community_posts)
RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', p_post.id, 'author_id', p_post.author_id,
    'author_name', coalesce(
      (SELECT profile.display_name FROM public.studio_public_profiles profile WHERE profile.user_id = p_post.author_id),
      '学习者'
    ),
    'kind', p_post.kind, 'title', p_post.title, 'body', p_post.body,
    'lesson_path', p_post.lesson_path, 'status', p_post.status, 'created_at', p_post.created_at,
    'vote_count', p_post.vote_count, 'reply_count', p_post.reply_count,
    'voted', EXISTS (
      SELECT 1 FROM public.community_votes vote WHERE vote.post_id = p_post.id AND vote.voter_id = auth.uid()
    )
  );
$$;

CREATE FUNCTION public.community_access()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'enabled', public.studio_feature_enabled('community'),
    'operator', coalesce(public.is_studio_operator(), false),
    'messages', public.studio_feature_enabled('messages'),
    'market', public.studio_feature_enabled('market')
  );
$$;

CREATE FUNCTION public.community_list_posts(p_kind text, p_order text DEFAULT 'new', p_offset integer DEFAULT 0, p_limit integer DEFAULT 15)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  page_size integer := greatest(1, least(coalesce(p_limit, 15), 30));
  payload jsonb;
BEGIN
  PERFORM public.community_require_enabled();
  IF p_kind IS NULL OR p_kind NOT IN ('discussion', 'suggestion') OR p_order IS NULL OR p_order NOT IN ('new', 'top') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'community_invalid_input';
  END IF;

  SELECT jsonb_build_object(
    'posts', coalesce(jsonb_agg(item ORDER BY rank, created_at DESC, id DESC) FILTER (WHERE position <= page_size), '[]'::jsonb),
    'has_more', count(*) > page_size
  )
  INTO payload
  FROM (
    SELECT public.community_post_data(post) AS item, post.id, post.created_at,
      CASE WHEN p_order = 'top' THEN -post.vote_count ELSE 0 END AS rank,
      row_number() OVER (ORDER BY CASE WHEN p_order = 'top' THEN post.vote_count END DESC, post.created_at DESC, post.id DESC) AS position
    FROM (
      SELECT source.* FROM public.community_posts source
      WHERE source.hidden_at IS NULL AND source.kind = p_kind
      ORDER BY CASE WHEN p_order = 'top' THEN source.vote_count END DESC, source.created_at DESC, source.id DESC
      OFFSET greatest(coalesce(p_offset, 0), 0) LIMIT (page_size + 1)
    ) post
  ) page;
  RETURN payload;
END;
$$;

CREATE FUNCTION public.community_get_post(p_post_id uuid, p_offset integer DEFAULT 0, p_limit integer DEFAULT 20)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  post public.community_posts%ROWTYPE;
  page_size integer := greatest(1, least(coalesce(p_limit, 20), 40));
  payload jsonb;
BEGIN
  PERFORM public.community_require_enabled();
  SELECT source.* INTO post FROM public.community_posts source
  WHERE source.id = p_post_id AND source.hidden_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT jsonb_build_object(
    'post', public.community_post_data(post),
    'replies', coalesce(jsonb_agg(item ORDER BY created_at, id) FILTER (WHERE position <= page_size), '[]'::jsonb),
    'has_more', count(*) > page_size
  )
  INTO payload
  FROM (
    SELECT jsonb_build_object(
      'id', reply.id, 'body', reply.body, 'author_id', reply.author_id,
      'author_name', coalesce(profile.display_name, '学习者'), 'created_at', reply.created_at
    ) AS item, reply.created_at, reply.id, row_number() OVER (ORDER BY reply.created_at, reply.id) AS position
    FROM (
      SELECT source.* FROM public.community_replies source
      WHERE source.post_id = p_post_id AND source.hidden_at IS NULL
      ORDER BY source.created_at, source.id
      OFFSET greatest(coalesce(p_offset, 0), 0) LIMIT (page_size + 1)
    ) reply
    LEFT JOIN public.studio_public_profiles profile ON profile.user_id = reply.author_id
  ) page;
  RETURN payload;
END;
$$;

CREATE FUNCTION public.community_create_post(p_kind text, p_title text, p_body text, p_lesson_path text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor uuid := auth.uid();
  title text := regexp_replace(p_title, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  body text := regexp_replace(p_body, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  post_id uuid;
BEGIN
  PERFORM public.community_require_enabled();
  PERFORM public.studio_require_posting();
  IF p_kind IS NULL OR p_kind NOT IN ('discussion', 'suggestion') OR title IS NULL OR char_length(title) NOT BETWEEN 1 AND 100
    OR body IS NULL OR char_length(body) NOT BETWEEN 1 AND 4000
    OR (p_lesson_path IS NOT NULL AND public.community_lesson_kind(p_lesson_path) IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'community_invalid_input';
  END IF;

  PERFORM public.community_rate_limit(actor, 'post', 6, interval '10 minutes');
  INSERT INTO public.community_posts (author_id, kind, title, body, lesson_path, status)
  VALUES (actor, p_kind, title, body, p_lesson_path, CASE WHEN p_kind = 'suggestion' THEN 'pending' END)
  RETURNING id INTO post_id;
  RETURN post_id;
END;
$$;

CREATE FUNCTION public.community_add_reply(p_post_id uuid, p_body text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor uuid := auth.uid();
  body text := regexp_replace(p_body, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  reply_id uuid;
BEGIN
  PERFORM public.community_require_enabled();
  PERFORM public.studio_require_posting();
  IF body IS NULL OR char_length(body) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'community_invalid_input';
  END IF;
  PERFORM 1 FROM public.community_posts WHERE id = p_post_id AND hidden_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'PT404', MESSAGE = 'community_not_found'; END IF;
  PERFORM public.community_rate_limit(actor, 'reply', 20, interval '5 minutes');

  INSERT INTO public.community_replies (post_id, author_id, body) VALUES (p_post_id, actor, body) RETURNING id INTO reply_id;
  UPDATE public.community_posts SET reply_count = reply_count + 1 WHERE id = p_post_id;
  RETURN reply_id;
END;
$$;

CREATE FUNCTION public.community_set_vote(p_post_id uuid, p_voted boolean)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor uuid := auth.uid();
  score integer;
  already_voted boolean;
BEGIN
  PERFORM public.community_require_enabled();
  PERFORM public.studio_require_posting();
  IF p_voted IS NULL THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'community_invalid_input'; END IF;
  SELECT vote_count INTO score FROM public.community_posts WHERE id = p_post_id AND hidden_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'PT404', MESSAGE = 'community_not_found'; END IF;

  SELECT EXISTS (SELECT 1 FROM public.community_votes WHERE post_id = p_post_id AND voter_id = actor) INTO already_voted;
  IF already_voted <> p_voted THEN
    PERFORM public.community_rate_limit(actor, 'vote', 60, interval '5 minutes');
    IF p_voted THEN
      INSERT INTO public.community_votes (post_id, voter_id) VALUES (p_post_id, actor);
    ELSE
      DELETE FROM public.community_votes WHERE post_id = p_post_id AND voter_id = actor;
    END IF;
    SELECT vote_count INTO score FROM public.community_posts WHERE id = p_post_id;
  END IF;

  RETURN jsonb_build_object('voted', p_voted, 'vote_count', score);
END;
$$;

CREATE FUNCTION public.community_report(p_post_id uuid, p_reply_id uuid, p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor uuid := auth.uid();
  reason text := regexp_replace(p_reason, '^[[:space:]]+|[[:space:]]+$', '', 'g');
BEGIN
  PERFORM public.community_require_enabled();
  PERFORM public.studio_require_posting();
  IF reason IS NULL OR char_length(reason) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'community_invalid_input';
  END IF;

  PERFORM 1 FROM public.community_posts WHERE id = p_post_id AND hidden_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'PT404', MESSAGE = 'community_not_found'; END IF;
  IF p_reply_id IS NOT NULL THEN
    PERFORM 1 FROM public.community_replies WHERE id = p_reply_id AND post_id = p_post_id AND hidden_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'PT404', MESSAGE = 'community_not_found'; END IF;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.community_reports report WHERE report.reporter_id = actor AND report.post_id = p_post_id
      AND report.reply_id IS NOT DISTINCT FROM p_reply_id AND report.state = 'open'
  ) THEN RETURN;
  END IF;

  PERFORM public.community_rate_limit(actor, 'report', 10, interval '1 hour');
  INSERT INTO public.community_reports (post_id, reply_id, reporter_id, reason) VALUES (p_post_id, p_reply_id, actor, reason);
END;
$$;

CREATE FUNCTION public.community_set_status(p_post_id uuid, p_status text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor uuid := public.community_require_operator();
  prior_status text;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('pending', 'in_progress', 'shipped') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'community_invalid_input';
  END IF;
  SELECT status INTO prior_status FROM public.community_posts
  WHERE id = p_post_id AND kind = 'suggestion' AND hidden_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'PT404', MESSAGE = 'community_not_found'; END IF;
  IF prior_status = p_status THEN RETURN; END IF;

  UPDATE public.community_posts SET status = p_status WHERE id = p_post_id;
  INSERT INTO public.community_moderation_audit (actor_id, post_id, action, reason, previous_status, new_status)
  VALUES (actor, p_post_id, 'suggestion_status', 'suggestion_status', prior_status, p_status);
END;
$$;

CREATE FUNCTION public.community_set_hidden(p_post_id uuid, p_reply_id uuid, p_hidden boolean, p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor uuid := public.community_require_operator();
  reason text := regexp_replace(p_reason, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  target_hidden timestamptz;
  action text;
BEGIN
  IF p_hidden IS NULL OR reason IS NULL OR char_length(reason) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'community_invalid_input';
  END IF;
  SELECT hidden_at INTO target_hidden FROM public.community_posts WHERE id = p_post_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'PT404', MESSAGE = 'community_not_found'; END IF;
  IF p_reply_id IS NOT NULL THEN
    SELECT hidden_at INTO target_hidden FROM public.community_replies WHERE id = p_reply_id AND post_id = p_post_id;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'PT404', MESSAGE = 'community_not_found'; END IF;
  END IF;

  IF (target_hidden IS NOT NULL) = p_hidden THEN RETURN; END IF;
  IF p_reply_id IS NULL THEN
    UPDATE public.community_posts SET hidden_at = CASE WHEN p_hidden THEN now() END WHERE id = p_post_id;
    action := CASE WHEN p_hidden THEN 'post_hidden' ELSE 'post_restored' END;
  ELSE
    UPDATE public.community_replies SET hidden_at = CASE WHEN p_hidden THEN now() END WHERE id = p_reply_id;
    UPDATE public.community_posts SET reply_count = reply_count + CASE WHEN p_hidden THEN -1 ELSE 1 END WHERE id = p_post_id;
    action := CASE WHEN p_hidden THEN 'reply_hidden' ELSE 'reply_restored' END;
  END IF;
  IF p_hidden THEN
    UPDATE public.community_reports report SET state = 'resolved'
    WHERE report.post_id = p_post_id AND (p_reply_id IS NULL OR report.reply_id = p_reply_id) AND state = 'open';
  END IF;
  INSERT INTO public.community_moderation_audit (actor_id, post_id, reply_id, action, reason)
  VALUES (actor, p_post_id, p_reply_id, action, reason);
END;
$$;

CREATE FUNCTION public.community_dismiss_report(p_report_id uuid, p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  actor uuid := public.community_require_operator();
  reason text := regexp_replace(p_reason, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  report public.community_reports%ROWTYPE;
BEGIN
  IF reason IS NULL OR char_length(reason) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'community_invalid_input';
  END IF;
  UPDATE public.community_reports SET state = 'dismissed' WHERE id = p_report_id AND state = 'open'
  RETURNING * INTO report;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = 'PT404', MESSAGE = 'community_not_found'; END IF;

  INSERT INTO public.community_moderation_audit (actor_id, post_id, reply_id, report_id, action, reason)
  VALUES (actor, report.post_id, report.reply_id, report.id, 'report_dismissed', reason);
END;
$$;

CREATE FUNCTION public.community_list_reports(p_open_only boolean DEFAULT true, p_offset integer DEFAULT 0, p_limit integer DEFAULT 15)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  page_size integer := greatest(1, least(coalesce(p_limit, 15), 30));
  payload jsonb;
BEGIN
  PERFORM public.community_require_operator();
  SELECT jsonb_build_object(
    'reports', coalesce(jsonb_agg(item ORDER BY created_at DESC, id DESC) FILTER (WHERE position <= page_size), '[]'::jsonb),
    'has_more', count(*) > page_size
  )
  INTO payload
  FROM (
    SELECT jsonb_build_object(
      'id', report.id, 'post_id', report.post_id, 'reply_id', report.reply_id,
      'reason', report.reason, 'state', report.state, 'created_at', report.created_at,
      'title', post.title, 'body', coalesce(reply.body, post.body),
      'author_id', CASE WHEN report.reply_id IS NULL THEN post.author_id ELSE reply.author_id END,
      'hidden', CASE WHEN report.reply_id IS NULL THEN post.hidden_at IS NOT NULL ELSE reply.hidden_at IS NOT NULL END,
      'post_hidden', post.hidden_at IS NOT NULL
    ) AS item, report.created_at, report.id,
      row_number() OVER (ORDER BY report.created_at DESC, report.id DESC) AS position
    FROM (
      SELECT source.* FROM public.community_reports source
      WHERE NOT coalesce(p_open_only, true) OR source.state = 'open'
      ORDER BY source.created_at DESC, source.id DESC
      OFFSET greatest(coalesce(p_offset, 0), 0) LIMIT (page_size + 1)
    ) report
    JOIN public.community_posts post ON post.id = report.post_id
    LEFT JOIN public.community_replies reply ON reply.id = report.reply_id
  ) page;
  RETURN payload;
END;
$$;

CREATE FUNCTION public.community_list_audit(p_offset integer DEFAULT 0, p_limit integer DEFAULT 15)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  page_size integer := greatest(1, least(coalesce(p_limit, 15), 30));
  payload jsonb;
BEGIN
  PERFORM public.community_require_operator();
  SELECT jsonb_build_object(
    'entries', coalesce(jsonb_agg(to_jsonb(entry) - 'position' ORDER BY entry.id DESC) FILTER (WHERE entry.position <= page_size), '[]'::jsonb),
    'has_more', count(*) > page_size
  )
  INTO payload
  FROM (
    SELECT audit.*, row_number() OVER (ORDER BY audit.id DESC) AS position,
      CASE WHEN audit.reply_id IS NULL THEN post.hidden_at IS NOT NULL ELSE reply.hidden_at IS NOT NULL END AS target_hidden
    FROM (
      SELECT source.* FROM public.community_moderation_audit source
      ORDER BY source.id DESC OFFSET greatest(coalesce(p_offset, 0), 0) LIMIT (page_size + 1)
    ) audit
    LEFT JOIN public.community_posts post ON post.id = audit.post_id
    LEFT JOIN public.community_replies reply ON reply.id = audit.reply_id
  ) entry;
  RETURN payload;
END;
$$;

REVOKE ALL ON FUNCTION public.community_lesson_kind(text), public.community_sync_vote_count(),
  public.community_require_enabled(), public.community_require_operator(), public.community_rate_limit(uuid, text, integer, interval),
  public.community_post_data(public.community_posts)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.community_access(), public.community_list_posts(text, text, integer, integer),
  public.community_get_post(uuid, integer, integer), public.community_create_post(text, text, text, text), public.community_add_reply(uuid, text),
  public.community_set_vote(uuid, boolean), public.community_report(uuid, uuid, text), public.community_set_status(uuid, text),
  public.community_set_hidden(uuid, uuid, boolean, text), public.community_dismiss_report(uuid, text),
  public.community_list_reports(boolean, integer, integer), public.community_list_audit(integer, integer)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.community_access(), public.community_list_posts(text, text, integer, integer),
  public.community_get_post(uuid, integer, integer)
TO anon, authenticated;

GRANT EXECUTE ON FUNCTION public.community_create_post(text, text, text, text), public.community_add_reply(uuid, text),
  public.community_set_vote(uuid, boolean), public.community_report(uuid, uuid, text), public.community_set_status(uuid, text),
  public.community_set_hidden(uuid, uuid, boolean, text), public.community_dismiss_report(uuid, text),
  public.community_list_reports(boolean, integer, integer), public.community_list_audit(integer, integer)
TO authenticated;

COMMIT;
