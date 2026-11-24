-- 196: fecha no servidor os furos F-14, F-16 e a parte "revogar" do F-19 da lista final de falhas (ticket 27, robô robo:permissoes).
--
--  F-14  move_table_secure e cancel_pending_table_items_secure deixam de ser executáveis pela chave anônima.
--        (move_table_v2 e as demais v2 são security definer e continuam chamando a antiga como dono.
--         cancelPendingTableItems, que chamava a antiga, não tinha nenhuma tela usando e saiu do app.)
--  F-16  fetch_cancelamentos_secure, fetch_cash_shifts_history_secure e fetch_store_team_members_secure passam a exigir
--        a SESSÃO (token do login) de quem tem o papel certo, SEM depender de seg_flags.exigir_sessao (essa chave continua
--        desligada para o resto; aqui a conferência é sempre estrita).
--          - cancelamentos: dono, gerente (ou admin da loja), quem tem a permissão ver_excecoes, Master e conta universal.
--          - equipe da loja: dono, gerente (ou admin da loja), Master e conta universal.
--          - histórico de turnos: acima, mais o caixa (a tela do caixa mostra "Meu histórico" e "Ver histórico de turnos").
--  F-19  update_product_secure e set_product_sold_out_secure (antigas) deixam de ser executáveis pela chave anônima.
--        As telas passam para update_product_v2 e set_product_sold_out_v3, que recebem o token do login.
--
-- ORDEM DE DEPLOY (produção, quando o Joaquim mandar): 1) app novo (manda o token; cai no caminho antigo se esta migration
-- ainda não existe); 2) esta migration. App antigo (sem token) perde Equipe, histórico de turnos, cancelamentos e edição de
-- produto até atualizar. Sessão aberta ANTES da migration 182 (sem token) precisa sair e entrar de novo.
-- NÃO aplicada na produção. Cópia local: scripts/local/local.sh, banco ntb_vendas em 127.0.0.1:54430.
-- Plano de volta atrás: bloco comentado no fim deste arquivo.

begin;

-- ---------------------------------------------------------------------------------------------------------------------
-- Conferência estrita de sessão (ignora seg_flags). p_papeis = papéis de loja aceitos; admin da loja (permissions.admin)
-- e Master/universal sempre valem. 'open' (modo Aberto) nunca vale.
create or replace function public._sessao_estrita(p_token text, p_loja uuid, p_papeis text[]) returns boolean
language plpgsql stable security definer set search_path to 'public' as $$
declare s sessoes_app%rowtype; u store_users%rowtype;
begin
  if p_token is null or p_loja is null then return false; end if;
  select * into s from sessoes_app where token = p_token and expira_em > now();
  if not found then return false; end if;
  if s.tipo in ('admin', 'universal') then return true; end if;
  select * into u from store_users where id = s.user_id and store_id = p_loja;
  if not found or u.role = 'open' then return false; end if;
  return u.role = any(p_papeis) or coalesce(u.permissions->>'admin', '') = 'true';
end $$;
revoke all on function public._sessao_estrita(text, uuid, text[]) from public, anon, authenticated;

-- Dono da sessão (null se vencida/inexistente); usado para conferir permissão por pessoa.
create or replace function public._usuario_da_sessao(p_token text) returns uuid
language sql stable security definer set search_path to 'public' as $$
  select user_id from sessoes_app where token = p_token and expira_em > now();
$$;
revoke all on function public._usuario_da_sessao(text) from public, anon, authenticated;

-- Pode editar o cardápio (preço, nome, disponibilidade...)? Mesma regra da tela (lib/rolePermissions.ts, roleCanOr com legado true):
-- dono/Master/universal sim; Aberto nunca; valor salvo na matriz da loja vence; sem valor salvo, quem tem a aba Cardápio
-- (gerente, salvo permissions.menu = false; caixa/garçom só com permissions.menu = true).
create or replace function public._sessao_pode_cardapio(p_token text, p_loja uuid, p_acao text) returns boolean
language plpgsql stable security definer set search_path to 'public' as $$
declare s sessoes_app%rowtype; u store_users%rowtype; v jsonb;
begin
  if p_token is null or p_loja is null then return false; end if;
  select * into s from sessoes_app where token = p_token and expira_em > now();
  if not found then return false; end if;
  if s.tipo in ('admin', 'universal') then return true; end if;
  select * into u from store_users where id = s.user_id and store_id = p_loja;
  if not found or u.role = 'open' then return false; end if;
  if u.role = 'owner' then return true; end if;
  select st.config->'role_permissions'->u.role->p_acao into v from stores st where st.id = p_loja;
  if v is not null and jsonb_typeof(v) = 'boolean' then return (v #>> '{}')::boolean; end if;
  if u.role = 'manager' then return coalesce(u.permissions->>'menu', '') <> 'false'; end if;
  return coalesce(u.permissions->>'menu', '') = 'true';
end $$;
revoke all on function public._sessao_pode_cardapio(text, uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- F-14: revogar as duas antigas.
revoke execute on function public.move_table_secure(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.cancel_pending_table_items_secure(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- F-16: leituras com sessão.
-- Cancelamentos: só troca a conferência (a função já recebia p_token desde a 193; o resto do corpo é o da 193).
do $mig$
declare v_def text;
begin
  select pg_get_functiondef(p.oid) into v_def from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = 'fetch_cancelamentos_secure';
  if v_def is null or position('_sessao_equipe_ok(p_token, p_store_id, false)' in v_def) = 0 then
    raise exception 'fetch_cancelamentos_secure não está como na 193; confira antes de aplicar a 196';
  end if;
  v_def := replace(v_def, 'if not _sessao_equipe_ok(p_token, p_store_id, false) then raise exception ''sessao''; end if;',
    'if not (_sessao_estrita(p_token, p_store_id, array[''owner'', ''manager'']) or operator_can_secure(p_store_id, _usuario_da_sessao(p_token), ''ver_excecoes'') and _sessao_estrita(p_token, p_store_id, array[''owner'', ''manager'', ''cashier'', ''waiter''])) then raise exception ''sessao''; end if;');
  if position('_sessao_estrita' in v_def) = 0 then raise exception 'troca da conferência em fetch_cancelamentos_secure não aplicou'; end if;
  execute v_def;
end $mig$;
revoke all on function public.fetch_cancelamentos_secure(uuid, timestamptz, timestamptz, text) from public;
grant execute on function public.fetch_cancelamentos_secure(uuid, timestamptz, timestamptz, text) to anon, authenticated;

-- Equipe da loja: ganha p_token (a assinatura de 1 argumento sai, senão o PostgREST não sabe qual chamar).
drop function if exists public.fetch_store_team_members_secure(uuid);
create or replace function public.fetch_store_team_members_secure(p_store_id uuid, p_token text default null)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not _sessao_estrita(p_token, p_store_id, array['owner', 'manager']) then raise exception 'sessao'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', id, 'store_id', store_id, 'name', name, 'email', email,
      'role', role, 'must_change_password', must_change_password, 'permissions', permissions,
      'assigned_table_ids', assigned_table_ids, 'photo_url', photo_url
    ) order by name)
    from store_users where store_id = p_store_id
  ), '[]'::jsonb);
end $$;
revoke all on function public.fetch_store_team_members_secure(uuid, text) from public;
grant execute on function public.fetch_store_team_members_secure(uuid, text) to anon, authenticated;

-- Histórico de turnos de caixa: mesmo corpo da 054, com a sessão (dono, gerente, caixa, Master, universal).
drop function if exists public.fetch_cash_shifts_history_secure(uuid, integer);
create or replace function public.fetch_cash_shifts_history_secure(p_store_id uuid, p_limit integer default 30, p_token text default null)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
begin
  if not _sessao_estrita(p_token, p_store_id, array['owner', 'manager', 'cashier']) then raise exception 'sessao'; end if;
  return (
    select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
    from (
      select
        cs.id, cs.opened_at, cs.closed_at, cs.opening_float, cs.closing_counted_cash, cs.status, cs.notes,
        su.name as operator_name,
        case when cs.status = 'closed'
          then cs.closing_counted_cash - public._cash_shift_expected_cash(cs.id)
          else null
        end as difference
      from cash_shifts cs
      left join store_users su on su.id = cs.operator_user_id
      where cs.store_id = p_store_id
      order by cs.opened_at desc
      limit least(coalesce(p_limit, 30), 100)
    ) t
  );
end $$;
revoke all on function public.fetch_cash_shifts_history_secure(uuid, integer, text) from public;
grant execute on function public.fetch_cash_shifts_history_secure(uuid, integer, text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- F-19: versões com sessão e revogação das antigas.
-- update_product_v2: mesmos argumentos de update_product_secure + p_token; confere a permissão de editar cardápio e chama a antiga como dono.
create or replace function public.update_product_v2(
  p_product_id uuid, p_store_id uuid,
  p_name text default null, p_description text default null, p_price numeric default null, p_category_id uuid default null,
  p_image_url text default null, p_prep_time_minutes integer default null, p_destination text default null, p_available boolean default null,
  p_promo_price numeric default null, p_clear_promo_price boolean default false, p_featured boolean default null, p_tags text[] default null,
  p_ncm text default null, p_cost_price numeric default null, p_clear_cost_price boolean default false,
  p_stock_alert_threshold integer default null, p_clear_stock_alert_threshold boolean default false,
  p_token text default null)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not _sessao_pode_cardapio(p_token, p_store_id, 'editar_cardapio') then
    raise exception 'sem permissão para editar o cardápio' using errcode = '42501';
  end if;
  perform public.update_product_secure(p_product_id, p_store_id, p_name, p_description, p_price, p_category_id, p_image_url,
    p_prep_time_minutes, p_destination, p_available, p_promo_price, p_clear_promo_price, p_featured, p_tags, p_ncm, p_cost_price,
    p_clear_cost_price, p_stock_alert_threshold, p_clear_stock_alert_threshold);
end $$;
revoke all on function public.update_product_v2(uuid, uuid, text, text, numeric, uuid, text, integer, text, boolean, numeric, boolean, boolean, text[], text, numeric, boolean, integer, boolean, text) from public;
grant execute on function public.update_product_v2(uuid, uuid, text, text, numeric, uuid, text, integer, text, boolean, numeric, boolean, boolean, text[], text, numeric, boolean, integer, boolean, text) to anon, authenticated;

-- set_product_sold_out_v3: mesma regra da v2 (só dono/gerente, Master e universal), mas pela sessão: a conta universal, que a v2 não
-- alcança (a tela não tem o uuid dela), passa a funcionar sem a função antiga.
create or replace function public.set_product_sold_out_v3(p_store_id uuid, p_product_id uuid, p_sold_out boolean, p_token text default null)
returns boolean language plpgsql security definer set search_path to 'public' as $$
begin
  if not _sessao_estrita(p_token, p_store_id, array['owner', 'manager']) then
    raise exception 'só gerente ou dono marca produto como esgotado' using errcode = '42501';
  end if;
  update products set sold_out = coalesce(p_sold_out, false) where id = p_product_id and store_id = p_store_id;
  return found;
end $$;
revoke all on function public.set_product_sold_out_v3(uuid, uuid, boolean, text) from public;
grant execute on function public.set_product_sold_out_v3(uuid, uuid, boolean, text) to anon, authenticated;

revoke execute on function public.update_product_secure(uuid, uuid, text, text, numeric, uuid, text, integer, text, boolean, numeric, boolean, boolean, text[], text, numeric, boolean, integer, boolean) from public, anon, authenticated;
revoke execute on function public.set_product_sold_out_secure(uuid, uuid, boolean) from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;

-- =====================================================================================================================
-- PLANO DE VOLTA ATRÁS (rodar só se a 196 precisar sair; reabre os furos F-14, F-16 e F-19):
--
-- begin;
-- grant execute on function public.move_table_secure(uuid, uuid) to anon, authenticated;
-- grant execute on function public.cancel_pending_table_items_secure(uuid) to anon, authenticated;
-- grant execute on function public.update_product_secure(uuid, uuid, text, text, numeric, uuid, text, integer, text, boolean, numeric, boolean, boolean, text[], text, numeric, boolean, integer, boolean) to anon, authenticated;
-- grant execute on function public.set_product_sold_out_secure(uuid, uuid, boolean) to anon, authenticated;
-- drop function if exists public.update_product_v2(uuid, uuid, text, text, numeric, uuid, text, integer, text, boolean, numeric, boolean, boolean, text[], text, numeric, boolean, integer, boolean, text);
-- drop function if exists public.set_product_sold_out_v3(uuid, uuid, boolean, text);
-- drop function if exists public.fetch_store_team_members_secure(uuid, text);
-- create or replace function public.fetch_store_team_members_secure(p_store_id uuid) returns jsonb language plpgsql security definer set search_path to 'public' as $f$
-- begin
--   return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'store_id', store_id, 'name', name, 'email', email,
--     'role', role, 'must_change_password', must_change_password, 'permissions', permissions,
--     'assigned_table_ids', assigned_table_ids, 'photo_url', photo_url) order by name) from store_users where store_id = p_store_id), '[]'::jsonb);
-- end; $f$;
-- grant execute on function public.fetch_store_team_members_secure(uuid) to anon, authenticated;
-- drop function if exists public.fetch_cash_shifts_history_secure(uuid, integer, text);
-- create or replace function public.fetch_cash_shifts_history_secure(p_store_id uuid, p_limit integer default 30) returns jsonb language sql stable security definer set search_path to 'public' as $f$
--   select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) from (
--     select cs.id, cs.opened_at, cs.closed_at, cs.opening_float, cs.closing_counted_cash, cs.status, cs.notes, su.name as operator_name,
--       case when cs.status = 'closed' then cs.closing_counted_cash - public._cash_shift_expected_cash(cs.id) else null end as difference
--     from cash_shifts cs left join store_users su on su.id = cs.operator_user_id
--     where cs.store_id = p_store_id order by cs.opened_at desc limit least(coalesce(p_limit, 30), 100)) t;
-- $f$;
-- grant execute on function public.fetch_cash_shifts_history_secure(uuid, integer) to anon, authenticated;
-- commit;
-- -- fetch_cancelamentos_secure: reaplicar o trecho "create or replace function public.fetch_cancelamentos_secure" de 193_cancelamentos_detalhados.sql.
-- -- Funções de apoio (_sessao_estrita, _usuario_da_sessao, _sessao_pode_cardapio): podem ficar (sem acesso de anon) ou ser apagadas com drop function.
-- notify pgrst, 'reload schema';
