-- Volta atrás da 204: devolve fetch_sales_history_secure ao corpo da 201 (3 argumentos, aberta à chave anônima, devolve PIN e custo)
-- e apaga as funções de apoio novas. Rodar só se a 204 precisar sair. Não apaga nem altera nenhum dado.
begin;

drop function if exists public.fetch_sales_history_secure(uuid, timestamptz, timestamptz, text);
create or replace function public.fetch_sales_history_secure(p_store_id uuid, p_start_date timestamptz default null, p_end_date timestamptz default null)
returns jsonb language sql stable security definer set search_path to 'public' as $$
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
  select coalesce(jsonb_agg(row_to_json(t) order by t.pago_em_conta desc, t.created_at desc), '[]'::jsonb) from (
    select o.*, sel.quando as pago_em_conta,
      exists (select 1 from fiscal_notas fn where fn.order_id = o.id and fn.status = 'autorizada') as nota_autorizada,
      (select coalesce(jsonb_agg(oi_row), '[]'::jsonb) from (
        select oi.*, to_jsonb(p) as product
        from order_items oi left join products p on p.id = oi.product_id
        where oi.order_id = o.id
      ) oi_row) as order_items,
      (select to_jsonb(tb) from tables tb where tb.id = o.table_id) as tables
    from sel join orders o on o.id = sel.id
  ) t;
$$;
grant execute on function public.fetch_sales_history_secure(uuid, timestamptz, timestamptz) to anon, authenticated, service_role;

drop function if exists public._sessao_da_loja(text, uuid);
drop function if exists public._chamada_servico();

notify pgrst, 'reload schema';
commit;
