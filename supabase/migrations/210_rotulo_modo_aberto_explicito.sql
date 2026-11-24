-- 210 (revisão do Vendas, achado B19): o rótulo "Pedido pelo modo Aberto" (202) só vale quando a chamada vem do modo Aberto DE FATO.
--
--  Antes (202): qualquer cancelamento com `p_solicitado_por` vazio ganhava o rótulo, inclusive uma chamada em que o nome vazio era outra coisa (usuário sem nome,
--  chamada de outra tela, app antigo). O rótulo mentia sobre a origem.
--
--  Agora: cancelar_itens_v3 e cancel_order_items_autorizado_secure ganham `p_modo_aberto boolean default false`. O app manda `true` só quando a pessoa logada
--  é a conta do modo Aberto (role 'open'). Nome vazio SEM o modo Aberto não grava `solicitado_por` (como antes da 202). Com nome, o nome vale; quem autoriza
--  a si mesmo segue sem o campo. O resto do corpo é o da 207 (recusas `pago` e `faturado` na antiga, corpo da 202 na v3).
--  As funções de 5 argumentos saem (senão o PostgREST não sabe qual chamar); quem chama sem o argumento novo continua funcionando.
--  App antigo (não manda `p_modo_aberto`): cancelamento no modo Aberto deixa de levar o rótulo até atualizar. Nada mais muda para quem opera.
--
-- ORDEM DE DEPLOY (produção, quando o Joaquim mandar): 1) app novo (manda `p_modo_aberto` só quando é o modo Aberto; servidor sem a 210 responde PGRST202 e o
-- app repete a chamada sem o argumento, ver lib/api.ts); 2) esta migration.
-- NÃO aplicada na produção. Cópia local: scripts/local/local.sh, banco ntb_vendas em 127.0.0.1:54430.
-- Volta atrás: supabase/rollbacks/210_voltar.sql.
begin;

drop function if exists public.cancelar_itens_v3(jsonb, text, text, text, text);
CREATE OR REPLACE FUNCTION public.cancelar_itens_v3(p_itens jsonb, p_password text, p_reason text, p_action text DEFAULT 'cancelar_item'::text, p_solicitado_por text DEFAULT NULL::text, p_modo_aberto boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
      return jsonb_build_object('success', false, 'error', 'sem_permissao');
    end if;
  end if;

  v_extra := case when v_role = 'tempo_livre'
                  then jsonb_build_object('sem_senha', true, 'tempo_livre_min', v_min)
                  else jsonb_build_object('autorizado_por', v_nome) end
          || case when v_role = 'tempo_livre' then '{}'::jsonb
                  when nullif(btrim(coalesce(p_solicitado_por, '')), '') is null
                       then case when coalesce(p_modo_aberto, false) then jsonb_build_object('solicitado_por', 'Pedido pelo modo Aberto') else '{}'::jsonb end
                  when btrim(p_solicitado_por) <> v_nome then jsonb_build_object('solicitado_por', btrim(p_solicitado_por))
                  else '{}'::jsonb end;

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
revoke all on function public.cancelar_itens_v3(jsonb, text, text, text, text, boolean) from public;
grant execute on function public.cancelar_itens_v3(jsonb, text, text, text, text, boolean) to anon, authenticated;

drop function if exists public.cancel_order_items_autorizado_secure(uuid[], text, text, text, text);
CREATE OR REPLACE FUNCTION public.cancel_order_items_autorizado_secure(p_item_ids uuid[], p_password text, p_reason text, p_action text DEFAULT 'cancelar_item'::text, p_solicitado_por text DEFAULT NULL::text, p_modo_aberto boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_lojas uuid[];
  v_store uuid;
  v_locked timestamptz;
  v_count int;
  v_uid uuid;
  v_nome text;
  v_role text;
  v_attempts int;
  v_extra jsonb;
  v_id uuid;
  v_cancelados int := 0;
begin
  if p_action not in ('cancelar_item', 'cancelar_pedido') then p_action := 'cancelar_item'; end if;
  if coalesce(array_length(p_item_ids, 1), 0) = 0 or array_length(p_item_ids, 1) > 200 then
    return jsonb_build_object('success', false, 'error', 'itens');
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then
    return jsonb_build_object('success', false, 'error', 'motivo');
  end if;
  if coalesce(p_password, '') = '' then
    return jsonb_build_object('success', false, 'error', 'invalid');
  end if;

  select array_agg(distinct store_id) into v_lojas from order_items where id = any(p_item_ids);
  if coalesce(array_length(v_lojas, 1), 0) <> 1 then
    return jsonb_build_object('success', false, 'error', 'itens');
  end if;
  v_store := v_lojas[1];

  -- 207 (A6): as mesmas recusas de cancelar_itens_v3 (faturado e pago). Vêm antes da senha: não gastam tentativa nem mostram de quem é a senha.
  if exists (select 1 from order_items where id = any(p_item_ids) and fiscal_nota_id is not null and status <> 'canceled') then
    return jsonb_build_object('success', false, 'error', 'faturado');
  end if;
  if exists (select 1 from order_items oi join orders po on po.id = oi.order_id
              where oi.id = any(p_item_ids) and oi.status <> 'canceled' and po.payment_details is not null and po.order_type = 'table') then
    return jsonb_build_object('success', false, 'error', 'pago');
  end if;

  select locked_until into v_locked from store_open_mode_attempts where store_id = v_store;
  if v_locked is not null and v_locked > now() then
    return jsonb_build_object('success', false, 'error', 'locked', 'seconds', ceil(extract(epoch from v_locked - now())));
  end if;

  -- Quem é o dono da senha (mesma regra de verify_store_staff_password_secure); senão, a conta universal.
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
    return jsonb_build_object('success', false, 'error', 'sem_permissao');
  end if;

  v_extra := jsonb_build_object('autorizado_por', v_nome)
          || case when nullif(btrim(coalesce(p_solicitado_por, '')), '') is null
                       then case when coalesce(p_modo_aberto, false) then jsonb_build_object('solicitado_por', 'Pedido pelo modo Aberto') else '{}'::jsonb end
                  when btrim(p_solicitado_por) <> v_nome then jsonb_build_object('solicitado_por', btrim(p_solicitado_por))
                  else '{}'::jsonb end;
  foreach v_id in array p_item_ids loop
    if _cancelar_item_registrado(v_id, case when v_role = 'universal' then null else v_uid end, v_nome, btrim(p_reason), v_extra) then
      v_cancelados := v_cancelados + 1;
    end if;
  end loop;

  return jsonb_build_object('success', true, 'user_id', v_uid, 'name', v_nome, 'role', v_role, 'cancelados', v_cancelados);
end;
$function$;
revoke all on function public.cancel_order_items_autorizado_secure(uuid[], text, text, text, text, boolean) from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;
