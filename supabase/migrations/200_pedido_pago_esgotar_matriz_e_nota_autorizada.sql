-- 200 (ticket 36, 23/11/2026): três correções de contagem e permissão do Vendas. Aplicada SÓ na cópia local; NÃO aplicar na produção sem o OK do Joaquim.
--  F-22  cancelar_itens_v3 recusa item de pedido de MESA já PAGO (error = 'pago'; balcão pago continua cancelando pelo KDS, decisão do Joaquim). Antes aceitava: o item ficava cancelado numa conta paga e o
--        pagamento não mudava. A tela nunca oferece esse cancelamento (venda paga: estornar o pagamento antes), então nada muda para quem
--        usa só a tela. A recusa vem antes da conferência de senha.
--  F-23  set_product_sold_out_v2 (por uuid) e set_product_sold_out_v3 (por token) obedecem a matriz de permissões da loja ("esgotar"),
--        como a tela de Equipe > Permissões promete: caixa com "esgotar" ligado consegue; gerente com "esgotar" desligado não.
--        Sem valor salvo na matriz fica como antes (dono e gerente; caixa/garçom só com permissions.menu = true no token, que é a regra da aba
--        Cardápio). Decisão do Joaquim: a matriz vale. A tela NÃO mudou (o botão Esgotar continua só no cadastro do produto).
--  F-28  fetch_sales_history_secure devolve nota_autorizada (existe nota fiscal AUTORIZADA ligada ao pedido) para o filtro "Com nota" do
--        Histórico usar a nota de fato, não o marcador emitir_nota do pagamento.
-- Volta atrás: supabase/rollbacks/200_voltar.sql (devolve o corpo de antes das 4 funções e apaga a função de apoio nova).
begin;

-- F-23: a mesma regra de _sessao_pode_cardapio (195), só que pelo uuid do operador (apps antigos, sem token).
create or replace function public._usuario_pode_cardapio(p_user uuid, p_loja uuid, p_acao text) returns boolean
language plpgsql stable security definer set search_path to 'public' as $$
declare u store_users%rowtype; v jsonb;
begin
  if p_user is null or p_loja is null then return false; end if;
  if exists (select 1 from universal_users x where x.id = p_user) then return true; end if;
  select * into u from store_users where id = p_user and store_id = p_loja;
  if not found or u.role = 'open' then return false; end if;
  if u.role = 'owner' then return true; end if;
  select st.config->'role_permissions'->u.role->p_acao into v from stores st where st.id = p_loja;
  if v is not null and jsonb_typeof(v) = 'boolean' then return (v #>> '{}')::boolean; end if;
  if u.role = 'manager' then return coalesce(u.permissions->>'menu', '') <> 'false'; end if;
  return coalesce(u.permissions->>'menu', '') = 'true';
end $$;
revoke all on function public._usuario_pode_cardapio(uuid, uuid, text) from public, anon, authenticated;

create or replace function public.set_product_sold_out_v2(p_store_id uuid, p_product_id uuid, p_sold_out boolean, p_operator_user_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if p_operator_user_id is null or p_store_id is null then raise exception 'sem permissão' using errcode = '42501'; end if;
  if not _usuario_pode_cardapio(p_operator_user_id, p_store_id, 'esgotar') then
    raise exception 'sem permissão para marcar produto como esgotado' using errcode = '42501';
  end if;
  update products set sold_out = coalesce(p_sold_out, false) where id = p_product_id and store_id = p_store_id;
  return found;
end $$;
grant execute on function public.set_product_sold_out_v2(uuid, uuid, boolean, uuid) to anon, authenticated;

create or replace function public.set_product_sold_out_v3(p_store_id uuid, p_product_id uuid, p_sold_out boolean, p_token text default null)
returns boolean language plpgsql security definer set search_path to 'public' as $$
begin
  if not _sessao_pode_cardapio(p_token, p_store_id, 'esgotar') then
    raise exception 'sem permissão para marcar produto como esgotado' using errcode = '42501';
  end if;
  update products set sold_out = coalesce(p_sold_out, false) where id = p_product_id and store_id = p_store_id;
  return found;
end $$;
revoke all on function public.set_product_sold_out_v3(uuid, uuid, boolean, text) from public;
grant execute on function public.set_product_sold_out_v3(uuid, uuid, boolean, text) to anon, authenticated;

-- F-22
create or replace function public.cancelar_itens_v3(
  p_itens jsonb,
  p_password text,
  p_reason text,
  p_action text default 'cancelar_item',
  p_solicitado_por text default null
)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_ids uuid[];
  v_lojas uuid[];
  v_store uuid;
  v_min int;
  v_livre boolean := false;
  v_locked timestamptz;
  v_count int;
  v_uid uuid;
  v_nome text;
  v_role text;
  v_attempts int;
  v_extra jsonb;
  v_el jsonb;
  v_qtd int;
  it order_items%rowtype;
  v_produto text;
  v_cancelados int := 0;
  v_novo uuid;
begin
  if p_action not in ('cancelar_item', 'cancelar_pedido') then p_action := 'cancelar_item'; end if;
  if jsonb_typeof(p_itens) is distinct from 'array' or jsonb_array_length(p_itens) = 0 or jsonb_array_length(p_itens) > 200 then
    return jsonb_build_object('success', false, 'error', 'itens');
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then
    return jsonb_build_object('success', false, 'error', 'motivo');
  end if;

  select array_agg((e->>'id')::uuid) into v_ids from jsonb_array_elements(p_itens) e;
  select array_agg(distinct store_id) into v_lojas from order_items where id = any(v_ids);
  if coalesce(array_length(v_lojas, 1), 0) <> 1 then
    return jsonb_build_object('success', false, 'error', 'itens');
  end if;
  v_store := v_lojas[1];

  if exists (select 1 from order_items where id = any(v_ids) and fiscal_nota_id is not null and status <> 'canceled') then
    return jsonb_build_object('success', false, 'error', 'faturado');
  end if;

  -- 200 (F-22): item de pedido de MESA já PAGO não se cancela por aqui (a tela não oferece; o pagamento precisa ser estornado antes).
  -- Balcão pago segue como hoje (a Cozinha/Bar cancela item de balcão pago antes de a cozinha terminar; decisão do Joaquim).
  -- Vem antes da conferência de senha: não gasta tentativa nem mostra quem é o dono da senha.
  if exists (select 1 from order_items oi join orders po on po.id = oi.order_id
              where oi.id = any(v_ids) and oi.status <> 'canceled' and po.payment_details is not null and po.order_type = 'table') then
    return jsonb_build_object('success', false, 'error', 'pago');
  end if;

  -- Tempo livre: todos os itens lançados há menos de N minutos.
  select case when coalesce(config->>'cancel_free_minutes', '') ~ '^\d+$' then (config->>'cancel_free_minutes')::int else 0 end
    into v_min from stores where id = v_store;
  if v_min > 0 then
    v_livre := not exists (select 1 from order_items where id = any(v_ids) and status <> 'canceled'
                                                       and created_at < now() - make_interval(mins => v_min));
  end if;

  if coalesce(p_password, '') = '' then
    if not v_livre then
      return jsonb_build_object('success', false, 'error', 'precisa_senha', 'minutos', v_min);
    end if;
    v_nome := coalesce(nullif(btrim(coalesce(p_solicitado_por, '')), ''), 'Equipe');
    v_role := 'tempo_livre';
  else
    select locked_until into v_locked from store_open_mode_attempts where store_id = v_store;
    if v_locked is not null and v_locked > now() then
      return jsonb_build_object('success', false, 'error', 'locked', 'seconds', ceil(extract(epoch from v_locked - now())));
    end if;

    -- Quem é o dono da senha (mesma regra de 180); senão, a conta universal.
    select count(*) into v_count from store_users
     where store_id = v_store and role <> 'open' and password = p_password;
    if v_count > 1 then
      return jsonb_build_object('success', false, 'error', 'ambiguous');
    elsif v_count = 1 then
      select id, name, role into v_uid, v_nome, v_role from store_users
       where store_id = v_store and role <> 'open' and password = p_password;
    else
      select id, name, 'universal' into v_uid, v_nome, v_role from universal_users
       where password = p_password
       order by created_at limit 1;
    end if;

    if v_uid is null then
      insert into store_open_mode_attempts (store_id, attempts) values (v_store, 1)
      on conflict (store_id) do update set attempts = store_open_mode_attempts.attempts + 1
      returning attempts into v_attempts;
      if v_attempts >= 10 then
        update store_open_mode_attempts set attempts = 0, locked_until = now() + interval '1 minute' where store_id = v_store;
      end if;
      return jsonb_build_object('success', false, 'error', 'invalid');
    end if;
    delete from store_open_mode_attempts where store_id = v_store;

    if not operator_can_secure(v_store, v_uid, p_action) then
      return jsonb_build_object('success', false, 'error', 'sem_permissao', 'name', v_nome, 'role', v_role);
    end if;
  end if;

  v_extra := case when v_role = 'tempo_livre'
                  then jsonb_build_object('sem_senha', true, 'tempo_livre_min', v_min)
                  else jsonb_build_object('autorizado_por', v_nome) end
          || case when v_role <> 'tempo_livre' and nullif(btrim(coalesce(p_solicitado_por, '')), '') is not null and btrim(p_solicitado_por) <> v_nome
                  then jsonb_build_object('solicitado_por', btrim(p_solicitado_por)) else '{}'::jsonb end;

  for v_el in select * from jsonb_array_elements(p_itens) loop
    select * into it from order_items where id = (v_el->>'id')::uuid for update;
    if not found or it.status = 'canceled' then continue; end if;
    v_qtd := case when coalesce(v_el->>'qtd', '') ~ '^\d+$' then (v_el->>'qtd')::int else it.quantity end;
    if v_qtd <= 0 then continue; end if;

    if v_qtd >= it.quantity then
      if _cancelar_item_registrado(it.id, case when v_role in ('universal', 'tempo_livre') then null else v_uid end, v_nome, btrim(p_reason), v_extra) then
        v_cancelados := v_cancelados + 1;
      end if;
    else
      -- Parte: a linha original fica com o que sobrou; a parte que saiu vira uma linha cancelada.
      update order_items set quantity = it.quantity - v_qtd where id = it.id;
      insert into order_items (order_id, product_id, quantity, status, notes, price_at_time, created_at, store_id,
                               selected_options, added_by_role, added_by_name, fee_manual, fee_manual_percent, priority)
      values (it.order_id, it.product_id, v_qtd, 'canceled', it.notes, it.price_at_time, it.created_at, it.store_id,
              it.selected_options, it.added_by_role, it.added_by_name, it.fee_manual, it.fee_manual_percent, it.priority)
      returning id into v_novo;
      select name into v_produto from products where id = it.product_id;
      insert into cash_shift_audit_events (store_id, operator_user_id, operator_name, event_type, details)
      values (it.store_id, (select id from store_users where id = v_uid), coalesce(v_nome, 'Operador'), 'item_cancelado',
              jsonb_build_object('produto', coalesce(v_produto, 'Produto indisponível'),
                                 'quantidade', v_qtd, 'valor', coalesce(it.price_at_time, 0) * v_qtd,
                                 'status_anterior', it.status,
                                 'motivo', nullif(btrim(coalesce(p_reason, '')), ''),
                                 'parcial', true, 'de', it.quantity) || _contexto_item_cancelado(v_novo) || v_extra);
      v_cancelados := v_cancelados + 1;
    end if;
  end loop;

  -- 193: venda de BALCÃO não paga que ficou sem nenhum item vira pedido cancelado (some do Balcão/Caixa e vai para
  -- Vendas > Canceladas). Pedido pago não: o pagamento precisa ser estornado antes (a tela já pede isso).
  update orders o set status = 'canceled', updated_at = now()
   where o.id in (select distinct order_id from order_items where id = any(v_ids))
     and o.order_type = 'counter' and o.status <> 'canceled' and o.payment_details is null
     and not exists (select 1 from order_items x where x.order_id = o.id and x.status <> 'canceled');

  return jsonb_build_object('success', true, 'user_id', v_uid, 'name', v_nome, 'role', v_role, 'cancelados', v_cancelados,
                            'sem_senha', v_role = 'tempo_livre');
end;
$function$;
grant execute on function public.cancelar_itens_v3(jsonb, text, text, text, text) to anon, authenticated;

-- F-28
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

notify pgrst, 'reload schema';
commit;
