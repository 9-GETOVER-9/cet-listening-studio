begin;

insert into auth.users (id, email) values
  ('2b00da67-ffea-4af6-be3c-98a7886abd01', 'cash-buyer@example.test'),
  ('2b00da67-ffea-4af6-be3c-98a7886abd02', 'cash-operator@example.test');
insert into public.studio_operators (user_id) values ('2b00da67-ffea-4af6-be3c-98a7886abd02');
insert into public.studio_products (id, title, description, preview_text, pdf_key, status, price_points, price_cents)
values ('2b00da67-ffea-4af6-be3c-98a7886abd03', 'PDF 测试', 'description', 'preview',
  'materials/2b00da67-ffea-4af6-be3c-98a7886abd03.pdf', 'published', 1, 250);

set local role authenticated;
do $$
begin
  if has_table_privilege(current_user, 'public.studio_cash_orders', 'select') or
     has_function_privilege(current_user, 'public.studio_cash_paid(text,text)', 'execute') then
    raise exception 'Order data or settlement was exposed to a browser role.';
  end if;
end $$;
reset role;

update public.studio_flags set enabled = true where key in ('cash', 'market');
do $$
declare
  buyer uuid := '2b00da67-ffea-4af6-be3c-98a7886abd01';
  operator_id uuid := '2b00da67-ffea-4af6-be3c-98a7886abd02';
  product uuid := '2b00da67-ffea-4af6-be3c-98a7886abd03';
  order_id text;
  another_id text;
begin
  order_id := public.studio_cash_begin(buyer, product, 250, 'native')->>'id';
  another_id := public.studio_cash_begin(buyer, product, 250, 'native')->>'id';
  if order_id is null or order_id is distinct from another_id then raise exception 'Pending order was duplicated.'; end if;
  begin
    perform public.studio_cash_begin(buyer, product, 249, 'native');
    raise exception 'A stale price was accepted.' using errcode = '22000';
  exception when raise_exception then null;
  end;
  perform public.studio_cash_paid(order_id, 'provider-transaction-1');
  perform public.studio_cash_paid(order_id, 'provider-transaction-1');
  if not exists (select 1 from public.studio_entitlements where user_id = buyer and product_id = product and revoked_at is null) then
    raise exception 'Paid order was not delivered.';
  end if;
  begin
    perform public.studio_cash_request_refund(order_id, buyer);
    raise exception 'Unprivileged refund accepted.';
  exception when insufficient_privilege then null;
  end;
  perform public.studio_cash_request_refund(order_id, operator_id);
  perform public.studio_cash_refunded(order_id);
  perform public.studio_cash_refunded(order_id);
  perform public.studio_cash_paid(order_id, 'provider-transaction-1');
  if exists (select 1 from public.studio_entitlements where user_id = buyer and product_id = product and revoked_at is null) then
    raise exception 'A duplicate payment reactivated a refunded entitlement.';
  end if;
  another_id := public.studio_cash_begin(buyer, product, 250, 'native')->>'id';
  if order_id = another_id then raise exception 'Repurchase incorrectly reused a refunded order.'; end if;
  perform public.studio_cash_paid(another_id, 'provider-transaction-2');
  perform public.studio_cash_refunded(order_id);
  if not exists (select 1 from public.studio_entitlements where user_id = buyer and product_id = product and revoked_at is null) then
    raise exception 'Delayed refund notification revoked a later purchase.';
  end if;
end $$;

rollback;
