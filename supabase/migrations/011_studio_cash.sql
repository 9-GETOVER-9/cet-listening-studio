begin;

create table public.studio_cash_orders (
  id text primary key default replace(gen_random_uuid()::text, '-', '') check (id ~ '^[a-f0-9]{32}$'),
  user_id uuid references auth.users(id) on delete set null,
  product_id uuid not null references public.studio_products(id) on delete restrict,
  product_title text not null,
  price_cents integer not null check (price_cents > 0),
  channel text not null check (channel in ('native', 'h5')),
  status text not null default 'pending' check (status in ('pending', 'paid', 'closed', 'refund_pending', 'refunded', 'refund_issue')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '5 minutes',
  checkout_url text,
  transaction_id text unique,
  refund_requested_by uuid,
  paid_at timestamptz,
  refunded_at timestamptz
);
create unique index studio_one_open_cash_order on public.studio_cash_orders (user_id, product_id)
  where status in ('pending', 'refund_pending', 'refund_issue');
create index studio_cash_orders_owner on public.studio_cash_orders (user_id, created_at desc);
create index studio_cash_orders_reconcile on public.studio_cash_orders (status, created_at)
  where status in ('pending','refund_pending','refund_issue');
alter table public.studio_cash_orders enable row level security;
revoke all on public.studio_cash_orders from anon, authenticated;
grant select, update on public.studio_cash_orders to service_role;

create function public.studio_cash_begin(p_user_id uuid, p_product_id uuid, p_expected_price integer, p_channel text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_product public.studio_products;
  v_order public.studio_cash_orders;
begin
  if not public.studio_feature_enabled('cash') or not public.studio_feature_enabled('market') then
    raise exception '微信支付暂未开放';
  end if;
  select * into v_product from public.studio_products where id = p_product_id for update;
  if not found or v_product.status <> 'published' or v_product.price_cents is null then raise exception '此资料暂不可购买'; end if;
  if p_expected_price is distinct from v_product.price_cents then raise exception '价格已更新，请刷新后再下单'; end if;
  if exists (select 1 from public.studio_entitlements where user_id = p_user_id and product_id = p_product_id and revoked_at is null)
  then raise exception '你已经获得这份资料'; end if;
  select * into v_order from public.studio_cash_orders
    where user_id = p_user_id and product_id = p_product_id and status in ('pending', 'refund_pending', 'refund_issue');
  if not found then
    insert into public.studio_cash_orders (user_id, product_id, product_title, price_cents, channel)
    values (p_user_id, p_product_id, v_product.title, v_product.price_cents, p_channel) returning * into v_order;
  end if;
  return to_jsonb(v_order);
end
$$;

create function public.studio_cash_paid(p_order_id text, p_transaction_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_order public.studio_cash_orders;
begin
  select * into strict v_order from public.studio_cash_orders where id = p_order_id;
  perform 1 from public.studio_products where id = v_order.product_id for update;
  select * into strict v_order from public.studio_cash_orders where id = p_order_id for update;
  if v_order.status in ('paid', 'refund_pending', 'refund_issue', 'refunded') and v_order.transaction_id = p_transaction_id then return; end if;
  if v_order.status <> 'pending' or p_transaction_id is null then raise exception '订单状态异常，需对账'; end if;

  if v_order.user_id is not null then
    insert into public.studio_entitlements (user_id, product_id, source)
      values (v_order.user_id, v_order.product_id, 'cash')
      on conflict (user_id, product_id) do update
      set source = 'cash', revoked_at = null, created_at = now()
      where studio_entitlements.revoked_at is not null;
    if not found then raise exception '已存在其他来源的领取记录，需对账'; end if;
  end if;
  update public.studio_cash_orders set status = 'paid', transaction_id = p_transaction_id,
    checkout_url = null, paid_at = now() where id = p_order_id;
end
$$;

create function public.studio_cash_request_refund(p_order_id text, p_operator_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_order public.studio_cash_orders;
begin
  if not exists (select 1 from public.studio_operators where user_id = p_operator_id) then
    raise exception '无管理权限' using errcode = '42501';
  end if;
  select * into strict v_order from public.studio_cash_orders where id = p_order_id for update;
  if v_order.status = 'paid' then
    update public.studio_cash_orders set status = 'refund_pending', refund_requested_by = p_operator_id
      where id = p_order_id returning * into v_order;
  elsif v_order.status <> 'refund_pending' then raise exception '当前订单无法申请退款'; end if;
  return to_jsonb(v_order);
end
$$;

create function public.studio_cash_refunded(p_order_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_order public.studio_cash_orders;
begin
  select * into strict v_order from public.studio_cash_orders where id = p_order_id;
  perform 1 from public.studio_products where id = v_order.product_id for update;
  select * into strict v_order from public.studio_cash_orders where id = p_order_id for update;
  if v_order.status = 'refunded' then return; end if;
  if v_order.status not in ('refund_pending', 'refund_issue') then raise exception '订单退款状态异常，需对账'; end if;
  update public.studio_entitlements set revoked_at = now()
    where user_id = v_order.user_id and product_id = v_order.product_id and source = 'cash' and revoked_at is null;
  update public.studio_cash_orders set status = 'refunded', refunded_at = now() where id = p_order_id;
end
$$;

revoke all on function public.studio_cash_begin(uuid, uuid, integer, text), public.studio_cash_paid(text, text),
  public.studio_cash_request_refund(text, uuid), public.studio_cash_refunded(text) from public, anon, authenticated;
grant execute on function public.studio_cash_begin(uuid, uuid, integer, text), public.studio_cash_paid(text, text),
  public.studio_cash_request_refund(text, uuid), public.studio_cash_refunded(text) to service_role;

commit;
