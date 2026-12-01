-- Contrato que o robô erp-ao-vivo (F-07, estorno de item) usa desde a 208 (A6): depois da baixa, item de MESA paga não cancela e nada entra na
-- fila de estorno; item de BALCÃO pago e entregue cancela pelo KDS (cancel_order_item_v2) e entra na fila integracao_estornos (gatilho da 200).
-- Roda em BEGIN ... ROLLBACK.
-- Uso: docker exec -i ntb-vendas-local-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/estorno_item_depois_da_baixa_208.sql
begin;
do $$
declare
  s uuid := '00000000-0000-0000-0000-0000000e0207'; dono uuid; mesa uuid; cat uuid; prod uuid; ped_m uuid; ped_b uuid; i_m uuid; i_b uuid; i_b2 uuid;
  r jsonb; t_dono text := 'tke207dono';
  pagto jsonb := jsonb_build_object('payment_id', 'pge207', 'total', 20, 'methods', jsonb_build_array(jsonb_build_object('method', 'PIX', 'amount', 20)));
begin
  insert into stores (id, name, slug, config) values (s, 'TE207', 'te207', '{}');
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'DonoE207', 'dono@te207', 'pw-donoe207', 'owner', '{}') returning id into dono;
  insert into sessoes_app (token, tipo, user_id, store_id) values (t_dono, 'loja', dono, s);
  insert into tables (store_id, number) values (s, 1) returning id into mesa;
  insert into categories (store_id, name) values (s, 'CE207') returning id into cat;
  insert into products (store_id, category_id, name, price, omie_codigo) values (s, cat, 'PE207', 10, '90050') returning id into prod;

  -- mesa paga, com a baixa já feita
  insert into orders (store_id, table_id, order_type, status, payment_details) values (s, mesa, 'table', 'delivered', pagto) returning id into ped_m;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped_m, prod, 2, 'delivered', 10, s) returning id into i_m;
  insert into integracao_baixas (store_id, order_id, rotulo, status) values (s, ped_m, 'Mesa 1', 'ok');
  r := cancel_order_item_v2(i_m, dono, 'x', 'mesa paga', 'cancelar_item', t_dono);
  assert r->>'error' = 'pago', 'item de mesa paga deveria ser recusado (pago): ' || r::text;
  assert (select status from order_items where id = i_m) = 'delivered', 'o item de mesa paga foi cancelado';
  assert (select count(*) from integracao_estornos where order_id = ped_m) = 0, 'a recusa não pode enfileirar estorno';

  -- balcão pago e entregue (closeCounterOrder), com a baixa já feita: o caminho do estorno por item
  insert into orders (store_id, order_type, status, payment_details) values (s, 'counter', 'delivered', pagto) returning id into ped_b;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped_b, prod, 1, 'delivered', 10, s) returning id into i_b;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped_b, prod, 1, 'delivered', 10, s) returning id into i_b2;
  insert into integracao_baixas (store_id, order_id, rotulo, status) values (s, ped_b, 'Balcão', 'ok');
  r := cancel_order_item_v2(i_b, dono, 'x', 'balcao pago', 'cancelar_item', t_dono);
  assert (r->>'success')::boolean, 'item de balcão pago deveria cancelar: ' || r::text;
  assert (select status from order_items where id = i_b) = 'canceled', 'o item de balcão não ficou cancelado';
  assert (select count(*) from integracao_estornos where item_id = i_b and tipo = 'item' and status = 'pending') = 1, 'o item de balcão cancelado não entrou na fila de estorno';
  assert (select count(*) from integracao_estornos where item_id = i_b2) = 0, 'o item vivo do balcão entrou na fila';
  raise notice '208 ESTORNO DE ITEM DEPOIS DA BAIXA OK';
end $$;
rollback;
