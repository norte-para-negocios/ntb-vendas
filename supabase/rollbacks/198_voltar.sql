-- Volta atrás da 198: devolve toggle_service_fee_secure, cancel_order_item_v2, move_table_v2, open_cash_shift_secure, close_cash_shift_secure, close_table_orders_v2,
-- verify_store_staff_password_secure, create_order_secure e create_order_v3 aos corpos de antes (sem token e sem prova) e devolve close_table_orders_secure à
-- chave anônima. Apaga as funções de apoio e a tabela provas_lancador (as provas de senha do modo Aberto, que valem 30 dias). Reabre F-15, F-17, F-18 e F-21.
-- Os corpos abaixo são os que estavam no banco de produção (backup de 21/11/2026) antes da 198. Rodar só na ORDEM de supabase/rollbacks/ORDEM.md. Não altera dados de venda.
begin;

-- pedido: sai a v3 de 10 argumentos e a create_order_secure de 9, voltam as de antes
drop function if exists public.create_order_v3(uuid, uuid, text, text, jsonb, text, text, uuid, text, text);
drop function if exists public.create_order_secure(uuid, uuid, text, text, jsonb, text, text, text, text);
drop function if exists public._create_order_secure_base(uuid, uuid, text, text, jsonb, text, text);
CREATE OR REPLACE FUNCTION public.create_order_secure(p_table_id uuid, p_store_id uuid, p_order_type text, p_customer_name text, p_items jsonb, p_added_by_role text DEFAULT 'cliente'::text, p_added_by_name text DEFAULT NULL::text)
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
    select id into v_order_id from orders
    where table_id = p_table_id and status = 'pending'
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
revoke all on function public.create_order_secure(uuid, uuid, text, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.create_order_secure(uuid, uuid, text, text, jsonb, text, text) to public, anon, authenticated;
CREATE OR REPLACE FUNCTION public.create_order_v3(p_table_id uuid, p_store_id uuid, p_order_type text, p_customer_name text, p_items jsonb, p_added_by_role text, p_added_by_name text, p_client_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_prev jsonb;
  v_res jsonb;
begin
  if p_client_request_id is null then
    return create_order_secure(p_table_id, p_store_id, p_order_type, p_customer_name, p_items, p_added_by_role, p_added_by_name);
  end if;

  -- serializa tentativas com o mesmo id (reenvio simultâneo)
  perform pg_advisory_xact_lock(hashtextextended(p_client_request_id::text, 0));

  select response into v_prev from order_requests
   where client_request_id = p_client_request_id and store_id = p_store_id;
  if v_prev is not null then
    return v_prev || jsonb_build_object('duplicado', true);
  end if;

  v_res := create_order_secure(p_table_id, p_store_id, p_order_type, p_customer_name, p_items, p_added_by_role, p_added_by_name);

  if coalesce((v_res->>'success')::boolean, false) then
    insert into order_requests (client_request_id, store_id, order_id, response)
    values (p_client_request_id, p_store_id, nullif(v_res->>'order_id', '')::uuid, v_res)
    on conflict (client_request_id) do nothing;
  end if;

  -- limpeza barata: no máximo 50 linhas com mais de 14 dias por chamada
  delete from order_requests where ctid in (
    select ctid from order_requests where created_at < now() - interval '14 days' limit 50);

  return v_res;
end;
$function$;
revoke all on function public.create_order_v3(uuid, uuid, text, text, jsonb, text, text, uuid) from public, anon, authenticated;
grant execute on function public.create_order_v3(uuid, uuid, text, text, jsonb, text, text, uuid) to public, anon, authenticated;

-- taxa, cancelar item e trocar de mesa
drop function if exists public.toggle_service_fee_secure(uuid, boolean, text);
CREATE OR REPLACE FUNCTION public.toggle_service_fee_secure(p_table_id uuid, p_removed boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  update tables set service_fee_removed = p_removed where id = p_table_id;
end;
$function$;
revoke all on function public.toggle_service_fee_secure(uuid, boolean) from public, anon, authenticated;
grant execute on function public.toggle_service_fee_secure(uuid, boolean) to public, anon, authenticated;
drop function if exists public.cancel_order_item_v2(uuid, uuid, text, text, text, text);
CREATE OR REPLACE FUNCTION public.cancel_order_item_v2(p_item_id uuid, p_operator_user_id uuid, p_operator_name text DEFAULT NULL::text, p_reason text DEFAULT NULL::text, p_action text DEFAULT 'cancelar_item'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_store uuid;
begin
  select store_id into v_store from order_items where id = p_item_id;
  if v_store is null then return jsonb_build_object('success', false, 'message', 'Item não encontrado.'); end if;
  if p_action not in ('cancelar_item', 'cancelar_pedido') then p_action := 'cancelar_item'; end if;
  if not operator_can_secure(v_store, p_operator_user_id, p_action) then
    return jsonb_build_object('success', false, 'message', 'Sem permissão: só o gerente (ou quem tem a permissão de trocas) cancela item ou pedido.');
  end if;
  perform cancel_order_item_secure(p_item_id, p_operator_user_id, p_operator_name, p_reason);
  return jsonb_build_object('success', true);
end;
$function$;
revoke all on function public.cancel_order_item_v2(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.cancel_order_item_v2(uuid, uuid, text, text, text) to public, anon, authenticated;
drop function if exists public.move_table_v2(uuid, uuid, uuid, text);
CREATE OR REPLACE FUNCTION public.move_table_v2(p_source_table_id uuid, p_target_table_id uuid, p_operator_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_store uuid; v_store_t uuid;
begin
  select store_id into v_store from tables where id = p_source_table_id;
  select store_id into v_store_t from tables where id = p_target_table_id;
  if v_store is null or v_store is distinct from v_store_t then
    return jsonb_build_object('success', false, 'message', 'Mesa inválida.');
  end if;
  if not operator_can_secure(v_store, p_operator_user_id, 'trocar_mesa') then
    return jsonb_build_object('success', false, 'message', 'Sem permissão: só o gerente (ou quem tem a permissão de trocas) troca de mesa.');
  end if;
  perform set_config('ntb.trocar_mesa_ok', '1', true);
  return move_table_secure(p_source_table_id, p_target_table_id);
end;
$function$;
revoke all on function public.move_table_v2(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.move_table_v2(uuid, uuid, uuid) to public, anon, authenticated;

-- turno de caixa
drop function if exists public.open_cash_shift_secure(uuid, uuid, numeric, text, text);
drop function if exists public._open_cash_shift_secure_base(uuid, uuid, numeric, text);
CREATE OR REPLACE FUNCTION public.open_cash_shift_secure(p_store_id uuid, p_operator_user_id uuid, p_opening_float numeric, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid;
begin
  if exists (
    select 1 from cash_shifts
    where store_id = p_store_id and status = 'open'
      and operator_user_id is not distinct from p_operator_user_id
  ) then
    return jsonb_build_object('success', false, 'message', 'Você já tem um turno de caixa aberto.');
  end if;

  insert into cash_shifts (store_id, operator_user_id, opening_float, notes)
  values (p_store_id, p_operator_user_id, p_opening_float, p_notes)
  returning id into v_id;

  return jsonb_build_object('success', true, 'id', v_id);
exception when unique_violation then
  return jsonb_build_object('success', false, 'message', 'Você já tem um turno de caixa aberto.');
when foreign_key_violation then
  return jsonb_build_object('success', false, 'message', 'Não foi possível identificar o operador para abrir o turno.');
end;
$function$;
revoke all on function public.open_cash_shift_secure(uuid, uuid, numeric, text) from public, anon, authenticated;
grant execute on function public.open_cash_shift_secure(uuid, uuid, numeric, text) to public, anon, authenticated;
drop function if exists public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid, text);
drop function if exists public._close_cash_shift_secure_base(uuid, numeric, jsonb, numeric, uuid);
CREATE OR REPLACE FUNCTION public.close_cash_shift_secure(p_shift_id uuid, p_closing_counted_cash numeric, p_closing_cash_breakdown jsonb DEFAULT NULL::jsonb, p_max_tolerance numeric DEFAULT NULL::numeric, p_approved_by_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_shift cash_shifts%rowtype;
  v_expected numeric;
  v_difference numeric;
  v_approver store_users%rowtype;
  v_max_tolerance numeric;
  v_operator_name text;
begin
  select * into v_shift from cash_shifts where id = p_shift_id;
  if not found then
    return jsonb_build_object('success', false, 'message', 'Turno não encontrado.');
  end if;
  if v_shift.status = 'closed' then
    return jsonb_build_object('success', false, 'message', 'Este turno já está fechado.');
  end if;

  select (config->>'cash_shift_max_tolerance')::numeric into v_max_tolerance
  from stores where id = v_shift.store_id;

  v_expected := public._cash_shift_expected_cash(p_shift_id);
  v_difference := p_closing_counted_cash - v_expected;

  -- `v_max_tolerance > 0` (não só `is not null`) — 0 é "desligado", mesma
  -- convenção já usada em todo o resto do sistema pra este campo.
  if v_max_tolerance is not null and v_max_tolerance > 0 and abs(v_difference) > v_max_tolerance then
    select coalesce(name, 'Conta universal') into v_operator_name
    from store_users where id = v_shift.operator_user_id;

    insert into cash_shift_audit_events (store_id, shift_id, operator_user_id, operator_name, event_type, details)
    values (
      v_shift.store_id, p_shift_id, v_shift.operator_user_id, coalesce(v_operator_name, 'Operador'),
      'tolerancia_excedida',
      jsonb_build_object('esperado', v_expected, 'contado', p_closing_counted_cash, 'diferenca', v_difference, 'tolerancia', v_max_tolerance)
    );

    if p_approved_by_user_id is null then
      return jsonb_build_object(
        'success', false,
        'requires_approval', true,
        'message', 'Diferença acima do limite — precisa de aprovação de um supervisor.',
        'expected_cash', v_expected,
        'closing_counted_cash', p_closing_counted_cash,
        'difference', v_difference
      );
    end if;
    select * into v_approver from store_users
      where id = p_approved_by_user_id and store_id = v_shift.store_id;
    if not found or not (v_approver.role in ('owner', 'universal') or (v_approver.permissions->>'supervisiona_caixa')::boolean is true) then
      return jsonb_build_object('success', false, 'message', 'Usuário informado não tem permissão de supervisor.');
    end if;
  end if;

  update cash_shifts set
    closing_counted_cash = p_closing_counted_cash,
    closing_cash_breakdown = p_closing_cash_breakdown,
    approved_by_user_id = p_approved_by_user_id,
    closed_at = now(),
    status = 'closed'
  where id = p_shift_id;

  return jsonb_build_object(
    'success', true,
    'expected_cash', v_expected,
    'closing_counted_cash', p_closing_counted_cash,
    'difference', v_difference
  );
end;
$function$;
revoke all on function public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid) from public, anon, authenticated;
grant execute on function public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid) to public, anon, authenticated;

-- fechar conta: a v2 volta ao corpo de antes e a antiga (sem conferência) volta à chave anônima
drop function if exists public.close_table_orders_v2(uuid, text, jsonb, uuid, text);
drop function if exists public._close_table_orders_v2_base(uuid, text, jsonb, uuid, text);
CREATE OR REPLACE FUNCTION public.close_table_orders_v2(p_table_id uuid, p_payment_method text DEFAULT NULL::text, p_payment_details jsonb DEFAULT NULL::jsonb, p_operator_user_id uuid DEFAULT NULL::uuid, p_token text DEFAULT NULL::text)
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
revoke all on function public.close_table_orders_v2(uuid, text, jsonb, uuid, text) from public, anon, authenticated;
grant execute on function public.close_table_orders_v2(uuid, text, jsonb, uuid, text) to public, anon, authenticated;
grant execute on function public.close_table_orders_secure(uuid, text, jsonb) to public, anon, authenticated;

-- conferência de senha do modo Aberto (sem a prova)
CREATE OR REPLACE FUNCTION public.verify_store_staff_password_secure(p_store_id uuid, p_password text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_locked timestamptz;
  v_count int;
  v_user record;
  v_attempts int;
begin
  if p_store_id is null or coalesce(p_password, '') = '' then
    return jsonb_build_object('success', false, 'error', 'invalid');
  end if;

  select locked_until into v_locked from store_open_mode_attempts where store_id = p_store_id;
  if v_locked is not null and v_locked > now() then
    return jsonb_build_object('success', false, 'error', 'locked', 'seconds', ceil(extract(epoch from v_locked - now())));
  end if;

  select count(*) into v_count from store_users
   where store_id = p_store_id and role <> 'open' and password = p_password;

  if v_count = 1 then
    select id, name, role into v_user from store_users
     where store_id = p_store_id and role <> 'open' and password = p_password;
    delete from store_open_mode_attempts where store_id = p_store_id;
    return jsonb_build_object('success', true, 'user_id', v_user.id, 'name', v_user.name, 'role', v_user.role);
  end if;

  if v_count > 1 then
    return jsonb_build_object('success', false, 'error', 'ambiguous');
  end if;

  if exists (select 1 from store_users where store_id = p_store_id and role = 'open' and password = p_password) then
    return jsonb_build_object('success', false, 'error', 'conta_aberta');
  end if;

  insert into store_open_mode_attempts (store_id, attempts) values (p_store_id, 1)
  on conflict (store_id) do update set attempts = store_open_mode_attempts.attempts + 1
  returning attempts into v_attempts;
  if v_attempts >= 10 then
    update store_open_mode_attempts set attempts = 0, locked_until = now() + interval '1 minute' where store_id = p_store_id;
  end if;
  return jsonb_build_object('success', false, 'error', 'invalid');
end;
$function$;
revoke all on function public.verify_store_staff_password_secure(uuid, text) from public, anon, authenticated;
grant execute on function public.verify_store_staff_password_secure(uuid, text) to public, anon, authenticated;

drop table if exists public.provas_lancador;

-- funções de apoio da 198
drop function if exists public._ator_cortesia(jsonb, uuid);
drop function if exists public._ator_caixa(jsonb);
drop function if exists public._ator_pode(jsonb, uuid, text);
drop function if exists public._ator_dono(jsonb);
drop function if exists public._ator_master(jsonb);
drop function if exists public._ator_ok(jsonb);
drop function if exists public._sessao_ator(text, uuid);

notify pgrst, 'reload schema';
commit;
