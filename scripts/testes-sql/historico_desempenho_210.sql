-- Teste da 210 (revisão Vendas, M15): fetch_sales_history_secure pré-filtra por created_at (folga de 31 dias) e devolve EXATAMENTE o mesmo resultado
-- da versão sem o pré-filtro, em janelas variadas, nas lojas da cópia local. Roda em BEGIN ... ROLLBACK. Precisa de lojas com vendas (cópia local restaurada).
-- Uso: docker exec -i ntb-vendas-local-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/historico_desempenho_210.sql
begin;
-- a versão sem o pré-filtro (corpo da 204, sem a conferência de sessão), só para comparar
create function pg_temp._hist_sem_prefiltro(p_store_id uuid, p_start_date timestamptz, p_end_date timestamptz, p_gestor boolean) returns jsonb language plpgsql stable as $$
declare v_res jsonb;
begin
  with p as (
    select o.id, o.created_at, public._pago_em_seguro(o.payment_details) as pago,
           coalesce(nullif(o.payment_details->>'payment_id', ''),
                    case when jsonb_typeof(o.payment_details->'methods') = 'array'
                         then public._chave_conta_paga(o.table_id, o.id, o.payment_details)
                         else 'pedido|' || o.id::text end) as k
    from orders o
    where o.store_id = p_store_id and o.status = 'delivered'
  ), c as (
    select k, coalesce((array_agg(pago order by created_at) filter (where pago is not null))[1], min(created_at)) as quando
    from p group by k
  ), sel as (
    select p.id, c.quando, p.created_at from p join c using (k)
    where (p_start_date is null or c.quando >= p_start_date) and (p_end_date is null or c.quando <= p_end_date)
    order by c.quando desc, p.created_at desc
    limit 2000
  )
  select coalesce(jsonb_agg(row_to_json(t) order by t.pago_em_conta desc, t.created_at desc), '[]'::jsonb) into v_res from (
    select o.*, sel.quando as pago_em_conta,
      exists (select 1 from fiscal_notas fn where fn.order_id = o.id and fn.status = 'autorizada') as nota_autorizada,
      (select coalesce(jsonb_agg(oi_row), '[]'::jsonb) from (
        select oi.*, case when p_gestor then to_jsonb(p) else to_jsonb(p) - 'cost_price' end as product
        from order_items oi left join products p on p.id = oi.product_id
        where oi.order_id = o.id
      ) oi_row) as order_items,
      (select jsonb_build_object('id', tb.id, 'store_id', tb.store_id, 'number', tb.number, 'status', tb.status,
                'current_host_name', tb.current_host_name, 'guest_count', tb.guest_count, 'waiter_requested', tb.waiter_requested,
                'service_fee_removed', tb.service_fee_removed, 'created_at', tb.created_at, 'floor_x', tb.floor_x, 'floor_y', tb.floor_y,
                'area', tb.area, 'standby', tb.standby, 'standby_de', tb.standby_de, 'standby_em', tb.standby_em, 'funcionario', tb.funcionario)
         from tables tb where tb.id = o.table_id) as tables
    from sel join orders o on o.id = sel.id
  ) t;
  return v_res;
end $$;
do $$
declare
  lojas uuid[]; l uuid; janelas timestamptz[][]; i int; ini timestamptz; fim timestamptz; a jsonb; b jsonb; n int := 0; total_linhas int := 0;
  fim_dados timestamptz;
begin
  insert into sessoes_app (token, tipo, user_id) values ('tk209adm', 'admin', gen_random_uuid());
  select array_agg(store_id) into lojas from (select store_id from orders where status = 'delivered' group by 1 having count(*) >= 20 order by count(*) desc limit 4) x;
  assert coalesce(array_length(lojas, 1), 0) >= 1, 'sem loja com vendas na cópia local: restaure a cópia antes de rodar este teste';
  foreach l in array lojas loop
    select max(created_at) into fim_dados from orders where store_id = l and status = 'delivered';
    for i in 0..9 loop
      ini := case i when 0 then null when 1 then fim_dados - interval '1 day' when 2 then fim_dados - interval '7 days' when 3 then fim_dados - interval '30 days'
                    when 4 then fim_dados - interval '3 days' when 5 then fim_dados - interval '20 days' when 6 then null when 7 then fim_dados - interval '45 days'
                    when 8 then fim_dados - interval '10 days' else fim_dados - interval '60 days' end;
      fim := case i when 0 then null when 1 then null when 2 then null when 3 then fim_dados - interval '10 days' when 4 then fim_dados - interval '1 day'
                    when 5 then fim_dados - interval '19 days' when 6 then fim_dados - interval '15 days' when 7 then fim_dados - interval '44 days'
                    when 8 then fim_dados - interval '9 days' else fim_dados + interval '3 days' end;
      a := fetch_sales_history_secure(l, ini, fim, 'tk209adm');
      b := pg_temp._hist_sem_prefiltro(l, ini, fim, true);
      assert a = b, format('janela %s da loja %s difere (%s linhas contra %s)', i, l, jsonb_array_length(a), jsonb_array_length(b));
      n := n + 1; total_linhas := total_linhas + jsonb_array_length(a);
    end loop;
  end loop;
  assert total_linhas > 0, 'as janelas não devolveram nenhuma venda: o teste não provou nada';
  raise notice '210 HISTÓRICO IGUAL À VERSÃO SEM PRÉ-FILTRO: % janelas, % linhas comparadas', n, total_linhas;
end $$;
rollback;
