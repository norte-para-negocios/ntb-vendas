-- Volta atrás da 207: devolve cancel_order_item_v2 (197) e cancel_order_items_autorizado_secure (202) aos corpos de antes (sem as recusas
-- `pago` e `faturado`) e devolve a função antiga à chave anônima. Reabre o achado A6 da revisão do Vendas. Não altera nenhum dado.
begin;

CREATE OR REPLACE FUNCTION public.cancel_order_item_v2(p_item_id uuid, p_operator_user_id uuid, p_operator_name text DEFAULT NULL::text, p_reason text DEFAULT NULL::text, p_action text DEFAULT 'cancelar_item'::text, p_token text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_store uuid; a jsonb; v_user uuid; v_nome text;
begin
  select store_id into v_store from order_items where id = p_item_id;
  if v_store is null then return jsonb_build_object('success', false, 'message', 'Item não encontrado.'); end if;
  if p_action not in ('cancelar_item', 'cancelar_pedido') then p_action := 'cancelar_item'; end if;
  a := _sessao_ator(p_token, v_store);
  if not _ator_ok(a) then return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.'); end if;
  v_user := (a->>'user_id')::uuid;
  if not _ator_master(a) and p_operator_user_id is distinct from v_user then
    return jsonb_build_object('success', false, 'message', 'Sem permissão: o operador não é quem está logado.');
  end if;
  if not _ator_pode(a, v_store, p_action) then
    return jsonb_build_object('success', false, 'message', 'Sem permissão: só o gerente (ou quem tem a permissão de trocas) cancela item ou pedido.');
  end if;
  select name into v_nome from store_users where id = v_user;
  perform cancel_order_item_secure(p_item_id, case when _ator_master(a) then p_operator_user_id else v_user end, coalesce(v_nome, p_operator_name), p_reason);
  return jsonb_build_object('success', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_order_items_autorizado_secure(p_item_ids uuid[], p_password text, p_reason text, p_action text DEFAULT 'cancelar_item'::text, p_solicitado_por text DEFAULT NULL::text)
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
          || case when nullif(btrim(coalesce(p_solicitado_por, '')), '') is null then jsonb_build_object('solicitado_por', 'Pedido pelo modo Aberto')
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
grant execute on function public.cancel_order_items_autorizado_secure(uuid[], text, text, text, text) to public, anon, authenticated;

notify pgrst, 'reload schema';
commit;
