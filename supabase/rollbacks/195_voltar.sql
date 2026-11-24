-- Volta atrás da 195: devolve move_table_secure, cancel_pending_table_items_secure, update_product_secure e set_product_sold_out_secure à chave anônima,
-- devolve fetch_cancelamentos_secure, fetch_store_team_members_secure e fetch_cash_shifts_history_secure aos corpos de antes (sem conferência de sessão)
-- e apaga update_product_v2, set_product_sold_out_v3 e as funções de apoio da 195. Reabre F-14, F-16 e F-19.
-- Os corpos abaixo são os que estavam no banco de produção (backup de 21/11/2026) antes da 195. Rodar só na ORDEM de supabase/rollbacks/ORDEM.md
-- (203 a 195, de trás para frente). Não apaga nem altera nenhum dado.
begin;

grant execute on function public.move_table_secure(uuid, uuid) to public, anon, authenticated;
grant execute on function public.cancel_pending_table_items_secure(uuid) to public, anon, authenticated;
grant execute on function public.update_product_secure(uuid, uuid, text, text, numeric, uuid, text, integer, text, boolean, numeric, boolean, boolean, text[], text, numeric, boolean, integer, boolean) to public, anon, authenticated;
grant execute on function public.set_product_sold_out_secure(uuid, uuid, boolean) to public, anon, authenticated;

drop function if exists public.update_product_v2(uuid, uuid, text, text, numeric, uuid, text, integer, text, boolean, numeric, boolean, boolean, text[], text, numeric, boolean, integer, boolean, text);
drop function if exists public.set_product_sold_out_v3(uuid, uuid, boolean, text);

CREATE OR REPLACE FUNCTION public.fetch_cancelamentos_secure(p_store_id uuid, p_inicio timestamp with time zone DEFAULT NULL::timestamp with time zone, p_fim timestamp with time zone DEFAULT NULL::timestamp with time zone, p_token text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not _sessao_equipe_ok(p_token, p_store_id, false) then raise exception 'sessao'; end if;
  return coalesce((
    select jsonb_agg(row_to_json(t) order by t.cancelado_em desc) from (
      select e.id, e.created_at as cancelado_em,
        coalesce(e.details->>'produto', p.name, 'Produto') as produto,
        coalesce((e.details->>'quantidade')::numeric, oi.quantity) as quantidade,
        coalesce((e.details->>'valor')::numeric, 0) as valor,
        e.details->>'motivo' as motivo,
        coalesce(e.details->>'autorizado_por', case when (e.details->>'sem_senha')::boolean then null else e.operator_name end) as autorizado_por,
        coalesce(e.details->>'solicitado_por', e.operator_name) as cancelado_por,
        coalesce((e.details->>'sem_senha')::boolean, false) as sem_senha,
        coalesce((e.details->>'parcial')::boolean, false) as parcial,
        e.details->>'status_anterior' as status_anterior,
        coalesce(e.details->>'tipo', o.order_type) as tipo,
        coalesce((e.details->>'mesa')::int, (select tb.number from tables tb where tb.id = o.table_id)) as mesa,
        coalesce(e.details->>'cliente', nullif(btrim(coalesce(o.customer_name, '')), '')) as cliente,
        coalesce((e.details->>'pedido_em')::timestamptz, oi.created_at) as pedido_em,
        coalesce(e.details->>'lancado_por', oi.added_by_name) as lancado_por,
        coalesce(e.details->>'lancado_papel', oi.added_by_role) as lancado_papel,
        coalesce(ps.name, case coalesce(p.destination, '') when 'bar' then 'Bar' when 'kitchen' then 'Cozinha' else null end) as setor
      from cash_shift_audit_events e
      left join order_items oi on oi.id = case when coalesce(e.details->>'item_id', '') ~ '^[0-9a-f-]{36}$' then (e.details->>'item_id')::uuid end
      left join orders o on o.id = oi.order_id
      left join products p on p.id = oi.product_id
      left join categories c on c.id = p.category_id
      left join print_sectors ps on ps.id = coalesce(p.sector_id, c.sector_id)
      where e.store_id = p_store_id and e.event_type = 'item_cancelado'
        and (p_inicio is null or e.created_at >= p_inicio)
        and (p_fim is null or e.created_at < p_fim)
      order by e.created_at desc
      limit 2000
    ) t), '[]'::jsonb);
end $function$;
revoke all on function public.fetch_cancelamentos_secure(uuid, timestamptz, timestamptz, text) from public, anon, authenticated;
grant execute on function public.fetch_cancelamentos_secure(uuid, timestamptz, timestamptz, text) to public, anon, authenticated;

drop function if exists public.fetch_store_team_members_secure(uuid, text);
CREATE OR REPLACE FUNCTION public.fetch_store_team_members_secure(p_store_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', id, 'store_id', store_id, 'name', name, 'email', email,
      'role', role, 'must_change_password', must_change_password, 'permissions', permissions,
      'assigned_table_ids', assigned_table_ids, 'photo_url', photo_url
    ) order by name)
    from store_users where store_id = p_store_id
  ), '[]'::jsonb);
end;
$function$;
revoke all on function public.fetch_store_team_members_secure(uuid) from public, anon, authenticated;
grant execute on function public.fetch_store_team_members_secure(uuid) to public, anon, authenticated;

drop function if exists public.fetch_cash_shifts_history_secure(uuid, integer, text);
CREATE OR REPLACE FUNCTION public.fetch_cash_shifts_history_secure(p_store_id uuid, p_limit integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  from (
    select
      cs.id,
      cs.opened_at,
      cs.closed_at,
      cs.opening_float,
      cs.closing_counted_cash,
      cs.status,
      cs.notes,
      su.name as operator_name,
      -- Diferença só faz sentido pra turno já fechado; turno aberto (no
      -- máximo 1 por loja, migration 051) nunca aparece aqui com diferença
      -- calculada — evita rodar _cash_shift_expected_cash à toa pra ele.
      case when cs.status = 'closed'
        then cs.closing_counted_cash - public._cash_shift_expected_cash(cs.id)
        else null
      end as difference
    from cash_shifts cs
    left join store_users su on su.id = cs.operator_user_id
    where cs.store_id = p_store_id
    order by cs.opened_at desc
    limit least(coalesce(p_limit, 30), 100)
  ) t;
$function$;
revoke all on function public.fetch_cash_shifts_history_secure(uuid, integer) from public, anon, authenticated;
grant execute on function public.fetch_cash_shifts_history_secure(uuid, integer) to public, anon, authenticated;

-- funções de apoio da 195 (nenhuma função das migrations seguintes, já desfeitas, chama estas)
drop function if exists public._sessao_estrita(text, uuid, text[]);
drop function if exists public._usuario_da_sessao(text);
drop function if exists public._sessao_pode_cardapio(text, uuid, text);

notify pgrst, 'reload schema';
commit;
