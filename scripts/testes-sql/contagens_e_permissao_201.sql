-- Teste da 201 (ticket 36: F-22 cancelar item de pedido pago, F-23 esgotar pela matriz, F-28 nota autorizada no histórico).
-- Roda dentro de BEGIN ... ROLLBACK; nada fica no banco.
-- Uso: docker exec -i ntb-vendas-local-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/contagens_e_permissao_201.sql
begin;
insert into sessoes_app (token, tipo, user_id) values ('tk-hist', 'admin', gen_random_uuid());
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000a200'; s2 uuid := '00000000-0000-0000-0000-00000000b200';
  dono uuid; ger uuid; gar uuid; cx uuid; outro uuid;
  mesa uuid; cat uuid; prod uuid; ped uuid; ped2 uuid; ped_b uuid; item_b uuid; item uuid; item2 uuid; r jsonb; ok boolean; h jsonb; nota_ped uuid;
begin
  insert into stores (id, name, slug, config) values (s, 'T200', 't200', '{}'), (s2, 'T200b', 't200b', '{}');
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Dono200', 'dono@t200', 'pw-dono', 'owner', '{}') returning id into dono;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Ger200', 'ger@t200', 'pw-ger', 'manager', '{}') returning id into ger;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Gar200', 'gar@t200', 'pw-gar', 'waiter', '{"tables":true}') returning id into gar;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Cx200', 'cx@t200', 'pw-cx', 'cashier', '{"caixa":true}') returning id into cx;
  insert into store_users (store_id, name, email, password, role, permissions) values (s2, 'Outro200', 'o@t200', 'pw-o', 'owner', '{}') returning id into outro;
  insert into sessoes_app (token, tipo, user_id, store_id) values
    ('tk200dono', 'loja', dono, s), ('tk200ger', 'loja', ger, s), ('tk200gar', 'loja', gar, s), ('tk200cx', 'loja', cx, s), ('tk200outro', 'loja', outro, s2);
  insert into tables (store_id, number) values (s, 1) returning id into mesa;
  insert into categories (store_id, name) values (s, 'C200') returning id into cat;
  insert into products (store_id, category_id, name, price) values (s, cat, 'P200', 10) returning id into prod;

  -- ---------- F-22: item de pedido de mesa pago não cancela; pedido aberto cancela como antes ----------
  insert into orders (store_id, table_id, order_type, status, payment_details) values
    (s, mesa, 'table', 'delivered', jsonb_build_object('payment_id', 'pg200', 'total', 10, 'methods', jsonb_build_array(jsonb_build_object('method', 'PIX', 'amount', 10)))) returning id into ped;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'delivered', 10, s) returning id into item;
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', item)), 'pw-ger', 'teste pago', 'cancelar_item', 'Gar200');
  assert (r->>'success')::boolean = false and r->>'error' = 'pago', 'F-22: item de pedido pago deveria ser recusado com error=pago: ' || r::text;
  assert (select status from order_items where id = item) = 'delivered', 'F-22: o item continua';
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', item, 'qtd', 1)), 'pw-ger', 'teste pago', 'cancelar_pedido', null);
  assert r->>'error' = 'pago', 'F-22: cancelar pedido pago também recusa: ' || r::text;
  -- o aviso de pago vem antes de qualquer conferência de senha (não gasta tentativa)
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', item)), 'senha-errada', 'teste pago', 'cancelar_item', null);
  assert r->>'error' = 'pago', 'pago antes de conferir a senha';

  -- balcão pago: o KDS continua cancelando (decisão do Joaquim, opção c)
  insert into orders (store_id, order_type, status, payment_details) values
    (s, 'counter', 'preparing', jsonb_build_object('payment_id', 'pg200b', 'total', 10, 'methods', jsonb_build_array(jsonb_build_object('method', 'PIX', 'amount', 10)))) returning id into ped_b;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped_b, prod, 1, 'preparing', 10, s) returning id into item_b;
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', item_b)), 'pw-ger', 'teste balcao pago', 'cancelar_item', null);
  assert (r->>'success')::boolean, 'balcão pago: o KDS cancela como hoje: ' || r::text;
  assert (select status from order_items where id = item_b) = 'canceled';

  insert into orders (store_id, table_id, order_type, status) values (s, mesa, 'table', 'pending') returning id into ped2;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped2, prod, 1, 'pending', 10, s) returning id into item2;
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', item2)), 'pw-ger', 'teste aberto', 'cancelar_item', 'Gar200');
  assert (r->>'success')::boolean, 'pedido aberto continua cancelando: ' || r::text;
  assert (select status from order_items where id = item2) = 'canceled';

  -- ---------- F-23: esgotar pela matriz (v2 por uuid, v3 por token) ----------
  -- sem valor salvo na matriz: só dono e gerente (como antes); caixa e garçom não
  assert set_product_sold_out_v2(s, prod, true, dono), 'dono esgota (v2)';
  assert set_product_sold_out_v2(s, prod, false, ger), 'gerente esgota (v2)';
  begin perform set_product_sold_out_v2(s, prod, true, cx); assert false, 'caixa sem a matriz não esgota (v2)'; exception when others then if sqlerrm like 'caixa%' then raise; end if; end;
  begin perform set_product_sold_out_v2(s, prod, true, gar); assert false, 'garçom sem a matriz não esgota (v2)'; exception when others then if sqlerrm like 'garçom%' then raise; end if; end;
  begin perform set_product_sold_out_v2(s, prod, true, null); assert false, 'sem operador não esgota (v2)'; exception when others then if sqlerrm like 'sem operador%' then raise; end if; end;
  begin perform set_product_sold_out_v2(s, prod, true, outro); assert false, 'dono de outra loja não esgota (v2)'; exception when others then if sqlerrm like 'dono de outra%' then raise; end if; end;
  begin perform set_product_sold_out_v3(s, prod, true, 'tk200cx'); assert false, 'caixa sem a matriz não esgota (v3)'; exception when others then if sqlerrm like 'caixa%' then raise; end if; end;
  assert set_product_sold_out_v3(s, prod, true, 'tk200ger'), 'gerente esgota (v3)';
  assert set_product_sold_out_v3(s, prod, false, 'tk200dono'), 'dono esgota (v3)';

  -- matriz liga "esgotar" para o caixa e desliga para o gerente
  update stores set config = jsonb_build_object('role_permissions', jsonb_build_object('cashier', jsonb_build_object('esgotar', true), 'manager', jsonb_build_object('esgotar', false))) where id = s;
  assert set_product_sold_out_v2(s, prod, true, cx), 'F-23: caixa com a matriz ligada esgota (v2)';
  assert (select sold_out from products where id = prod), 'o produto ficou esgotado';
  assert set_product_sold_out_v3(s, prod, false, 'tk200cx'), 'F-23: caixa com a matriz ligada esgota (v3)';
  begin perform set_product_sold_out_v2(s, prod, true, ger); assert false, 'F-23: gerente com a matriz desligada não esgota (v2)'; exception when others then if sqlerrm like 'F-23%' then raise; end if; end;
  begin perform set_product_sold_out_v3(s, prod, true, 'tk200ger'); assert false, 'F-23: gerente com a matriz desligada não esgota (v3)'; exception when others then if sqlerrm like 'F-23%' then raise; end if; end;
  begin perform set_product_sold_out_v3(s, prod, true, 'tk200gar'); assert false, 'garçom sem a matriz não esgota (v3)'; exception when others then if sqlerrm like 'garçom%' then raise; end if; end;
  begin perform set_product_sold_out_v3(s, prod, true, 'tk200outro'); assert false, 'sessão de outra loja não esgota (v3)'; exception when others then if sqlerrm like 'sessão%' then raise; end if; end;
  begin perform set_product_sold_out_v3(s, prod, true, null); assert false, 'sem token não esgota (v3)'; exception when others then if sqlerrm like 'sem token%' then raise; end if; end;
  assert set_product_sold_out_v3(s, prod, true, 'tk200dono'), 'dono sempre esgota';

  update products set sold_out = false where id = prod;

  -- ---------- F-28: o histórico diz se a venda tem nota autorizada ----------
  insert into orders (store_id, table_id, order_type, status, created_at, payment_details) values
    (s, mesa, 'table', 'delivered', now(), jsonb_build_object('payment_id', 'pg200n', 'total', 10, 'emitir_nota', true, 'methods', jsonb_build_array(jsonb_build_object('method', 'PIX', 'amount', 10)))) returning id into nota_ped;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (nota_ped, prod, 1, 'delivered', 10, s);
  h := fetch_sales_history_secure(s, now() - interval '1 day', now() + interval '1 day', 'tk-hist');
  assert (select bool_and((x->>'nota_autorizada')::boolean = false) from jsonb_array_elements(h) x), 'sem nota: nota_autorizada=false (inclusive marcada com emitir_nota)';
  insert into fiscal_notas (store_id, order_id, modelo, ambiente, status) values (s, nota_ped, '65', 'homologacao', 'rejeitada');
  h := fetch_sales_history_secure(s, now() - interval '1 day', now() + interval '1 day', 'tk-hist');
  assert (select (x->>'nota_autorizada')::boolean from jsonb_array_elements(h) x where x->>'id' = nota_ped::text) = false, 'nota rejeitada não vale';
  insert into fiscal_notas (store_id, order_id, modelo, ambiente, status) values (s, nota_ped, '65', 'homologacao', 'autorizada');
  h := fetch_sales_history_secure(s, now() - interval '1 day', now() + interval '1 day', 'tk-hist');
  assert (select (x->>'nota_autorizada')::boolean from jsonb_array_elements(h) x where x->>'id' = nota_ped::text) = true, 'F-28: nota autorizada vale';
  assert (select count(*) from jsonb_array_elements(h) x) = 2, 'o histórico traz as 2 vendas pagas (sem duplicar por nota)';
  raise notice 'contagens_e_permissao_201: ok';
end $$;
rollback;
