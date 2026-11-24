-- Teste da 203 (revisão Vendas, C2): fetch_sales_history_secure exige sessão da loja, não devolve o PIN da mesa e só dá o custo do produto a dono/gerente.
-- Roda dentro de BEGIN ... ROLLBACK; nada fica no banco.
-- Uso: docker exec -i ntb-vendas-local-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/historico_com_sessao_203.sql
begin;
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000a203'; s2 uuid := '00000000-0000-0000-0000-00000000b203';
  dono uuid; ger uuid; cx uuid; gar uuid; op uuid; mesa uuid; cat uuid; prod uuid; ped uuid;
  t_dono text := 'tk203dono'; t_ger text := 'tk203ger'; t_cx text := 'tk203cx'; t_gar text := 'tk203gar'; t_op text := 'tk203open'; t_adm text := 'tk203adm'; t_outra text := 'tk203outra';
  r jsonb; o jsonb;
begin
  insert into stores (id, name, slug) values (s, 'T203', 't203'), (s2, 'T203b', 't203b');
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'dono', 'dono@t203', 'sx1', 'owner', '{}') returning id into dono;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'ger', 'ger@t203', 'sx2', 'manager', '{}') returning id into ger;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'cx', 'cx@t203', 'sx3', 'cashier', '{}') returning id into cx;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'gar', 'gar@t203', 'sx4', 'waiter', '{}') returning id into gar;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'aberto', 'ab@t203', 'sx5', 'open', '{}') returning id into op;
  insert into store_users (store_id, name, email, password, role, permissions) values (s2, 'outra', 'o@t203', 'sx6', 'owner', '{}');
  insert into sessoes_app (token, tipo, user_id, store_id) values (t_dono, 'loja', dono, s), (t_ger, 'loja', ger, s), (t_cx, 'loja', cx, s), (t_gar, 'loja', gar, s), (t_op, 'loja', op, s), (t_adm, 'admin', gen_random_uuid(), null),
    (t_outra, 'loja', (select id from store_users where email = 'o@t203'), s2);
  insert into tables (store_id, number, pin) values (s, 7, '4321') returning id into mesa;
  insert into categories (store_id, name) values (s, 'C203') returning id into cat;
  insert into products (store_id, category_id, name, price, cost_price) values (s, cat, 'P203', 10, 3.5) returning id into prod;
  insert into orders (store_id, table_id, status, order_type, total, customer_name, payment_details)
    values (s, mesa, 'delivered', 'table', 10, 'Cliente Fulano', jsonb_build_object('payment_id', 'pg203', 'paid_at', now()::text, 'methods', jsonb_build_array(jsonb_build_object('method', 'PIX', 'amount', 10)))) returning id into ped;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'delivered', 10, s);

  -- a versão sem token (aberta à chave anônima) não existe mais
  assert to_regprocedure('public.fetch_sales_history_secure(uuid, timestamptz, timestamptz)') is null, 'a versão sem token ainda existe';
  -- sem sessão / sessão de outra loja / sessão vencida: recusa
  begin perform fetch_sales_history_secure(s, null, null, null); assert false, 'sem token passou'; exception when others then assert sqlerrm = 'sessao', sqlerrm; end;
  begin perform fetch_sales_history_secure(s, null, null, 'inexistente'); assert false, 'token inexistente passou'; exception when others then assert sqlerrm = 'sessao', sqlerrm; end;
  begin perform fetch_sales_history_secure(s, null, null, t_outra); assert false, 'dono de outra loja passou'; exception when others then assert sqlerrm = 'sessao', sqlerrm; end;
  update sessoes_app set expira_em = now() - interval '1 minute' where token = t_gar;
  begin perform fetch_sales_history_secure(s, null, null, t_gar); assert false, 'sessão vencida passou'; exception when others then assert sqlerrm = 'sessao', sqlerrm; end;
  update sessoes_app set expira_em = now() + interval '1 day' where token = t_gar;

  -- dono, gerente e Master: veem o custo; ninguém vê o PIN da mesa
  foreach r in array array[fetch_sales_history_secure(s, null, null, t_dono), fetch_sales_history_secure(s, null, null, t_ger), fetch_sales_history_secure(s, null, null, t_adm)] loop
    o := r->0;
    assert o is not null, 'gestor deveria ver a venda';
    assert o->'tables' ? 'pin' is false and o->'tables' ? 'pin_attempts' is false and o->'tables' ? 'pin_locked_until' is false, 'PIN da mesa vazou: ' || (o->'tables')::text;
    assert (o->'tables'->>'number')::int = 7, 'mesa sem número';
    assert (o->'order_items'->0->'product'->>'cost_price')::numeric = 3.5, 'gestor deveria ver o custo';
    assert o->>'customer_name' = 'Cliente Fulano', 'gestor deveria ver o cliente';
  end loop;
  -- caixa, garçom e modo Aberto: seguem vendo a venda (Pedidos do Dia), sem custo e sem PIN
  foreach r in array array[fetch_sales_history_secure(s, null, null, t_cx), fetch_sales_history_secure(s, null, null, t_gar), fetch_sales_history_secure(s, null, null, t_op)] loop
    o := r->0;
    assert o is not null, 'caixa/garçom/aberto deveria ver a venda do dia';
    assert o->'tables' ? 'pin' is false, 'PIN da mesa vazou para quem não é gestor';
    assert (o->'order_items'->0->'product') is not null and not (o->'order_items'->0->'product' ? 'cost_price'), 'custo vazou para quem não é gestor: ' || (o->'order_items'->0->'product')::text;
    assert o->'order_items'->0->'product'->>'name' = 'P203', 'produto sem nome';
  end loop;
  raise notice '203 HISTÓRICO COM SESSÃO OK';
end $$;
rollback;
