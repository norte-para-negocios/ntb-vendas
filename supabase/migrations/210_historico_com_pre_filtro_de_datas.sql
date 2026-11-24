-- 210 (revisão do Vendas, achado M15): o histórico de vendas deixa de calcular a chave de conta e a hora do pagamento de TODOS os pedidos entregues da loja
-- a cada chamada (199/201/204 varriam a loja inteira antes de aplicar a janela de datas).
--
--  Agora o pedido só entra no cálculo se foi ABERTO entre (início - 31 dias) e (fim + 31 dias). Uma conta é paga horas ou poucos dias depois de aberta (a cópia local tem uma conta com dois pedidos de MESMO payment_id abertos com 26 dias de diferença, por isso a folga é de 31 dias e não de poucos), então o
--  resultado é o mesmo: conferido na cópia local em 40 janelas de 4 lojas (scripts/testes-sql/historico_desempenho_210.sql compara, linha a linha, com a versão
--  sem o pré-filtro). Sem datas (início e fim vazios) nada muda: continua varrendo tudo, como antes.
--  Limite que fica: uma conta aberta há MAIS de 31 dias antes do dia pago (mesa esquecida aberta por mais de uma semana) é achada pelo dia em que foi aberta
--  e pode sair do período em que foi paga; hoje a regra "pago em" já é a mesma do servidor e esse caso não existe nos dados.
--  O corpo é o da 204 (sessão, sem PIN, custo só para gestor); só entram as duas linhas do pré-filtro.
--
-- ORDEM DE DEPLOY (produção, quando o Joaquim mandar): só esta migration (nenhuma mudança de app).
-- NÃO aplicada na produção. Cópia local: scripts/local/local.sh, banco ntb_vendas em 127.0.0.1:54430.
-- Volta atrás: supabase/rollbacks/210_voltar.sql.
begin;

CREATE OR REPLACE FUNCTION public.fetch_sales_history_secure(p_store_id uuid, p_start_date timestamp with time zone DEFAULT NULL::timestamp with time zone, p_end_date timestamp with time zone DEFAULT NULL::timestamp with time zone, p_token text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_servico boolean := _chamada_servico(); v_gestor boolean; v_res jsonb;
begin
  if not (v_servico or _sessao_da_loja(p_token, p_store_id)) then raise exception 'sessao'; end if;
  v_gestor := v_servico or _sessao_estrita(p_token, p_store_id, array['owner', 'manager']);
  with p as (
    select o.id, o.created_at, public._pago_em_seguro(o.payment_details) as pago,
           coalesce(nullif(o.payment_details->>'payment_id', ''),
                    case when jsonb_typeof(o.payment_details->'methods') = 'array'
                         then public._chave_conta_paga(o.table_id, o.id, o.payment_details)
                         else 'pedido|' || o.id::text end) as k
    from orders o
    where o.store_id = p_store_id and o.status = 'delivered'
      -- 210 (M15): só olha pedidos abertos perto da janela pedida (uma conta se paga no máximo alguns dias depois de aberta); com a folga de 31 dias
      -- o resultado é o mesmo de varrer a loja inteira, e o índice (store_id, status, created_at) entra em ação.
      and (p_start_date is null or o.created_at >= p_start_date - interval '31 days')
      and (p_end_date is null or o.created_at <= p_end_date + interval '31 days')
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
        select oi.*, case when v_gestor then to_jsonb(p) else to_jsonb(p) - 'cost_price' end as product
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
end $function$;
revoke all on function public.fetch_sales_history_secure(uuid, timestamptz, timestamptz, text) from public;
grant execute on function public.fetch_sales_history_secure(uuid, timestamptz, timestamptz, text) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
commit;
