-- Run against a disposable Supabase database after all Studio migrations.
begin;

insert into auth.users (id, email)
values ('a1000000-0000-4000-8000-000000000001', 'market-owner@example.test'),
       ('a1000000-0000-4000-8000-000000000002', 'market-other@example.test');

update public.studio_flags set enabled = true where key = 'market';

insert into public.studio_products (id, title, description, preview_text, pdf_key, status, price_points)
values ('a2000000-0000-4000-8000-000000000001', 'Test market material', 'Description', 'Sample',
        'materials/a3000000-0000-4000-8000-000000000001.pdf', 'published', 1),
       ('a2000000-0000-4000-8000-000000000002', 'Test second material', 'Description', 'Sample',
        'materials/a3000000-0000-4000-8000-000000000002.pdf', 'published', 1);

insert into public.studio_cash_orders (user_id, product_id, product_title, price_cents, channel, status)
values ('a1000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000002', 'Test second material',
        100, 'native', 'refund_issue');

set local role anon;
do $$
begin
  if has_function_privilege(current_user, 'public.studio_claim_daily_point()', 'execute')
    or has_function_privilege(current_user, 'public.studio_get_market_account()', 'execute')
    or jsonb_array_length(public.studio_get_market_catalog()->'products') < 2 then
    raise exception 'Anonymous role cannot safely browse the public catalog';
  end if;
end $$;
reset role;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

do $$
declare
  v_account jsonb;
begin
  if has_table_privilege(current_user, 'public.studio_products', 'select')
    or has_table_privilege(current_user, 'public.studio_entitlements', 'insert')
    or has_table_privilege(current_user, 'public.studio_point_ledger', 'insert')
    or has_function_privilege(current_user, 'public.studio_get_download_material(uuid,uuid)', 'execute') then
    raise exception 'Authenticated role has excessive direct access';
  end if;

  begin
    perform public.studio_get_market_admin_catalog();
    raise exception 'A learner accessed the admin catalog';
  exception when insufficient_privilege then null;
  end;

  begin
    insert into storage.objects (bucket_id, name)
    values ('studio-materials', 'materials/a3000000-0000-4000-8000-000000000003.pdf');
    raise exception 'A learner uploaded a market document';
  exception when insufficient_privilege then null;
  end;

  if (public.studio_get_market_catalog()::text like '%materials/%') then
    raise exception 'Catalog leaked the private PDF key';
  end if;

  if not (select claimed from public.studio_claim_daily_point()) then
    raise exception 'First daily claim should credit one point';
  end if;
  if (select claimed from public.studio_claim_daily_point()) then
    raise exception 'Repeated daily claim credited a second point';
  end if;

  begin
    perform public.studio_redeem_product('a2000000-0000-4000-8000-000000000002', 1);
    raise exception 'Redemption was allowed with an unresolved refund';
  exception when check_violation then
    if sqlerrm <> '已有待处理的微信订单，请在订单页查看' then raise; end if;
  end;

  begin
    perform public.studio_redeem_product('a2000000-0000-4000-8000-000000000001', 2);
    raise exception 'A stale price was accepted';
  exception when sqlstate '22023' then null;
  end;

  if not (public.studio_redeem_product('a2000000-0000-4000-8000-000000000001', 1)->>'redeemed')::boolean then
    raise exception 'Redemption did not award access';
  end if;
  if (public.studio_redeem_product('a2000000-0000-4000-8000-000000000001', 1)->>'redeemed')::boolean then
    raise exception 'Repeated redemption charged again';
  end if;

  begin
    perform public.studio_redeem_product('a2000000-0000-4000-8000-000000000002', 1);
    raise exception 'Redemption was allowed with insufficient points';
  exception when check_violation then
    if sqlerrm <> '已有待处理的微信订单，请在订单页查看' then raise; end if;
  end;

  v_account := public.studio_get_market_account();
  if (v_account->>'balance')::integer <> 0
    or not (v_account->>'checked_in_today')::boolean
    or jsonb_array_length(v_account->'ledger') <> 2
    or jsonb_array_length(v_account->'library') <> 1 then
    raise exception 'Wallet or entitlement state is inconsistent: %', v_account;
  end if;
end $$;

reset role;
delete from public.studio_cash_orders where product_id = 'a2000000-0000-4000-8000-000000000002';
update public.studio_products set status = 'unpublished' where id = 'a2000000-0000-4000-8000-000000000001';
insert into public.studio_operators (user_id) values ('a1000000-0000-4000-8000-000000000002');

set local role authenticated;
do $$
begin
  begin
    perform public.studio_redeem_product('a2000000-0000-4000-8000-000000000002', 1);
    raise exception 'Redemption was allowed with insufficient points';
  exception when check_violation then
    if sqlerrm <> '积分不足' then raise; end if;
  end;
end $$;

select set_config('request.jwt.claims', '{"sub":"a1000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$
declare
  v_id uuid := 'a2000000-0000-4000-8000-000000000003';
  v_file text := 'materials/a3000000-0000-4000-8000-000000000003.pdf';
  v_entry jsonb;
begin
  begin
    perform public.studio_save_market_product(v_id, null, 'Operator test material', '', 'Sample', 1, null, 'published', v_file);
    raise exception 'The operator published a reference to a missing file';
  exception when invalid_parameter_value then null;
  end;

  insert into storage.objects (bucket_id, name) values ('studio-materials', v_file);
  if exists (select 1 from storage.objects where bucket_id = 'studio-materials' and name = v_file) then
    raise exception 'The private bucket permits direct file access';
  end if;

  perform public.studio_save_market_product(v_id, null, 'Operator test material', '', 'Sample', 1, null, 'published', v_file);
  perform public.studio_save_market_product(v_id, null, 'Operator test material', '', 'Sample', 1, null, 'published', v_file);
  select entry into v_entry from jsonb_array_elements(public.studio_get_market_admin_catalog()) entry
    where entry->>'id' = v_id::text;
  if v_entry->>'status' is distinct from 'published' or v_entry->>'has_pdf' is distinct from 'true' or v_entry ? 'pdf_key' then
    raise exception 'The admin preview row exposes a key or has inconsistent data';
  end if;

  perform public.studio_save_market_product(v_id, (v_entry->>'updated_at')::timestamptz,
    'Operator test material', '', 'Sample', 1, null, 'unpublished', null);
  if exists (select from jsonb_array_elements(public.studio_get_market_catalog()->'products') entry where entry->>'id' = v_id::text) then
    raise exception 'A newly unpublished material still appears in the catalog';
  end if;
end $$;
reset role;

set local role service_role;
do $$
begin
  if public.studio_get_download_material('a1000000-0000-4000-8000-000000000001', 'a2000000-0000-4000-8000-000000000001')->>'pdf_key'
    is distinct from 'materials/a3000000-0000-4000-8000-000000000001.pdf' then
    raise exception 'An owner lost download access after unpublish';
  end if;
  if public.studio_get_download_material('a1000000-0000-4000-8000-000000000002', 'a2000000-0000-4000-8000-000000000001') is not null then
    raise exception 'A different user can download the material';
  end if;
end $$;

reset role;
update public.studio_flags set enabled = false where key = 'market';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a1000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$
begin
  if (public.studio_get_market_catalog()->>'enabled')::boolean
    or jsonb_array_length(public.studio_get_market_catalog()->'products') <> 0 then
    raise exception 'Catalog displayed products with the feature disabled';
  end if;
  if jsonb_array_length(public.studio_get_market_account()->'library') <> 1 then
    raise exception 'A learner lost library access while market sales are paused';
  end if;
end $$;

rollback;
