begin;

create table public.studio_flags (
  key text primary key check (key in ('community', 'messages', 'market', 'cash')),
  enabled boolean not null default false
);
insert into public.studio_flags (key) values ('community'), ('messages'), ('market'), ('cash');
alter table public.studio_flags enable row level security;
revoke all on public.studio_flags from anon, authenticated;
grant select on public.studio_flags to anon, authenticated;
create policy studio_flags_read on public.studio_flags for select to anon, authenticated using (true);

create table public.studio_operators (user_id uuid primary key references auth.users(id) on delete cascade);
alter table public.studio_operators enable row level security;
revoke all on public.studio_operators from anon, authenticated;
grant select on public.studio_operators to service_role;

create table public.studio_public_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 30)
);
alter table public.studio_public_profiles enable row level security;
revoke all on public.studio_public_profiles from anon, authenticated;
grant select on public.studio_public_profiles to authenticated;
create policy studio_public_profile_own_read on public.studio_public_profiles
  for select to authenticated using (user_id = auth.uid());

create table public.studio_posting_bans (
  user_id uuid primary key references auth.users(id) on delete cascade,
  banned_until timestamptz not null,
  reason text not null
);
create table public.studio_access_audit (
  id bigint generated always as identity primary key,
  operator_id uuid not null,
  subject_id uuid not null,
  action text not null check (action in ('ban', 'unban')),
  reason text not null,
  created_at timestamptz not null default now()
);
alter table public.studio_posting_bans enable row level security;
alter table public.studio_access_audit enable row level security;
revoke all on public.studio_posting_bans, public.studio_access_audit from anon, authenticated;

create function public.studio_feature_enabled(p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select enabled from public.studio_flags where key = p_key), false)
$$;

create function public.is_studio_operator() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.studio_operators where user_id = auth.uid())
$$;

create function public.studio_require_posting() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception '请先登录' using errcode = '42501'; end if;
  if exists (select 1 from public.studio_posting_bans where user_id = auth.uid() and banned_until > now()) then
    raise exception '此账号暂时无法发言' using errcode = '42501';
  end if;
end
$$;

create function public.studio_set_display_name(p_display_name text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := btrim(p_display_name);
begin
  perform public.studio_require_posting();
  if v_name is null or char_length(v_name) not between 1 and 30 or v_name ~ '[[:cntrl:]@]' then
    raise exception '请输入 1 到 30 个字符的公开昵称。';
  end if;
  insert into public.studio_public_profiles (user_id, display_name)
    values (auth.uid(), v_name)
    on conflict (user_id) do update set display_name = excluded.display_name;
  return v_name;
end
$$;

create function public.studio_set_posting_ban(p_user_id uuid, p_banned_until timestamptz, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_studio_operator() then raise exception '无管理权限' using errcode = '42501'; end if;
  if p_user_id = auth.uid() or p_reason is null or char_length(btrim(p_reason)) not between 1 and 400 then
    raise exception '请选择其他账号并填写处理原因。';
  end if;
  if p_banned_until is null then
    delete from public.studio_posting_bans where user_id = p_user_id;
  else
    if p_banned_until <= now() then raise exception '限制期限须晚于现在。'; end if;
    insert into public.studio_posting_bans (user_id, banned_until, reason) values (p_user_id, p_banned_until, btrim(p_reason))
      on conflict (user_id) do update set banned_until = excluded.banned_until, reason = excluded.reason;
  end if;
  insert into public.studio_access_audit (operator_id, subject_id, action, reason)
  values (auth.uid(), p_user_id, case when p_banned_until is null then 'unban' else 'ban' end, btrim(p_reason));
end
$$;

revoke all on function public.studio_feature_enabled(text), public.is_studio_operator(), public.studio_require_posting(),
  public.studio_set_display_name(text), public.studio_set_posting_ban(uuid, timestamptz, text) from public, anon, authenticated;
grant execute on function public.studio_feature_enabled(text) to anon, authenticated, service_role;
grant execute on function public.is_studio_operator() to anon, authenticated;
grant execute on function public.studio_set_display_name(text), public.studio_set_posting_ban(uuid, timestamptz, text) to authenticated;

commit;
