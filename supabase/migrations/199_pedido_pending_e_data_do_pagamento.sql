-- 199 · Pedido `pending` só do mesmo dia e relatórios pela data do pagamento (F-02, F-03, F-04, F-32 da lista do ticket 25; ticket 31).
--
-- O que muda (nenhum dado já gravado é regravado):
--   1. _create_order_secure_base: o pedido aberto (`pending`) da mesa só é reaproveitado se foi criado HOJE (dia de São Paulo). Antes, o item
--      lançado hoje ia para um pedido de dias atrás e a venda aparecia no dia errado (F-02).
--   2. _close_table_orders_v2_base: o pagamento da mesa passa a gravar `payment_details.pago_em` (o balcão já gravava). É o instante que os
--      relatórios usam; conta antiga, sem `pago_em`, segue valendo o dia em que foi aberta (como o gabarito do robô e o fechamento de turno, 173).
--   3. fetch_sales_history_secure: filtra por CONTA e pelo instante do pagamento (`pago_em`; sem ele, o pedido mais antigo da conta) em vez de
--      `created_at` do pedido. Conta com pedidos em dois dias entra uma vez só, no dia do pagamento (F-04), e a virada do mês deixa de depender
--      do texto UTC (F-03). Cada linha volta com `pago_em_conta` (o instante usado), que a tela usa no filtro Mês, no Resumo e nos relatórios.
--   4. _pago_em_seguro (nova): lê `pago_em` sem derrubar a consulta se o texto vier estranho.
--
-- Estado: PRONTA e NÃO aplicada na produção. Só vale na cópia local (scripts/local) até o OK do Joaquim.
-- Ordem na produção: aplicar esta migration ANTES de publicar o app novo (o app novo funciona sem `pago_em_conta`, mas só passa a mostrar
-- tudo certo com ela). Volta atrás: supabase/rollbacks/199_voltar.sql (corpo exato das funções de antes).
begin;

create or replace function public._pago_em_seguro(p_pd jsonb)
returns timestamptz language plpgsql stable as $$
begin
  if p_pd is null or jsonb_typeof(p_pd) <> 'object' then return null; end if;
  return nullif(p_pd->>'pago_em', '')::timestamptz;
exception when others then
  return null;
end $$;
revoke all on function public._pago_em_seguro(jsonb) from public, anon, authenticated;

-- F-02: pedido novo só reaproveita pending do mesmo dia
CREATE OR REPLACE FUNCTION public._create_order_secure_base(p_table_id uuid, p_store_id uuid, p_order_type text, p_customer_name text, p_items jsonb, p_added_by_role text DEFAULT 'cliente'::text, p_added_by_name text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_order_id uuid;
  v_item jsonb;
  v_product products%rowtype;
  v_preco_efetivo numeric;
  v_total numeric := 0;
  v_line_total numeric;
  v_option_ids uuid[];
  v_options_delta numeric;
  v_selected_options jsonb;
  v_sel jsonb;          -- opções escolhidas, ordenadas por (grupo, opção)
  v_n int;
  v_i int;
  v_j int;
  v_e jsonb;
  v_var jsonb;
  v_d numeric[];
  v_omie text[];
  v_max_idx int;
begin
  if p_added_by_role not in ('cliente', 'garcom') then
    return jsonb_build_object('success', false, 'message', 'added_by_role inválido.');
  end if;

  -- Cardápio vitrine (091): pedido de CLIENTE recusado quando a loja
  -- desligou client_ordering.
  if p_added_by_role = 'cliente'
     and exists (select 1 from stores s where s.id = p_store_id
                 and coalesce((s.config->>'client_ordering')::boolean, true) = false) then
    return jsonb_build_object('success', false, 'message', 'Esta loja recebe pedidos só pelo garçom.');
  end if;

  if jsonb_array_length(p_items) = 0 then
    return jsonb_build_object('success', false, 'message', 'Pedido sem itens.');
  end if;
  if jsonb_array_length(p_items) > 100 then
    return jsonb_build_object('success', false, 'message', 'Pedido excede o limite de itens.');
  end if;

  if p_order_type = 'table' and p_table_id is not null then
    if not exists (select 1 from tables t where t.id = p_table_id and t.store_id = p_store_id) then
      return jsonb_build_object('success', false, 'message', 'Mesa inválida para esta loja.');
    end if;
    -- Mesa livre que recebe pedido do GARÇOM volta a ficar ocupada (incidente 02/10, mesas 108 e 216: sessão fechada
    -- e itens lançados depois, mesa "sumia"). Só garçom: cliente do QR continua entrando pelo PIN. Sem lock prévio.
    if p_added_by_role = 'garcom' then
      update tables set status = 'occupied', current_host_name = coalesce(current_host_name, nullif(p_added_by_name, ''))
       where id = p_table_id and status = 'available';
      if found and not exists (select 1 from table_sessions where table_id = p_table_id and closed_at is null) then
        insert into table_sessions (table_id, store_id, host_name) values (p_table_id, p_store_id, nullif(p_added_by_name, ''));
      end if;
    end if;
    -- F-02: só reaproveita o pedido aberto DE HOJE (dia de São Paulo). Pedido `pending` de dias atrás fica como está e o item
    -- de hoje abre pedido novo; a conta da mesa continua uma só (o fechamento paga todos os pedidos abertos da mesa).
    select id into v_order_id from orders
    where table_id = p_table_id and status = 'pending'
      and (created_at at time zone 'America/Sao_Paulo')::date = (now() at time zone 'America/Sao_Paulo')::date
    order by created_at desc
    limit 1;
  end if;

  if v_order_id is null then
    insert into orders (table_id, store_id, status, order_type, total, customer_name)
    values (p_table_id, p_store_id, 'pending', p_order_type, 0, p_customer_name)
    returning id into v_order_id;
  end if;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    select * into v_product from products where id = (v_item->>'product_id')::uuid and store_id = p_store_id;
    if not found then
      raise exception 'Produto inválido para esta loja.';
    end if;
    if (v_item->>'quantity')::int <= 0 then
      raise exception 'Quantidade inválida.';
    end if;
    -- 138: taxa só entra pelo caixa (add_fee_item_secure).
    if v_product.fee_type is not null then
      raise exception 'Taxa só pode ser lançada pelo caixa, no fechamento da conta.';
    end if;

    v_preco_efetivo := public.effective_product_price(v_product.id, v_product.store_id, v_product.category_id, coalesce(v_product.promo_price, v_product.price), now());

    select array(
      select distinct (elem)::uuid
      from jsonb_array_elements_text(coalesce(v_item->'option_ids', '[]'::jsonb)) as elem
    ) into v_option_ids;

    if coalesce(array_length(v_option_ids, 1), 0) > 30 then
      raise exception 'Número de adicionais inválido.';
    end if;

    -- Todas as opções do item de uma vez, validadas (mesmo produto + disponível).
    select coalesce(jsonb_agg(jsonb_build_object(
             'gid', pog.id, 'name', po.name, 'd', po.price_delta, 'omie', po.omie_codigo,
             'variants', po.variants, 'rule', pog.price_rule)
           order by pog."order", pog.id, po."order", po.id), '[]'::jsonb)
      into v_sel
    from product_options po
    join product_option_groups pog on pog.id = po.group_id
    where po.id = any(v_option_ids) and pog.product_id = v_product.id and po.available = true;

    v_n := jsonb_array_length(v_sel);
    if v_n <> coalesce(array_length(v_option_ids, 1), 0) then
      raise exception 'Opção inválida ou indisponível para este produto.';
    end if;

    -- a) variação: chave = nome de uma opção escolhida em OUTRO grupo do item.
    v_d := array[]::numeric[];
    v_omie := array[]::text[];
    for v_i in 0 .. v_n - 1 loop
      v_e := v_sel->v_i;
      v_d := v_d || (v_e->>'d')::numeric;
      v_omie := v_omie || (v_e->>'omie');
      if jsonb_typeof(v_e->'variants') = 'object' then
        for v_j in 0 .. v_n - 1 loop
          continue when (v_sel->v_j->>'gid') = (v_e->>'gid');
          if (v_e->'variants') ? (v_sel->v_j->>'name') then
            v_var := v_e->'variants'->(v_sel->v_j->>'name');
            if jsonb_typeof(v_var) = 'object' then
              if jsonb_typeof(v_var->'price_delta') = 'number' then
                v_d[v_i + 1] := (v_var->>'price_delta')::numeric;
              end if;
              if v_var ? 'omie_codigo' then
                v_omie[v_i + 1] := nullif(trim(v_var->>'omie_codigo'), '');
              end if;
            end if;
            exit;
          end if;
        end loop;
      end if;
      if v_d[v_i + 1] < 0 then
        raise exception 'Preço de opção inválido.';
      end if;
    end loop;

    -- b) pote 'max': só a de maior acréscimo é cobrada (empate: a primeira).
    v_max_idx := null;
    for v_i in 0 .. v_n - 1 loop
      if (v_sel->v_i->>'rule') = 'max' and (v_max_idx is null or v_d[v_i + 1] > v_d[v_max_idx + 1]) then
        v_max_idx := v_i;
      end if;
    end loop;
    if v_max_idx is not null then
      for v_i in 0 .. v_n - 1 loop
        if (v_sel->v_i->>'rule') = 'max' and v_i <> v_max_idx then
          v_d[v_i + 1] := 0;
        end if;
      end loop;
    end if;

    -- c) soma + snapshot (price_delta e omie_codigo já resolvidos).
    v_options_delta := 0;
    v_selected_options := '[]'::jsonb;
    for v_i in 0 .. v_n - 1 loop
      v_options_delta := v_options_delta + v_d[v_i + 1];
      v_selected_options := v_selected_options || jsonb_build_object(
        'name', v_sel->v_i->>'name',
        'price_delta', v_d[v_i + 1],
        'omie_codigo', v_omie[v_i + 1]
      );
    end loop;

    v_line_total := (v_preco_efetivo + v_options_delta) * (v_item->>'quantity')::int;
    v_total := v_total + v_line_total;

    insert into order_items (order_id, product_id, quantity, status, notes, price_at_time, selected_options, added_by_role, added_by_name)
    values (
      v_order_id, v_product.id, (v_item->>'quantity')::int, 'pending', v_item->>'notes',
      v_preco_efetivo + v_options_delta, v_selected_options, p_added_by_role,
      case when p_added_by_role = 'garcom' then p_added_by_name else null end
    );
  end loop;

  update orders set total = total + v_total where id = v_order_id;

  return jsonb_build_object('success', true, 'order_id', v_order_id, 'total', v_total);
exception when others then
  return jsonb_build_object('success', false, 'message', SQLERRM);
end;
$function$;

-- F-02: o fechamento da mesa grava o instante do pagamento (pago_em)
CREATE OR REPLACE FUNCTION public._close_table_orders_v2_base(p_table_id uuid, p_payment_method text DEFAULT NULL::text, p_payment_details jsonb DEFAULT NULL::jsonb, p_operator_user_id uuid DEFAULT NULL::uuid, p_token text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_store uuid;
  v_ids uuid[];
  v_devido numeric;
  v_total numeric;
  v_soma numeric;
  v_metodos jsonb;
  v_det jsonb := p_payment_details;
begin
  select store_id into v_store from tables where id = p_table_id;
  if not found then return jsonb_build_object('success', false, 'code', 'mesa', 'message', 'Mesa não encontrada.'); end if;
  if not _sessao_equipe_ok(p_token, v_store, true) then
    return jsonb_build_object('success', false, 'code', 'sessao', 'message', 'Sessão vencida. Saia e entre de novo.');
  end if;
  perform 1 from tables where id = p_table_id for update; -- dois caixas fechando a mesma mesa: um espera o outro

  select array_agg(id) into v_ids from orders
   where table_id = p_table_id and store_id = v_store and status not in ('delivered', 'canceled');
  if v_ids is null then return jsonb_build_object('success', true, 'fechados', 0); end if;

  select coalesce(round(sum(quantity * price_at_time)::numeric, 2), 0) into v_devido
    from order_items where order_id = any(v_ids) and status <> 'canceled';

  if v_det is null or jsonb_typeof(v_det) = 'null' then
    v_det := null;
    if v_devido > 0.01 then
      return jsonb_build_object('success', false, 'code', 'valor', 'message', 'Informe o pagamento antes de fechar a mesa.');
    end if;
  elsif jsonb_typeof(v_det) <> 'object' then
    return jsonb_build_object('success', false, 'code', 'pagamento', 'message', 'Pagamento inválido.');
  else
    v_metodos := case when jsonb_typeof(v_det->'methods') = 'array' then v_det->'methods' else '[]'::jsonb end;
    if not exists (select 1 from jsonb_array_elements(v_metodos) m where m->>'method' = 'COURTESY') then
      v_total := case when jsonb_typeof(v_det->'total') = 'number' then (v_det->>'total')::numeric end;
      select coalesce(sum(case when jsonb_typeof(m->'amount') = 'number' then (m->>'amount')::numeric else 0 end), 0)
        into v_soma from jsonb_array_elements(v_metodos) m;
      if v_total is null or v_total < v_devido - 0.01 or v_soma < v_devido - 0.01 then
        return jsonb_build_object('success', false, 'code', 'valor', 'devido', v_devido,
          'message', 'O valor pago é menor que o total da mesa (R$ ' || replace(to_char(v_devido, 'FM999999990.00'), '.', ',') || '). Confira a conta e receba de novo.');
      end if;
    end if;
    -- quem recebeu (só se for da loja; nunca sobrescreve o que o app já mandou)
    if p_operator_user_id is not null and not (v_det ? 'operador_id')
       and exists (select 1 from store_users where id = p_operator_user_id and store_id = v_store) then
      v_det := v_det || jsonb_build_object('operador_id', p_operator_user_id);
    end if;
    -- F-02/F-03/F-04: o instante do pagamento passa a ser gravado (relatórios, Histórico e fechamento do dia usam a data do pagamento).
    -- Nunca sobrescreve um `pago_em` que já veio (o balcão já grava).
    if not (v_det ? 'pago_em') then
      v_det := v_det || jsonb_build_object('pago_em', now());
    end if;
  end if;

  update orders set
    status = 'delivered',
    payment_method = coalesce(p_payment_method, payment_method),
    payment_details = coalesce(v_det, payment_details),
    updated_at = now()
  where id = any(v_ids);

  update order_items set status = 'delivered'
   where order_id = any(v_ids) and status <> 'canceled';

  return jsonb_build_object('success', true, 'fechados', array_length(v_ids, 1));
end $function$;

-- F-03/F-04: histórico de vendas pela data do pagamento da CONTA (uma conta = pedidos com a mesma chave de pagamento).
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
      (select coalesce(jsonb_agg(oi_row), '[]'::jsonb) from (
        select oi.*, to_jsonb(p) as product
        from order_items oi left join products p on p.id = oi.product_id
        where oi.order_id = o.id
      ) oi_row) as order_items,
      (select to_jsonb(tb) from tables tb where tb.id = o.table_id) as tables
    from sel join orders o on o.id = sel.id
  ) t;
$$;
-- mesmas permissões de antes (a função já existia): quem chamava continua chamando.
grant execute on function public.fetch_sales_history_secure(uuid, timestamptz, timestamptz) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
commit;

-- =====================================================================================================================
-- PLANO DE VOLTA ATRÁS: rodar supabase/rollbacks/199_voltar.sql (devolve as 3 funções ao corpo exato de antes e apaga _pago_em_seguro).
-- Os `pago_em` que o fechamento já gravou ficam nas contas; são inofensivos (a tela de antes ignora, o balcão já gravava o mesmo campo).
