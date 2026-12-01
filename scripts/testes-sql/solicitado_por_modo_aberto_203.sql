-- Teste da 203 (ticket 39, F-24; desde a 211 o modo Aberto é explícito: p_modo_aberto = true): cancelamento pedido pelo modo Aberto (sem nome) grava o rótulo "Pedido pelo modo Aberto" em solicitado_por.
-- Com usuário logado continua gravando o nome; quem autoriza a si mesmo continua sem solicitado_por. Roda em BEGIN ... ROLLBACK.
-- Uso: docker exec -i ntb-vendas-local-db psql -h 127.0.0.1 -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/solicitado_por_modo_aberto_203.sql
begin;
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000a202';
  ger uuid; mesa uuid; cat uuid; prod uuid; ped uuid; i1 uuid; i2 uuid; i3 uuid; i4 uuid; i5 uuid; r jsonb;
  rotulo text := 'Pedido pelo modo Aberto';
begin
  insert into stores (id, name, slug, config) values (s, 'T202', 't202', '{}');
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Ger202', 'ger@t202', 'pw-ger-202', 'manager', '{}') returning id into ger;
  insert into tables (store_id, number) values (s, 1) returning id into mesa;
  insert into categories (store_id, name) values (s, 'C202') returning id into cat;
  insert into products (store_id, category_id, name, price) values (s, cat, 'P202', 10) returning id into prod;
  insert into orders (store_id, table_id, order_type, status) values (s, mesa, 'table', 'preparing') returning id into ped;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into i1;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into i2;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into i3;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into i4;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 3, 'preparing', 10, s) returning id into i5;

  -- (A) modo Aberto: p_solicitado_por nulo => rótulo no lugar do campo vazio; autorizado_por segue o gerente
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', i1)), 'pw-ger-202', 'teste f24', 'cancelar_item', null, true);
  assert (r->>'success')::boolean, 'A: gerente cancela: ' || r::text;
  assert (select details->>'solicitado_por' from cash_shift_audit_events where store_id = s and details->>'item_id' = i1::text) = rotulo,
    'F-24 A: modo Aberto (nulo) deveria gravar o rótulo: ' || coalesce((select details::text from cash_shift_audit_events where store_id = s and details->>'item_id' = i1::text), 'sem auditoria');
  assert (select details->>'autorizado_por' from cash_shift_audit_events where store_id = s and details->>'item_id' = i1::text) = 'Ger202', 'A: autorizado_por segue o gerente';

  -- (A2) texto vazio/espaços conta como modo Aberto
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', i2)), 'pw-ger-202', 'teste f24', 'cancelar_item', '   ', true);
  assert (select details->>'solicitado_por' from cash_shift_audit_events where store_id = s and details->>'item_id' = i2::text) = rotulo, 'A2: vazio vira rótulo';

  -- (A3) cancelamento de PARTE no modo Aberto também recebe o rótulo
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', i5, 'qtd', 1)), 'pw-ger-202', 'teste f24', 'cancelar_item', null, true);
  assert (r->>'success')::boolean, 'A3: parte cancela: ' || r::text;
  assert (select count(*) from cash_shift_audit_events where store_id = s and details->>'parcial' = 'true' and details->>'solicitado_por' = rotulo) = 1, 'A3: parte no modo Aberto recebe o rótulo';

  -- (B) usuário logado: continua gravando o nome (e não o rótulo)
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', i3)), 'pw-ger-202', 'teste f24', 'cancelar_item', 'Garcom202');
  assert (select details->>'solicitado_por' from cash_shift_audit_events where store_id = s and details->>'item_id' = i3::text) = 'Garcom202', 'B: usuário logado grava o nome';

  -- (C) quem autoriza a si mesmo (nome igual ao do dono da senha): continua sem solicitado_por
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', i4)), 'pw-ger-202', 'teste f24', 'cancelar_item', 'Ger202');
  assert not ((select details from cash_shift_audit_events where store_id = s and details->>'item_id' = i4::text) ? 'solicitado_por'), 'C: autorizou a si mesmo, sem solicitado_por';

  -- (D) função antiga (ainda aberta à chave anônima): mesma regra
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into i1;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into i2;
  r := cancel_order_items_autorizado_secure(array[i1], 'pw-ger-202', 'teste f24', 'cancelar_item', null, true);
  assert (select details->>'solicitado_por' from cash_shift_audit_events where store_id = s and details->>'item_id' = i1::text) = rotulo, 'D: função antiga, modo Aberto grava o rótulo';
  r := cancel_order_items_autorizado_secure(array[i2], 'pw-ger-202', 'teste f24', 'cancelar_item', 'Garcom202');
  assert (select details->>'solicitado_por' from cash_shift_audit_events where store_id = s and details->>'item_id' = i2::text) = 'Garcom202', 'D: função antiga, usuário logado grava o nome';

end $$;
rollback;
select 'solicitado_por_modo_aberto_203: ok' as resultado;
