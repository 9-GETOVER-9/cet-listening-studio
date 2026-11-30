-- Studio product catalog, check-in points, and access to private PDFs.
create table public.studio_products (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  description text not null default '' check (char_length(description) <= 4000),
  preview_text text not null default '' check (char_length(preview_text) <= 6000),
  pdf_key text check (pdf_key ~ '^materials/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]pdf$'),
  status text not null default 'draft' check (status in ('draft', 'published', 'unpublished')),
  price_points integer check (price_points > 0),
  price_cents integer check (price_cents > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'published' or (
    pdf_key is not null and btrim(preview_text) <> '' and (price_points is not null or price_cents is not null)
  ))
);

create table public.studio_entitlements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  product_id uuid not null references public.studio_products(id) on delete restrict,
  source text not null check (source in ('cash', 'points')),
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, product_id)
);

create table public.studio_point_wallets (
  user_id uuid primary key references auth.users(id) on delete cascade,
  balance integer not null default 0 check (balance >= 0)
);

create table public.studio_point_ledger (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null,
  delta integer not null,
  claim_date date,
  product_id uuid references public.studio_products(id) on delete restrict,
  created_at timestamptz not null default now(),
  check (
    (kind = 'daily_check_in' and delta = 1 and claim_date is not null and product_id is null)
    or (kind = 'product_redemption' and delta < 0 and claim_date is null and product_id is not null)
  ),
  unique (user_id, claim_date)
);
create index studio_point_ledger_owner_idx on public.studio_point_ledger (user_id, created_at desc, id desc);

alter table public.studio_products enable row level security;
alter table public.studio_entitlements enable row level security;
alter table public.studio_point_wallets enable row level security;
alter table public.studio_point_ledger enable row level security;
revoke all on public.studio_products, public.studio_entitlements, public.studio_point_wallets, public.studio_point_ledger
  from public, anon, authenticated;
revoke all on sequence public.studio_point_ledger_id_seq from public, anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('studio-materials', 'studio-materials', false, 26214400, array['application/pdf'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy studio_materials_isolated on storage.objects as restrictive for all to anon, authenticated
  using (bucket_id <> 'studio-materials')
  with check (bucket_id <> 'studio-materials' or public.is_studio_operator());

create policy studio_operators_upload_pdf on storage.objects for insert to authenticated
with check (
  bucket_id = 'studio-materials'
  and name ~ '^materials/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]pdf$'
  and public.is_studio_operator()
);

create function public.studio_claim_daily_point()
returns table (claimed boolean, balance integer, claim_date date)
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_today date := (statement_timestamp() at time zone 'Asia/Shanghai')::date;
  v_claimed boolean;
  v_balance integer;
begin
  if v_owner is null then
    raise exception '请先登录' using errcode = '42501';
  end if;
  if not public.studio_feature_enabled('market') then raise exception '积分商城暂未开放'; end if;

  insert into public.studio_point_wallets (user_id) values (v_owner)
  on conflict on constraint studio_point_wallets_pkey do nothing;

  select wallet.balance into v_balance from public.studio_point_wallets wallet
  where wallet.user_id = v_owner
  for update;

  insert into public.studio_point_ledger (user_id, kind, delta, claim_date)
  values (v_owner, 'daily_check_in', 1, v_today)
  on conflict on constraint studio_point_ledger_user_id_claim_date_key do nothing;
  v_claimed := found;

  if v_claimed then
    update public.studio_point_wallets wallet set balance = wallet.balance + 1
    where wallet.user_id = v_owner
    returning wallet.balance into v_balance;
  end if;

  return query select v_claimed, v_balance, v_today;
end $$;

create function public.studio_get_market_catalog()
returns jsonb
language sql stable security definer set search_path = '' as $$
  with feature as (select coalesce(public.studio_feature_enabled('market'), false) as enabled)
  select jsonb_build_object(
    'enabled', feature.enabled,
    'cash_enabled', feature.enabled and coalesce(public.studio_feature_enabled('cash'), false),
    'products', case when feature.enabled then coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', product.id,
        'title', product.title,
        'description', product.description,
        'preview_text', product.preview_text,
        'price_points', product.price_points,
        'price_cents', product.price_cents
      ) order by product.created_at desc, product.id)
      from public.studio_products product
      where product.status = 'published'
    ), '[]'::jsonb) else '[]'::jsonb end
  )
  from feature;
$$;

create function public.studio_get_market_account()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_today date := (statement_timestamp() at time zone 'Asia/Shanghai')::date;
begin
  if v_owner is null then
    raise exception '请先登录' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'balance', coalesce((select balance from public.studio_point_wallets where user_id = v_owner), 0),
    'checked_in_today', exists (
      select 1 from public.studio_point_ledger where user_id = v_owner and claim_date = v_today
    ),
    'ledger', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', ledger.id::text,
        'kind', ledger.kind,
        'delta', ledger.delta,
        'claim_date', ledger.claim_date,
        'title', product.title,
        'created_at', ledger.created_at
      ) order by ledger.created_at desc, ledger.id desc)
      from public.studio_point_ledger ledger
      left join public.studio_products product on product.id = ledger.product_id
      where ledger.user_id = v_owner
    ), '[]'::jsonb),
    'library', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id', product.id,
        'title', product.title,
        'description', product.description,
        'source', access.source,
        'created_at', access.created_at
      ) order by access.created_at desc, access.id)
      from public.studio_entitlements access
      join public.studio_products product on product.id = access.product_id
      where access.user_id = v_owner and access.revoked_at is null
    ), '[]'::jsonb)
  );
end $$;

create function public.studio_redeem_product(p_product_id uuid, p_expected_price_points integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_product public.studio_products%rowtype;
  v_balance integer;
begin
  if v_owner is null then
    raise exception '请先登录' using errcode = '42501';
  end if;
  if not coalesce(public.studio_feature_enabled('market'), false) then
    raise exception '资料商城暂未开放' using errcode = '42501';
  end if;

  -- Cash checkout uses the same product lock before opening an order or awarding access.
  select * into v_product from public.studio_products product where product.id = p_product_id for update;
  if not found then
    raise exception '资料不存在' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.studio_entitlements
    where user_id = v_owner and product_id = p_product_id and revoked_at is null
  ) then
    select balance into v_balance from public.studio_point_wallets where user_id = v_owner;
    return jsonb_build_object('redeemed', false, 'balance', coalesce(v_balance, 0));
  end if;

  if v_product.status <> 'published' or v_product.price_points is null then
    raise exception '此资料暂不支持积分兑换' using errcode = '22023';
  end if;
  if p_expected_price_points is distinct from v_product.price_points then
    raise exception '积分价格已更新，请刷新后重试' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.studio_cash_orders
    where user_id = v_owner and product_id = p_product_id and status in ('pending', 'refund_pending', 'refund_issue')
  ) then
    raise exception '已有待处理的微信订单，请在订单页查看' using errcode = '23514';
  end if;

  update public.studio_point_wallets
  set balance = balance - v_product.price_points
  where user_id = v_owner and balance >= v_product.price_points
  returning balance into v_balance;
  if not found then
    raise exception '积分不足' using errcode = '23514';
  end if;

  insert into public.studio_point_ledger (user_id, kind, delta, product_id)
  values (v_owner, 'product_redemption', -v_product.price_points, p_product_id);

  insert into public.studio_entitlements (user_id, product_id, source)
  values (v_owner, p_product_id, 'points')
  on conflict (user_id, product_id) do update
  set source = 'points', revoked_at = null, created_at = now()
  where public.studio_entitlements.revoked_at is not null;
  if not found then
    raise exception '已拥有此资料，请刷新资料库' using errcode = '23514';
  end if;

  return jsonb_build_object('redeemed', true, 'balance', v_balance);
end $$;

create function public.studio_get_market_admin_catalog()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not coalesce(public.is_studio_operator(), false) then
    raise exception '无权管理资料' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(to_jsonb(product) - 'pdf_key' || jsonb_build_object('has_pdf', product.pdf_key is not null)
      order by product.updated_at desc, product.id)
    from public.studio_products product
  ), '[]'::jsonb);
end $$;

create function public.studio_save_market_product(
  p_product_id uuid, p_expected_updated_at timestamptz, p_title text, p_description text,
  p_preview_text text, p_price_points integer, p_price_cents integer, p_status text, p_pdf_key text
)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_current public.studio_products%rowtype;
  v_pdf_key text;
begin
  if not coalesce(public.is_studio_operator(), false) then
    raise exception '无权管理资料' using errcode = '42501';
  end if;

  select * into v_current from public.studio_products where id = p_product_id for update;
  v_pdf_key := coalesce(p_pdf_key, v_current.pdf_key);

  if p_pdf_key is not null and not exists (
    select 1 from storage.objects where bucket_id = 'studio-materials' and name = p_pdf_key
  ) then
    raise exception '找不到已上传的 PDF，请重新上传' using errcode = '22023';
  end if;
  if p_status = 'published' and (v_pdf_key is null or btrim(coalesce(p_preview_text, '')) = ''
    or (p_price_points is null and p_price_cents is null)) then
    raise exception '上架前请上传 PDF、填写预览并设置至少一种价格' using errcode = '22023';
  end if;

  -- A retry after an uncertain response can acknowledge exactly the already-saved version.
  if v_current.id is not null and
    (v_current.title, v_current.description, v_current.preview_text, v_current.price_points, v_current.price_cents, v_current.status, v_current.pdf_key)
    is not distinct from (btrim(p_title), btrim(p_description), btrim(p_preview_text), p_price_points, p_price_cents, p_status, v_pdf_key) then
    return;
  end if;
  if v_current.updated_at is distinct from p_expected_updated_at then
    raise exception '资料已更新，请重新打开后再编辑' using errcode = '22023';
  end if;

  if v_current.id is null then
    insert into public.studio_products (id, title, description, preview_text, price_points, price_cents, status, pdf_key)
    values (p_product_id, btrim(p_title), btrim(p_description), btrim(p_preview_text), p_price_points, p_price_cents, p_status, v_pdf_key);
  else
    update public.studio_products
    set title = btrim(p_title), description = btrim(p_description), preview_text = btrim(p_preview_text),
        price_points = p_price_points, price_cents = p_price_cents, status = p_status,
        pdf_key = v_pdf_key, updated_at = clock_timestamp()
    where id = p_product_id;
  end if;
end $$;

create function public.studio_get_download_material(p_user_id uuid, p_product_id uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('pdf_key', product.pdf_key)
  from public.studio_entitlements access
  join public.studio_products product on product.id = access.product_id
  where access.user_id = p_user_id and access.product_id = p_product_id
    and access.revoked_at is null and product.pdf_key is not null;
$$;

revoke all on function public.studio_claim_daily_point() from public, anon, authenticated;
revoke all on function public.studio_get_market_catalog() from public, anon, authenticated;
revoke all on function public.studio_get_market_account() from public, anon, authenticated;
revoke all on function public.studio_redeem_product(uuid, integer) from public, anon, authenticated;
revoke all on function public.studio_get_market_admin_catalog() from public, anon, authenticated;
revoke all on function public.studio_save_market_product(uuid, timestamptz, text, text, text, integer, integer, text, text) from public, anon, authenticated;
revoke all on function public.studio_get_download_material(uuid, uuid) from public, anon, authenticated;

grant execute on function public.studio_get_market_catalog() to anon, authenticated;
grant execute on function public.studio_claim_daily_point(), public.studio_get_market_account(),
  public.studio_redeem_product(uuid, integer), public.studio_get_market_admin_catalog(),
  public.studio_save_market_product(uuid, timestamptz, text, text, text, integer, integer, text, text)
to authenticated;
grant execute on function public.studio_get_download_material(uuid, uuid) to service_role;
