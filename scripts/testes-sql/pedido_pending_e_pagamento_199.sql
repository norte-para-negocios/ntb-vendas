-- Teste da 199 (pedido pending só do mesmo dia; relatórios pela data do pagamento). Roda dentro de BEGIN ... ROLLBACK; nada fica no banco.
-- Uso: docker exec -i ntb-vendas-local-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/pedido_pending_e_pagamento_199.sql
begin;
insert into sessoes_app (token, tipo, user_id) values ('tk-hist', 'admin', gen_random_uuid());
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000a198';
  dono uuid; mesa uuid; mesa2 uuid; cat uuid; prod uuid;
  velho uuid; novo uuid; novo2 uuid; r jsonb; h jsonb; n int;
  itens jsonb;
begin
  insert into stores (id, name, slug, config) values (s, 'T198', 't198', '{}');
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Dono198', 'dono@t198', 'pw-dono', 'owner', '{}') returning id into dono;
  insert into sessoes_app (token, tipo, user_id, store_id) values ('tk198dono', 'loja', dono, s);
  insert into tables (store_id, number) values (s, 1) returning id into mesa;
  insert into tables (store_id, number) values (s, 2) returning id into mesa2;
  insert into categories (store_id, name) values (s, 'C198') returning id into cat;
  insert into products (store_id, category_id, name, price) values (s, cat, 'P198', 10) returning id into prod;
  itens := jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1));

  -- ---------- F-02: pending de 3 dias atrás NÃO é reaproveitado ----------
  insert into orders (store_id, table_id, order_type, status, created_at) values (s, mesa, 'table', 'pending', now() - interval '3 days') returning id into velho;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (velho, prod, 1, 'pending', 10, s);
  r := create_order_secure(mesa, s, 'table', 'x', itens, 'cliente', null);
  assert (r->>'success')::boolean, 'lançar item deveria funcionar: ' || r::text;
  novo := (r->>'order_id')::uuid;
  assert novo <> velho, 'o item de hoje não pode cair no pedido de 3 dias atrás';
  assert (select (created_at at time zone 'America/Sao_Paulo')::date from orders where id = novo) = (now() at time zone 'America/Sao_Paulo')::date, 'o pedido novo é de hoje';
  assert (select status from orders where id = velho) = 'pending', 'o pedido velho continua aberto na mesa';
  assert (select count(*) from order_items where order_id = velho) = 1, 'o pedido velho não ganhou item';

  -- mesmo dia: reaproveita
  r := create_order_secure(mesa, s, 'table', 'x', itens, 'cliente', null);
  novo2 := (r->>'order_id')::uuid;
  assert novo2 = novo, 'segundo lançamento de hoje reaproveita o pedido de hoje';
  assert (select count(*) from order_items where order_id = novo) = 2;
  assert (select total from orders where id = novo) = 20, 'total do pedido de hoje = 2 itens';

  -- ---------- fechamento grava o instante do pagamento ----------
  r := _close_table_orders_v2_base(mesa, 'PIX', jsonb_build_object('payment_id', 'pg198a', 'total', 30, 'methods', jsonb_build_array(jsonb_build_object('method', 'PIX', 'amount', 30))), dono, 'tk198dono');
  assert (r->>'success')::boolean and (r->>'fechados')::int = 2, 'a mesa fecha os 2 pedidos abertos: ' || r::text;
  assert (select count(*) from orders where table_id = mesa and payment_details ? 'pago_em') = 2, 'os 2 pedidos gravam pago_em';
  assert (select count(distinct payment_details->>'pago_em') from orders where table_id = mesa) = 1, 'mesmo instante nos dois pedidos da conta';

  -- relatório de HOJE traz a conta inteira (os 2 pedidos), uma vez; o dia da abertura do pedido velho não traz nada
  h := fetch_sales_history_secure(s, date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo', (date_trunc('day', now() at time zone 'America/Sao_Paulo') + interval '1 day - 1 second') at time zone 'America/Sao_Paulo', 'tk-hist');
  assert jsonb_array_length(h) = 2, 'hoje: os 2 pedidos da conta, achei ' || jsonb_array_length(h);
  assert (select count(distinct x->>'pago_em_conta') from jsonb_array_elements(h) x) = 1, 'a conta tem um instante só';
  h := fetch_sales_history_secure(s, now() - interval '3 days 12 hours', now() - interval '2 days 12 hours', 'tk-hist');
  assert jsonb_array_length(h) = 0, 'o dia em que o pedido velho abriu não conta a venda paga hoje';

  -- ---------- F-02 com pago_em: pedido aberto em 18/11, pago em 21/11 ----------
  insert into orders (store_id, table_id, order_type, status, created_at, payment_details) values
    (s, mesa2, 'table', 'delivered', '2026-11-18T15:00:00Z', jsonb_build_object('payment_id', 'pg198b', 'total', 50, 'pago_em', '2026-11-21T15:00:00Z', 'methods', jsonb_build_array(jsonb_build_object('method', 'PIX', 'amount', 50))));
  assert jsonb_array_length(fetch_sales_history_secure(s, '2026-11-21T03:00:00Z', '2026-11-22T02:59:59Z', 'tk-hist')) = 1, 'a venda é do dia 21/11 (pagamento)';
  assert jsonb_array_length(fetch_sales_history_secure(s, '2026-11-18T03:00:00Z', '2026-11-19T02:59:59Z', 'tk-hist')) = 0, 'e não do dia 18/11 (abertura)';

  -- ---------- F-03: virada do mês (21h de 31/10 em São Paulo = 00h de 01/11 em UTC) ----------
  insert into orders (store_id, order_type, status, created_at, payment_details) values
    (s, 'counter', 'delivered', '2026-11-01T00:00:00Z', jsonb_build_object('payment_id', 'pg198c', 'total', 8, 'methods', jsonb_build_array(jsonb_build_object('method', 'PIX', 'amount', 8))));
  assert jsonb_array_length(fetch_sales_history_secure(s, '2026-10-01T03:00:00Z', '2026-11-01T02:59:59.999Z', 'tk-hist')) = 1, 'outubro (SP) tem a venda das 21h de 31/10';
  assert jsonb_array_length(fetch_sales_history_secure(s, '2026-11-01T03:00:00Z', '2026-11-02T02:59:59.999Z', 'tk-hist')) = 0, 'o dia 01/11 (SP) não a recebe';

  -- ---------- F-04: conta com pedidos em dois dias entra uma vez só ----------
  insert into orders (store_id, table_id, order_type, status, created_at, payment_details) values
    (s, mesa, 'table', 'delivered', '2026-10-01T22:00:00Z', jsonb_build_object('payment_id', 'pg198d', 'total', 65, 'methods', jsonb_build_array(jsonb_build_object('method', 'PIX', 'amount', 65)))),
    (s, mesa, 'table', 'delivered', '2026-10-02T15:00:00Z', jsonb_build_object('payment_id', 'pg198d', 'total', 65, 'methods', jsonb_build_array(jsonb_build_object('method', 'PIX', 'amount', 65))));
  assert jsonb_array_length(fetch_sales_history_secure(s, '2026-10-02T03:00:00Z', '2026-10-03T02:59:59Z', 'tk-hist')) = 0, 'dia 02/10 não conta a conta aberta em 01/10 (sem pago_em: vale o pedido mais antigo)';
  h := fetch_sales_history_secure(s, '2026-10-01T03:00:00Z', '2026-10-02T02:59:59Z', 'tk-hist');
  assert jsonb_array_length(h) = 2, 'dia 01/10 traz a conta inteira (2 pedidos)';

  -- sem janela: devolve tudo, uma conta por instante (ordem do mais novo para o mais antigo)
  n := jsonb_array_length(fetch_sales_history_secure(s, null, null, 'tk-hist'));
  assert n = 2 + 1 + 1 + 2, 'sem janela: 2 (hoje) + 1 (21/11) + 1 (31/10) + 2 (01/10) = 6, achei ' || n;

  -- pago_em com lixo não derruba a consulta
  insert into orders (store_id, order_type, status, created_at, payment_details) values
    (s, 'counter', 'delivered', '2026-09-10T15:00:00Z', jsonb_build_object('payment_id', 'pg198e', 'total', 5, 'pago_em', 'lixo', 'methods', jsonb_build_array(jsonb_build_object('method', 'PIX', 'amount', 5))));
  assert jsonb_array_length(fetch_sales_history_secure(s, '2026-09-10T03:00:00Z', '2026-09-11T02:59:59Z', 'tk-hist')) = 1, 'pago_em inválido vale o dia do pedido';
end $$;
rollback;
