-- Teste da 208 (revisão Vendas, A6): cancel_order_item_v2 e cancel_order_items_autorizado_secure recusam item de pedido de mesa PAGO e item FATURADO,
-- como cancelar_itens_v3. Balcão pago segue cancelando; o rótulo "Pedido pelo modo Aberto" (203) continua. Roda dentro de BEGIN ... ROLLBACK.
-- Uso: docker exec -i ntb-vendas-local-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/cancelar_pago_faturado_208.sql
begin;
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000a207'; dono uuid; ger uuid; mesa uuid; cat uuid; prod uuid; ped uuid; ped_b uuid; ped_f uuid; ped_a uuid;
  i_pago uuid; i_bal uuid; i_fat uuid; i_ab uuid; i_ab2 uuid; i_pago2 uuid; i_bal2 uuid; i_fat2 uuid; nota uuid; r jsonb; t_dono text := 'tk207dono'; rot text := 'Pedido pelo modo Aberto';
  pagto jsonb := jsonb_build_object('payment_id', 'pg207', 'total', 10, 'methods', jsonb_build_array(jsonb_build_object('method', 'PIX', 'amount', 10)));
begin
  insert into stores (id, name, slug, config) values (s, 'T207', 't207', '{}');
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Dono207', 'dono@t207', 'pw-dono207', 'owner', '{}') returning id into dono;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Ger207', 'ger@t207', 'pw-ger207', 'manager', '{}') returning id into ger;
  insert into sessoes_app (token, tipo, user_id, store_id) values (t_dono, 'loja', dono, s);
  insert into tables (store_id, number) values (s, 1) returning id into mesa;
  insert into categories (store_id, name) values (s, 'C207') returning id into cat;
  insert into products (store_id, category_id, name, price) values (s, cat, 'P207', 10) returning id into prod;
  -- mesa paga
  insert into orders (store_id, table_id, order_type, status, payment_details) values (s, mesa, 'table', 'delivered', pagto) returning id into ped;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'delivered', 10, s) returning id into i_pago;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'delivered', 10, s) returning id into i_pago2;
  -- balcão pago
  insert into orders (store_id, order_type, status, payment_details) values (s, 'counter', 'preparing', pagto) returning id into ped_b;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped_b, prod, 1, 'preparing', 10, s) returning id into i_bal;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped_b, prod, 1, 'preparing', 10, s) returning id into i_bal2;
  -- faturado
  insert into orders (store_id, table_id, order_type, status) values (s, mesa, 'table', 'accepted') returning id into ped_f;
  insert into fiscal_notas (store_id, order_id, modelo, ambiente, status) values (s, ped_f, '65', 'homologacao', 'autorizada') returning id into nota;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id, fiscal_nota_id) values (ped_f, prod, 1, 'pending', 10, s, nota) returning id into i_fat;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id, fiscal_nota_id) values (ped_f, prod, 1, 'pending', 10, s, nota) returning id into i_fat2;
  -- pedido aberto comum
  insert into orders (store_id, table_id, order_type, status) values (s, mesa, 'table', 'accepted') returning id into ped_a;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped_a, prod, 1, 'pending', 10, s) returning id into i_ab;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped_a, prod, 1, 'pending', 10, s) returning id into i_ab2;

  -- cancel_order_item_v2 (por token)
  r := cancel_order_item_v2(i_pago, dono, 'x', 'teste pago', 'cancelar_item', t_dono);
  assert (r->>'success')::boolean = false and r->>'error' = 'pago', 'v2: item de mesa paga deveria ser recusado com error=pago: ' || r::text;
  assert (select status from order_items where id = i_pago) = 'delivered', 'v2: o item de mesa paga foi cancelado';
  r := cancel_order_item_v2(i_fat, dono, 'x', 'teste nota', 'cancelar_item', t_dono);
  assert (r->>'success')::boolean = false and r->>'error' = 'faturado', 'v2: item faturado deveria ser recusado com error=faturado: ' || r::text;
  assert (select status from order_items where id = i_fat) = 'pending', 'v2: o item faturado foi cancelado';
  r := cancel_order_item_v2(i_bal, dono, 'x', 'teste balcao pago', 'cancelar_item', t_dono);
  assert (r->>'success')::boolean = true, 'v2: balcão pago segue cancelando (decisão do Joaquim): ' || r::text;
  r := cancel_order_item_v2(i_ab, dono, 'x', 'teste aberto', 'cancelar_item', t_dono);
  assert (r->>'success')::boolean = true, 'v2: item de pedido aberto cancela como antes: ' || r::text;

  -- cancel_order_items_autorizado_secure (por senha)
  r := cancel_order_items_autorizado_secure(array[i_pago2], 'pw-ger207', 'teste pago', 'cancelar_item', 'Fulano');
  assert (r->>'success')::boolean = false and r->>'error' = 'pago', 'autorizado: item de mesa paga deveria ser recusado com error=pago: ' || r::text;
  r := cancel_order_items_autorizado_secure(array[i_pago2], 'senha-errada', 'teste pago', 'cancelar_item', 'Fulano');
  assert r->>'error' = 'pago', 'autorizado: o aviso de pago vem antes da conferência da senha (não gasta tentativa)';
  r := cancel_order_items_autorizado_secure(array[i_fat2], 'pw-ger207', 'teste nota', 'cancelar_item', 'Fulano');
  assert r->>'error' = 'faturado', 'autorizado: item faturado deveria ser recusado: ' || r::text;
  assert (select status from order_items where id = i_pago2) = 'delivered' and (select status from order_items where id = i_fat2) = 'pending', 'autorizado: algum item foi cancelado';
  r := cancel_order_items_autorizado_secure(array[i_bal2], 'pw-ger207', 'teste balcao pago', 'cancelar_item', null);
  assert (r->>'success')::boolean = true, 'autorizado: balcão pago segue cancelando: ' || r::text;
  -- o rótulo da 203 continua: modo Aberto (nulo) grava "Pedido pelo modo Aberto"
  r := cancel_order_items_autorizado_secure(array[i_ab2], 'pw-ger207', 'teste aberto', 'cancelar_item', null, true);
  assert (r->>'success')::boolean = true, 'autorizado: pedido aberto cancela: ' || r::text;
  assert (select details->>'solicitado_por' from cash_shift_audit_events where store_id = s and event_type = 'item_cancelado' and details->>'motivo' = 'teste aberto' and details->>'autorizado_por' is not null limit 1) = rot, 'o rótulo do modo Aberto sumiu';

  -- a função antiga (para banco sem a 183) não fica aberta à chave anônima
  assert not has_function_privilege('anon', 'public.cancel_order_items_autorizado_secure(uuid[], text, text, text, text, boolean)', 'execute'), 'autorizado ainda aberta à anon';
  raise notice '208 CANCELAR PAGO E FATURADO OK';
end $$;
rollback;
