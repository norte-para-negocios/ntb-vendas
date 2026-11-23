-- Teste da 201 (ticket 39, F-25): a resposta "sem_permissao" do cancelamento com senha NÃO diz quem é o dono da senha.
-- Roda dentro de BEGIN ... ROLLBACK; nada fica no banco.
-- Uso: docker exec -i ntb-vendas-local-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/sem_permissao_sem_nome_201.sql
begin;
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000a201';
  ger uuid; gar uuid; mesa uuid; cat uuid; prod uuid; ped uuid; item uuid; item2 uuid; r jsonb;
begin
  insert into stores (id, name, slug, config) values (s, 'T201', 't201', '{}');
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Ger201', 'ger@t201', 'pw-ger-201', 'manager', '{}') returning id into ger;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Gar201', 'gar@t201', 'pw-gar-201', 'waiter', '{"tables":true}') returning id into gar;
  insert into tables (store_id, number) values (s, 1) returning id into mesa;
  insert into categories (store_id, name) values (s, 'C201') returning id into cat;
  insert into products (store_id, category_id, name, price) values (s, cat, 'P201', 10) returning id into prod;
  insert into orders (store_id, table_id, order_type, status) values (s, mesa, 'table', 'preparing') returning id into ped;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into item;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'preparing', 10, s) returning id into item2;

  -- cancelar_itens_v3: senha de quem não pode (garçom) => sem_permissao, SEM nome e SEM cargo
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', item)), 'pw-gar-201', 'teste f25', 'cancelar_item', null);
  assert (r->>'success')::boolean = false and r->>'error' = 'sem_permissao', 'v3: garçom deveria receber sem_permissao: ' || r::text;
  assert not (r ? 'name') and not (r ? 'role'), 'F-25 v3: sem_permissao não pode devolver nome nem cargo: ' || r::text;
  assert (select status from order_items where id = item) = 'preparing', 'v3: o item continua';

  -- função antiga (ainda na chave anônima): mesma regra
  r := cancel_order_items_autorizado_secure(array[item], 'pw-gar-201', 'teste f25', 'cancelar_item', null);
  assert (r->>'success')::boolean = false and r->>'error' = 'sem_permissao', 'antiga: garçom deveria receber sem_permissao: ' || r::text;
  assert not (r ? 'name') and not (r ? 'role'), 'F-25 antiga: sem_permissao não pode devolver nome nem cargo: ' || r::text;

  -- o que não mudou: senha errada segue "invalid"; quem pode (gerente) cancela e a resposta de sucesso segue com nome e cargo
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', item)), 'senha-errada', 'teste f25', 'cancelar_item', null);
  assert r->>'error' = 'invalid', 'senha errada segue invalid: ' || r::text;
  r := cancelar_itens_v3(jsonb_build_array(jsonb_build_object('id', item)), 'pw-ger-201', 'teste f25', 'cancelar_item', 'Gar201');
  assert (r->>'success')::boolean = true and r->>'name' = 'Ger201' and r->>'role' = 'manager', 'v3: gerente cancela e a resposta de sucesso segue com nome e cargo: ' || r::text;
  assert (select status from order_items where id = item) = 'canceled', 'v3: o item foi cancelado';
  assert (select details->>'autorizado_por' from cash_shift_audit_events where store_id = s and event_type = 'item_cancelado' limit 1) = 'Ger201', 'auditoria segue com autorizado_por';
  r := cancel_order_items_autorizado_secure(array[item2], 'pw-ger-201', 'teste f25', 'cancelar_item', null);
  assert (r->>'success')::boolean = true and r->>'name' = 'Ger201', 'antiga: gerente cancela: ' || r::text;
end $$;
rollback;
select 'sem_permissao_sem_nome_201: ok' as resultado;
