-- Teste da 198 (o servidor prova quem chama pelo token de sessão). Roda dentro de BEGIN ... ROLLBACK; nada fica no banco.
-- Uso: docker exec -i ntb-vendas-local-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/prova_quem_chama_198.sql
begin;
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000a197'; s2 uuid := '00000000-0000-0000-0000-00000000b197';
  dono uuid; ger uuid; gar uuid; cx uuid; cx2 uuid; outro uuid;
  mesa uuid; mesa2 uuid; alvo uuid; prod uuid; cat uuid; ped uuid; item uuid; turno uuid;
  r jsonb; ok boolean; v_prova text; v_tok text;
begin
  insert into stores (id, name, slug, config) values (s, 'T197', 't197', '{"modules":{"caixa":true}}'), (s2, 'T197b', 't197b', '{}');
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Dono197', 'dono@t197', 'pw-dono', 'owner', '{}') returning id into dono;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Ger197', 'ger@t197', 'pw-ger', 'manager', '{}') returning id into ger;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Gar197', 'gar@t197', 'pw-gar', 'waiter', '{"tables":true}') returning id into gar;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Cx197', 'cx@t197', 'pw-cx', 'cashier', '{"caixa":true}') returning id into cx;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Cx2197', 'cx2@t197', 'pw-cx2', 'cashier', '{"caixa":true}') returning id into cx2;
  insert into store_users (store_id, name, email, password, role, permissions) values (s2, 'Outro197', 'o@t197', 'pw-o', 'owner', '{}') returning id into outro;
  insert into sessoes_app (token, tipo, user_id, store_id) values
    ('tk197dono', 'loja', dono, s), ('tk197ger', 'loja', ger, s), ('tk197gar', 'loja', gar, s), ('tk197cx', 'loja', cx, s), ('tk197cx2', 'loja', cx2, s),
    ('tk197outro', 'loja', outro, s2), ('tk197adm', 'admin', gen_random_uuid(), null);
  insert into tables (store_id, number) values (s, 1) returning id into mesa;
  insert into tables (store_id, number) values (s, 2) returning id into alvo;
  insert into tables (store_id, number) values (s, 3) returning id into mesa2;
  insert into categories (store_id, name) values (s, 'C197') returning id into cat;
  insert into products (store_id, category_id, name, price) values (s, cat, 'P197', 10) returning id into prod;

  -- ---------- taxa de serviço ----------
  begin perform toggle_service_fee_secure(mesa, true, null); assert false, 'taxa sem token deveria recusar'; exception when others then if sqlerrm like 'taxa%' then raise; end if; end;
  begin perform toggle_service_fee_secure(mesa, true, 'tk197outro'); assert false, 'taxa com sessão de outra loja deveria recusar'; exception when others then if sqlerrm like 'taxa%' then raise; end if; end;
  perform toggle_service_fee_secure(mesa, true, 'tk197gar');
  assert (select service_fee_removed from tables where id = mesa), 'garçom logado tira a taxa (como a tela deixa)';

  -- ---------- cancelar item / trocar mesa ----------
  insert into orders (store_id, table_id, order_type, status) values (s, mesa, 'table', 'pending') returning id into ped;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'pending', 10, s) returning id into item;
  r := cancel_order_item_v2(item, ger, 'x', 'teste', 'cancelar_item', null);
  assert (r->>'success')::boolean = false, 'uuid do gerente sem token deveria recusar';
  r := cancel_order_item_v2(item, ger, 'x', 'teste', 'cancelar_item', 'tk197gar');
  assert (r->>'success')::boolean = false, 'garçom com token e uuid do gerente deveria recusar';
  r := cancel_order_item_v2(item, gar, 'x', 'teste', 'cancelar_item', 'tk197gar');
  assert (r->>'success')::boolean = false, 'garçom (sem permissão na matriz) deveria recusar';
  assert (select status from order_items where id = item) <> 'canceled', 'item não podia ter sido cancelado';
  r := cancel_order_item_v2(item, ger, 'x', 'teste', 'cancelar_item', 'tk197ger');
  assert (r->>'success')::boolean = true, 'gerente com o próprio token cancela';
  assert (select status from order_items where id = item) = 'canceled', 'item deveria estar cancelado';

  r := move_table_v2(mesa, alvo, ger, null);
  assert (r->>'success')::boolean = false, 'trocar mesa com uuid do gerente sem token deveria recusar';
  r := move_table_v2(mesa, alvo, gar, 'tk197gar');
  assert (r->>'success')::boolean = false, 'garçom não troca mesa';
  r := move_table_v2(mesa, alvo, ger, 'tk197outro');
  assert (r->>'success')::boolean = false, 'sessão de outra loja não troca mesa';

  -- ---------- turno de caixa ----------
  r := open_cash_shift_secure(s, cx, 50, 'x', null);
  assert (r->>'success')::boolean = false, 'abrir turno sem token deveria recusar';
  r := open_cash_shift_secure(s, gar, 50, 'x', 'tk197gar');
  assert (r->>'success')::boolean = false, 'garçom não abre turno';
  r := open_cash_shift_secure(s, cx2, 50, 'x', 'tk197cx');
  assert (r->>'success')::boolean = false, 'caixa não abre turno em nome de outro';
  r := open_cash_shift_secure(s, cx, 50, 'x', 'tk197cx');
  assert (r->>'success')::boolean = true, 'caixa abre o próprio turno: ' || r::text;
  turno := (r->>'id')::uuid;
  r := close_cash_shift_secure(turno, 50, null, 100, null, null);
  assert (r->>'success')::boolean = false, 'fechar turno sem token deveria recusar';
  r := close_cash_shift_secure(turno, 50, null, 100, null, 'tk197gar');
  assert (r->>'success')::boolean = false, 'garçom não fecha turno de outro';
  r := close_cash_shift_secure(turno, 50, null, 100, null, 'tk197cx2');
  assert (r->>'success')::boolean = false, 'outro caixa não fecha o turno alheio';
  assert (select status from cash_shifts where id = turno) = 'open', 'turno ainda aberto';
  r := close_cash_shift_secure(turno, 50, null, 100, null, 'tk197cx');
  assert (r->>'success')::boolean = true, 'dono do turno fecha: ' || r::text;
  r := open_cash_shift_secure(s, ger, 10, 'x', 'tk197ger');
  assert (r->>'success')::boolean = false, 'gerente sem a chave caixa não abre turno (como a aba)';
  r := open_cash_shift_secure(s, dono, 10, 'x', 'tk197dono');
  assert (r->>'success')::boolean = true, 'dono abre turno';
  turno := (r->>'id')::uuid;
  r := close_cash_shift_secure(turno, 10, null, 100, null, 'tk197ger');
  assert (r->>'success')::boolean = true, 'gerente fecha turno de outra pessoa: ' || r::text;

  -- ---------- cortesia ----------
  insert into orders (store_id, table_id, order_type, status) values (s, mesa2, 'table', 'pending') returning id into ped;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'pending', 10, s);
  r := close_table_orders_v2(mesa2, 'COURTESY', '{"total":10,"methods":[{"method":"COURTESY","amount":10}]}', gar, null);
  assert (r->>'success')::boolean = false, 'cortesia sem token deveria recusar';
  r := close_table_orders_v2(mesa2, 'COURTESY', '{"total":10,"methods":[{"method":"COURTESY","amount":10}]}', gar, 'tk197gar');
  assert (r->>'success')::boolean = false, 'garçom não dá cortesia';
  r := close_table_orders_v2(mesa2, 'COURTESY', '{"total":10,"methods":[{"method":"COURTESY","amount":10}]}', ger, 'tk197ger');
  assert (r->>'success')::boolean = false, 'gerente sem a chave caixa não dá cortesia (loja com módulo Caixa)';
  r := close_table_orders_v2(mesa2, 'COURTESY', '{"total":10,"methods":[{"method":"COURTESY","amount":10}]}', cx, 'tk197cx');
  assert (r->>'success')::boolean = true, 'caixa dá cortesia: ' || r::text;
  assert not has_function_privilege('anon', 'public.close_table_orders_secure(uuid,text,jsonb)', 'execute'), 'close_table_orders_secure ainda aberta à anon';

  -- ---------- lançar pedido no nome de outra pessoa ----------
  r := create_order_secure(mesa, s, 'table', null, jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1, 'notes', '', 'option_ids', '[]'::jsonb)), 'garcom', 'Ger197', null, null);
  assert (r->>'success')::boolean = false, 'pedido no nome do gerente sem prova deveria recusar';
  r := create_order_secure(mesa, s, 'table', null, jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1, 'notes', '', 'option_ids', '[]'::jsonb)), 'garcom', 'Ger197', 'tk197gar', null);
  assert (r->>'success')::boolean = false, 'pedido no nome do gerente com token do garçom deveria recusar';
  r := create_order_secure(mesa, s, 'table', null, jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1, 'notes', '', 'option_ids', '[]'::jsonb)), 'garcom', 'Gar197', 'tk197gar', null);
  assert (r->>'success')::boolean = true, 'garçom lança no próprio nome: ' || r::text;
  r := create_order_secure(mesa, s, 'table', null, jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1, 'notes', '', 'option_ids', '[]'::jsonb)), 'garcom', 'Nome Livre', null, null);
  assert (r->>'success')::boolean = true, 'nome que não é da equipe não precisa de prova: ' || r::text;
  r := create_order_secure(mesa, s, 'table', null, jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1, 'notes', '', 'option_ids', '[]'::jsonb)), 'cliente', null, null, null);
  assert (r->>'success')::boolean = true, 'cliente do QR segue sem login: ' || r::text;
  -- prova pela senha (modo Aberto): a conferência devolve a prova; ela vale só para aquela pessoa
  r := verify_store_staff_password_secure(s, 'pw-ger');
  assert (r->>'success')::boolean = true and r->>'prova' is not null, 'a conferência de senha devolve a prova';
  v_prova := r->>'prova';
  r := create_order_secure(mesa, s, 'table', null, jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1, 'notes', '', 'option_ids', '[]'::jsonb)), 'garcom', 'Ger197', null, v_prova);
  assert (r->>'success')::boolean = true, 'prova do gerente vale para o gerente: ' || r::text;
  r := create_order_secure(mesa, s, 'table', null, jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1, 'notes', '', 'option_ids', '[]'::jsonb)), 'garcom', 'Dono197', null, v_prova);
  assert (r->>'success')::boolean = false, 'prova do gerente não vale para o dono';
  r := create_order_secure(mesa, s2, 'table', null, jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1, 'notes', '', 'option_ids', '[]'::jsonb)), 'garcom', 'Ger197', null, v_prova);
  assert (r->>'success')::boolean = false, 'prova de uma loja não vale em outra';
  assert not has_function_privilege('anon', 'public._create_order_secure_base(uuid,uuid,text,text,jsonb,text,text)', 'execute'), 'base da create_order aberta à anon';
  assert not exists (select 1 from sessoes_app where token = v_prova), 'a prova não pode ser sessão';
end $$;
rollback;
