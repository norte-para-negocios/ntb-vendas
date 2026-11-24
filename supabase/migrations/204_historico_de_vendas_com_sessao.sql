-- 204 (revisão do Vendas, achado C2): fetch_sales_history_secure deixa de ser aberta à chave anônima.
--
--  Antes (199/201): qualquer pessoa com a chave anônima lia o histórico de vendas de QUALQUER loja: `o.*` (nome do cliente, quem lançou),
--  a linha inteira da mesa (inclui `tables.pin`, o PIN da mesa) e a linha inteira do produto (inclui `cost_price`, o custo).
--
--  Agora: a função ganha `p_token` (a versão de 3 argumentos sai, senão o PostgREST não sabe qual chamar) e exige a SESSÃO da loja
--  (token do login; Master e conta universal valem em qualquer loja; o servidor com a chave de serviço segue sem token).
--    - Quem pode ler: qualquer conta logada da loja, inclusive caixa, garçom e modo Aberto. Motivo: a tela "Pedidos do Dia" (lojas de
--      impressão direta) lê as vendas fechadas do dia para garçom e caixa; negar a eles mudaria o que eles veem hoje.
--    - O PIN da mesa não sai para ninguém: as colunas da mesa são listadas (sem pin, pin_attempts, pin_locked_until).
--    - O custo do produto (cost_price) só sai para dono, gerente (ou admin da loja), Master e conta universal. Quem não é gestor
--      recebe o produto sem essa chave; nenhuma tela de caixa/garçom lê o custo (só o painel de CMV, que é de gestão).
--  O resto da saída é igual à da 201 (mesma seleção, mesma ordem, mesmo limite de 2000), com `nota_autorizada` e `pago_em_conta`.
--
-- ORDEM DE DEPLOY (produção, quando o Joaquim mandar): 1) app novo (manda o token; cai no caminho antigo por PGRST202 se a migration
-- ainda não existe); 2) esta migration. App antigo (sem token) perde o histórico de vendas até atualizar.
-- NÃO aplicada na produção. Cópia local: scripts/local/local.sh, banco ntb_vendas em 127.0.0.1:54430.
-- Volta atrás: supabase/rollbacks/204_voltar.sql.
begin;

-- Chamada do servidor com a chave de serviço (rotas e jobs do Next): vale sem token.
create or replace function public._chamada_servico() returns boolean
language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '') = 'service_role';
$$;
revoke all on function public._chamada_servico() from public, anon, authenticated;

-- Qualquer conta logada da loja (inclui o modo Aberto) ou Master/universal. NÃO serve para ações; só para ler o que a tela já mostra.
create or replace function public._sessao_da_loja(p_token text, p_loja uuid) returns boolean
language plpgsql stable security definer set search_path to 'public' as $$
declare s sessoes_app%rowtype;
begin
  if p_token is null or p_loja is null then return false; end if;
  select * into s from sessoes_app where token = p_token and expira_em > now();
  if not found then return false; end if;
  if s.tipo in ('admin', 'universal') then return true; end if;
  return exists (select 1 from store_users u where u.id = s.user_id and u.store_id = p_loja);
end $$;
revoke all on function public._sessao_da_loja(text, uuid) from public, anon, authenticated;

drop function if exists public.fetch_sales_history_secure(uuid, timestamptz, timestamptz);
create or replace function public.fetch_sales_history_secure(p_store_id uuid, p_start_date timestamptz default null, p_end_date timestamptz default null, p_token text default null)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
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
end $$;
revoke all on function public.fetch_sales_history_secure(uuid, timestamptz, timestamptz, text) from public;
grant execute on function public.fetch_sales_history_secure(uuid, timestamptz, timestamptz, text) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
commit;
