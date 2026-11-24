-- Teste da 210 (revisão Vendas, B19): o rótulo "Pedido pelo modo Aberto" só entra quando a chamada diz que vem do modo Aberto (p_modo_aberto = true),
-- não quando p_solicitado_por vem vazio por outro motivo. Roda dentro de BEGIN ... ROLLBACK.
-- Uso: docker exec -i ntb-vendas-local-db psql -h 127.0.0.1 -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/modo_aberto_explicito_210.sql
begin;
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000a210'; ger uuid; mesa uuid; cat uuid; prod uuid; ped uuid;
  i1 uuid; i2 uuid; i3 uuid; i4 uuid; i5 uuid; i6 uuid; i7 uuid; i8 uuid; r jsonb; rotulo text := 'Pedido pelo modo Aberto';
begin
  insert into stores (id, name, slug, config) values (s, 'T210', 't210', '{}');
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Ger210', 'ger@t210', 'pw-ger-210', 'manager', '{}') returning id into ger;
  insert into tables (store_id, number) values (s, 1) returning id into mesa;
  insert into categories (store_id, name) values (s, 'C210') returning id into cat;
  insert into products (store_id, category_id, name, price) values (s, cat, 'P210', 10) returning id into prod;
  insert into orders (store_id, table_id, order_type, status) values (s, mesa, 'table', 'preparing') returning id into ped;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into i1;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into i2;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into i3;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into i4;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 3, 'preparing', 10, s) returning id into i5;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into i6;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into i7;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into i8;

  -- (A) modo Aberto de verdade: p_modo_aberto = true, sem nome => rótulo
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', i1)), 'pw-ger-210', 'teste b19', 'cancelar_item', null, true);
  assert (r->>'success')::boolean, 'A: ' || r::text;
  assert (select details->>'solicitado_por' from cash_shift_audit_events where store_id = s and details->>'item_id' = i1::text) = rotulo, 'A: modo Aberto grava o rótulo';
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', i2)), 'pw-ger-210', 'teste b19', 'cancelar_item', '   ', true);
  assert (select details->>'solicitado_por' from cash_shift_audit_events where store_id = s and details->>'item_id' = i2::text) = rotulo, 'A2: vazio + modo Aberto = rótulo';
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', i5, 'qtd', 1)), 'pw-ger-210', 'teste b19', 'cancelar_item', null, true);
  assert (select count(*) from cash_shift_audit_events where store_id = s and details->>'parcial' = 'true' and details->>'solicitado_por' = rotulo) = 1, 'A3: parte no modo Aberto recebe o rótulo';

  -- (B) vazio SEM ser o modo Aberto (chamada antiga sem o argumento, ou usuário sem nome): NÃO leva o rótulo
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', i3)), 'pw-ger-210', 'teste b19', 'cancelar_item', null);
  assert (r->>'success')::boolean, 'B: ' || r::text;
  assert not ((select details from cash_shift_audit_events where store_id = s and details->>'item_id' = i3::text) ? 'solicitado_por'), 'B: sem o modo Aberto, nome vazio não leva rótulo';
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', i4)), 'pw-ger-210', 'teste b19', 'cancelar_item', '', false);
  assert not ((select details from cash_shift_audit_events where store_id = s and details->>'item_id' = i4::text) ? 'solicitado_por'), 'B2: false explícito, sem rótulo';

  -- (C) com nome: o nome vale, tenha o modo Aberto ligado ou não; quem autoriza a si mesmo segue sem campo
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', i6)), 'pw-ger-210', 'teste b19', 'cancelar_item', 'Garcom210', false);
  assert (select details->>'solicitado_por' from cash_shift_audit_events where store_id = s and details->>'item_id' = i6::text) = 'Garcom210', 'C: nome vale';
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', i7)), 'pw-ger-210', 'teste b19', 'cancelar_item', 'Ger210', true);
  assert not ((select details from cash_shift_audit_events where store_id = s and details->>'item_id' = i7::text) ? 'solicitado_por'), 'C2: autorizou a si mesmo, sem solicitado_por';

  -- (D) função antiga por senha: a mesma regra
  r := cancel_order_items_autorizado_secure(array[i8], 'pw-ger-210', 'teste b19', 'cancelar_item', null, true);
  assert (select details->>'solicitado_por' from cash_shift_audit_events where store_id = s and details->>'item_id' = i8::text) = rotulo, 'D: função antiga, modo Aberto grava o rótulo';
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into i1;
  r := cancel_order_items_autorizado_secure(array[i1], 'pw-ger-210', 'teste b19', 'cancelar_item', null);
  assert not ((select details from cash_shift_audit_events where store_id = s and details->>'item_id' = i1::text) ? 'solicitado_por'), 'D2: função antiga sem o modo Aberto, sem rótulo';

  -- só uma assinatura de cada (senão o PostgREST não sabe qual chamar)
  assert (select count(*) from pg_proc where proname = 'cancelar_itens_v3' and pronamespace = 'public'::regnamespace) = 1, 'cancelar_itens_v3 com mais de uma assinatura';
  assert (select count(*) from pg_proc where proname = 'cancel_order_items_autorizado_secure' and pronamespace = 'public'::regnamespace) = 1, 'autorizado com mais de uma assinatura';
end $$;
rollback;
select 'modo_aberto_explicito_210: ok' as resultado;
