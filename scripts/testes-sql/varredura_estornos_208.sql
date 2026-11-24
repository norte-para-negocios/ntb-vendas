-- Teste da 208 (revisão Vendas, A9): varrer_estornos_faltando_secure enfileira o estorno que o gatilho deixou de gravar (o gatilho engole erro).
-- Só o que foi cancelado DEPOIS de a baixa existir; cancelamento anterior à baixa nunca entra (a baixa já saiu sem esse item). Roda em BEGIN ... ROLLBACK.
-- Uso: docker exec -i ntb-vendas-local-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/varredura_estornos_208.sql
begin;
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000a208'; s2 uuid := '00000000-0000-0000-0000-00000000b208'; dono uuid; mesa uuid; cat uuid; prod uuid;
  ped uuid; ped2 uuid; ped3 uuid; i_antes uuid; i_depois uuid; i_normal uuid; i_viva uuid; i_outra uuid; n int; t_dono text := 'tk208dono';
begin
  insert into stores (id, name, slug, config) values (s, 'T208', 't208', '{}'), (s2, 'T208b', 't208b', '{}');
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Dono208', 'dono@t208', 'pw-dono208', 'owner', '{}') returning id into dono;
  insert into sessoes_app (token, tipo, user_id, store_id) values (t_dono, 'loja', dono, s);
  insert into tables (store_id, number) values (s, 1) returning id into mesa;
  insert into categories (store_id, name) values (s, 'C208') returning id into cat;
  insert into products (store_id, category_id, name, price) values (s, cat, 'P208', 10) returning id into prod;
  insert into orders (store_id, table_id, order_type, status) values (s, mesa, 'table', 'accepted') returning id into ped;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'pending', 10, s) returning id into i_antes;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'pending', 10, s) returning id into i_depois;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'pending', 10, s) returning id into i_normal;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'pending', 10, s) returning id into i_viva;

  -- cancelado ANTES da baixa: o gatilho não enfileira (não há baixa) e a varredura também não
  perform cancel_order_item_v2(i_antes, dono, 'x', 'antes da baixa', 'cancelar_item', t_dono);
  insert into integracao_baixas (store_id, order_id, rotulo, status, created_at) values (s, ped, 'Mesa 1', 'ok', now() + interval '1 second');
  -- depois da baixa: um normal (o gatilho enfileira) e um cujo gatilho falhou (simulado: gatilho desligado)
  perform cancel_order_item_v2(i_normal, dono, 'x', 'depois normal', 'cancelar_item', t_dono);
  alter table order_items disable trigger trg_estorno_fila_item;
  perform cancel_order_item_v2(i_depois, dono, 'x', 'depois sem gatilho', 'cancelar_item', t_dono);
  alter table order_items enable trigger trg_estorno_fila_item;
  -- o audit só vale depois da baixa: empurra a hora dos eventos para depois da baixa
  update cash_shift_audit_events set created_at = now() + interval '5 seconds' where store_id = s and details->>'motivo' in ('depois normal', 'depois sem gatilho');
  assert (select count(*) from integracao_estornos where item_id = i_normal) = 1, 'o gatilho deveria ter enfileirado o item normal';
  assert (select count(*) from integracao_estornos where item_id = i_depois) = 0, 'sem gatilho não deveria haver linha ainda';

  n := varrer_estornos_faltando_secure(s);
  assert n = 1, 'a varredura deveria enfileirar exatamente 1 item, enfileirou ' || n;
  assert (select count(*) from integracao_estornos where item_id = i_depois and tipo = 'item' and status = 'pending') = 1, 'item cancelado sem gatilho não foi enfileirado';
  assert (select count(*) from integracao_estornos where item_id = i_antes) = 0, 'item cancelado ANTES da baixa foi enfileirado';
  assert (select count(*) from integracao_estornos where item_id = i_viva) = 0, 'item vivo foi enfileirado';
  assert (select count(*) from integracao_estornos where item_id = i_normal) = 1, 'item normal duplicou';
  n := varrer_estornos_faltando_secure(s);
  assert n = 0, 'a segunda varredura não deveria achar nada, achou ' || n;

  -- pedido cancelado depois da baixa, sem gatilho
  insert into orders (store_id, table_id, order_type, status) values (s, mesa, 'table', 'accepted') returning id into ped2;
  insert into integracao_baixas (store_id, order_id, rotulo, status, created_at) values (s, ped2, 'Mesa 1', 'ok', now() - interval '1 hour');
  alter table orders disable trigger trg_estorno_fila_pedido;
  update orders set status = 'canceled', updated_at = now() where id = ped2;
  alter table orders enable trigger trg_estorno_fila_pedido;
  assert (select count(*) from integracao_estornos where order_id = ped2) = 0, 'sem gatilho não deveria haver linha do pedido';
  n := varrer_estornos_faltando_secure(null);
  assert n >= 1, 'a varredura geral deveria achar o pedido';
  assert (select count(*) from integracao_estornos where order_id = ped2 and tipo = 'pedido') = 1, 'pedido cancelado sem gatilho não foi enfileirado';
  -- pedido cancelado antes da baixa: nada
  insert into orders (store_id, table_id, order_type, status, updated_at) values (s, mesa, 'table', 'canceled', now() - interval '2 hours') returning id into ped3;
  insert into integracao_baixas (store_id, order_id, rotulo, status, created_at) values (s, ped3, 'Mesa 1', 'ok', now() - interval '1 hour');
  perform varrer_estornos_faltando_secure(s);
  assert (select count(*) from integracao_estornos where order_id = ped3) = 0, 'pedido cancelado ANTES da baixa foi enfileirado';
  -- a varredura de outra loja não mexe nesta
  assert (select count(*) from integracao_estornos where store_id = s2) = 0, 'mexeu em outra loja';
  -- só o servidor chama
  assert not has_function_privilege('anon', 'public.varrer_estornos_faltando_secure(uuid)', 'execute'), 'anon executa a varredura';
  assert not has_function_privilege('authenticated', 'public.varrer_estornos_faltando_secure(uuid)', 'execute'), 'authenticated executa a varredura';
  raise notice '208 VARREDURA DE ESTORNOS OK';
end $$;
rollback;
