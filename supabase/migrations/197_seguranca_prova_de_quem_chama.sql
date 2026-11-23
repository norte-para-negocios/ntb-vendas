-- 197: fecha no servidor F-15, F-17, F-18 e F-21 da lista final de falhas (ticket 29, robô robo:permissoes).
--
--  O servidor passa a PROVAR quem chama pelo TOKEN DE SESSÃO do login (o mesmo da 182/195/196), sem depender de
--  seg_flags.exigir_sessao e sem pedir senha nova a ninguém. O uuid que o app manda deixa de ser prova de nada: o servidor
--  usa o dono do token. Nada que a tela mostra muda; só quem chama sem sessão (ou com sessão sem a permissão) é recusado.
--
--  F-15  cancel_order_item_v2 e move_table_v2 ganham p_token: sessão da loja + permissão da matriz (operator_can_secure);
--        um uuid diferente do dono do token é recusado (uuid forjado de gerente não vale mais).
--  F-17  toggle_service_fee_secure ganha p_token (qualquer pessoa logada da loja, como a tela deixa; o modo Aberto não).
--        close_table_orders_secure (antiga, sem nenhuma conferência) deixa de ser executável pela chave anônima: a tela usa a v2.
--        close_cash_shift_secure ganha p_token: só o dono do turno, gerente, dono, Master ou conta universal fecha.
--  F-18  open_cash_shift_secure: só quem tem a aba Caixa (permissions.caixa), dono, Master ou universal, e só no próprio nome.
--        close_table_orders_v2: pagamento COURTESY (cortesia/100% de desconto) só com sessão de quem tem a aba Caixa, dono,
--        Master ou universal (loja sem o módulo Caixa: qualquer pessoa logada, como a tela). Os demais pagamentos seguem como eram.
--  F-21  create_order_secure/create_order_v3 ganham p_token e p_prova: pedido de garçom no NOME DE UMA PESSOA DA EQUIPE só
--        grava com a sessão dessa pessoa (token) ou com a PROVA da senha dela. A prova nasce na conferência de senha do modo
--        Aberto (verify_store_staff_password_secure devolve `prova`, vale 30 dias, só para aquela pessoa e loja, e NÃO é sessão).
--        Nome que não é de ninguém da equipe e o cliente do QR (role 'cliente') seguem sem prova.
--
-- Fluxos que seguem como eram: cancelar/mover com a SENHA de quem autoriza (cancelar_itens_v3, transfer_items_v2: o
-- autorizador é provado pela senha dentro do servidor); modo Aberto (só lança pedido, agora com a prova da senha);
-- aprovação de supervisor no fechamento de caixa (verify_cash_supervisor_secure).
--
-- ORDEM DE DEPLOY (produção, quando o Joaquim mandar): 1) app novo (manda o token e a prova; cai no caminho antigo por
-- PGRST202 se a migration ainda não existe); 2) esta migration. App antigo (sem token/prova) perde: cancelar/trocar de
-- mesa por uuid, tirar taxa, abrir/fechar caixa, cortesia e lançar pedido no nome de pessoa da equipe. Sessão aberta antes
-- da 182 (sem token) precisa sair e entrar de novo; computador do modo Aberto precisa conferir a senha uma vez COM internet
-- depois do app novo (a prova vem dessa conferência).
-- NÃO aplicada na produção. Cópia local: scripts/local/local.sh, banco ntb_vendas em 127.0.0.1:54430.
-- Plano de volta atrás: bloco comentado no fim deste arquivo.

begin;

-- ---------------------------------------------------------------------------------------------------------------------
-- Provas de senha (modo Aberto). Tabela própria: NÃO é sessão (nenhuma função de conta/configuração a aceita).
create table if not exists public.provas_lancador (
  token text primary key,
  user_id uuid not null,
  store_id uuid not null,
  criado_em timestamptz not null default now(),
  expira_em timestamptz not null default now() + interval '30 days'
);
create index if not exists provas_lancador_user on public.provas_lancador (user_id);
alter table public.provas_lancador enable row level security;
revoke all on table public.provas_lancador from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- Quem chama, pela sessão (ignora seg_flags). jsonb: ok, user_id, role, permissions, master (Master/universal: vale em qualquer loja).
create or replace function public._sessao_ator(p_token text, p_loja uuid) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare s sessoes_app%rowtype; u store_users%rowtype;
begin
  if p_token is null or p_loja is null then return jsonb_build_object('ok', false); end if;
  select * into s from sessoes_app where token = p_token and expira_em > now();
  if not found then return jsonb_build_object('ok', false); end if;
  if s.tipo in ('admin', 'universal') then
    return jsonb_build_object('ok', true, 'user_id', s.user_id, 'role', s.tipo, 'permissions', '{}'::jsonb, 'master', true);
  end if;
  select * into u from store_users where id = s.user_id and store_id = p_loja;
  if not found or u.role = 'open' then return jsonb_build_object('ok', false); end if;
  return jsonb_build_object('ok', true, 'user_id', u.id, 'role', u.role, 'permissions', coalesce(u.permissions, '{}'::jsonb), 'master', false);
end $$;
revoke all on function public._sessao_ator(text, uuid) from public, anon, authenticated;

create or replace function public._ator_ok(p_ator jsonb) returns boolean
language sql immutable as $$ select coalesce((p_ator->>'ok')::boolean, false) $$;
revoke all on function public._ator_ok(jsonb) from public, anon, authenticated;

create or replace function public._ator_master(p_ator jsonb) returns boolean
language sql immutable as $$ select coalesce((p_ator->>'master')::boolean, false) $$;
revoke all on function public._ator_master(jsonb) from public, anon, authenticated;

-- Dono, gerente-nível alto (owner/universal) da loja.
create or replace function public._ator_dono(p_ator jsonb) returns boolean
language sql immutable as $$ select _ator_master(p_ator) or p_ator->>'role' in ('owner', 'universal') $$;
revoke all on function public._ator_dono(jsonb) from public, anon, authenticated;

-- Permissão da matriz (cancelar_item, cancelar_pedido, trocar_mesa...): a mesma regra de operator_can_secure.
create or replace function public._ator_pode(p_ator jsonb, p_loja uuid, p_acao text) returns boolean
language sql stable security definer set search_path to 'public' as $$
  select _ator_ok(p_ator) and (_ator_master(p_ator) or operator_can_secure(p_loja, (p_ator->>'user_id')::uuid, p_acao));
$$;
revoke all on function public._ator_pode(jsonb, uuid, text) from public, anon, authenticated;

-- A aba Caixa (regra da tela): dono/Master/universal, ou quem tem permissions.caixa.
create or replace function public._ator_caixa(p_ator jsonb) returns boolean
language sql immutable as $$
  select _ator_ok(p_ator) and (_ator_dono(p_ator) or coalesce(p_ator->'permissions'->>'caixa', '') = 'true');
$$;
revoke all on function public._ator_caixa(jsonb) from public, anon, authenticated;

-- Quem recebe pagamento e pode dar cortesia: com o módulo Caixa ligado na loja, só quem tem a aba Caixa (ou dono/Master);
-- sem o módulo, qualquer pessoa logada recebe (como a tela).
create or replace function public._ator_cortesia(p_ator jsonb, p_loja uuid) returns boolean
language sql stable security definer set search_path to 'public' as $$
  select _ator_ok(p_ator) and (
    _ator_dono(p_ator)
    or coalesce((select config->'modules'->>'caixa' from stores where id = p_loja), '') <> 'true'
    or coalesce(p_ator->'permissions'->>'caixa', '') = 'true');
$$;
revoke all on function public._ator_cortesia(jsonb, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- F-17: taxa de serviço.
drop function if exists public.toggle_service_fee_secure(uuid, boolean);
create or replace function public.toggle_service_fee_secure(p_table_id uuid, p_removed boolean, p_token text default null)
returns void language plpgsql security definer set search_path to 'public' as $$
declare v_loja uuid;
begin
  select store_id into v_loja from tables where id = p_table_id;
  if v_loja is null or not _ator_ok(_sessao_ator(p_token, v_loja)) then raise exception 'Sessão vencida. Saia e entre de novo.'; end if;
  update tables set service_fee_removed = p_removed where id = p_table_id;
end $$;
revoke all on function public.toggle_service_fee_secure(uuid, boolean, text) from public;
grant execute on function public.toggle_service_fee_secure(uuid, boolean, text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- F-15: cancelar item e trocar de mesa por uuid.
drop function if exists public.cancel_order_item_v2(uuid, uuid, text, text, text);
create or replace function public.cancel_order_item_v2(p_item_id uuid, p_operator_user_id uuid, p_operator_name text default null, p_reason text default null, p_action text default 'cancelar_item', p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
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
$$;
revoke all on function public.cancel_order_item_v2(uuid, uuid, text, text, text, text) from public;
grant execute on function public.cancel_order_item_v2(uuid, uuid, text, text, text, text) to anon, authenticated;

drop function if exists public.move_table_v2(uuid, uuid, uuid);
create or replace function public.move_table_v2(p_source_table_id uuid, p_target_table_id uuid, p_operator_user_id uuid, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_store uuid; v_store_t uuid; a jsonb;
begin
  select store_id into v_store from tables where id = p_source_table_id;
  select store_id into v_store_t from tables where id = p_target_table_id;
  if v_store is null or v_store is distinct from v_store_t then
    return jsonb_build_object('success', false, 'message', 'Mesa inválida.');
  end if;
  a := _sessao_ator(p_token, v_store);
  if not _ator_ok(a) then return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.'); end if;
  if not _ator_master(a) and p_operator_user_id is distinct from (a->>'user_id')::uuid then
    return jsonb_build_object('success', false, 'message', 'Sem permissão: o operador não é quem está logado.');
  end if;
  if not _ator_pode(a, v_store, 'trocar_mesa') then
    return jsonb_build_object('success', false, 'message', 'Sem permissão: só o gerente (ou quem tem a permissão de trocas) troca de mesa.');
  end if;
  perform set_config('ntb.trocar_mesa_ok', '1', true);
  return move_table_secure(p_source_table_id, p_target_table_id);
end;
$$;
revoke all on function public.move_table_v2(uuid, uuid, uuid, text) from public;
grant execute on function public.move_table_v2(uuid, uuid, uuid, text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- F-17/F-18: turno de caixa. A função de antes vira _base (corpo intacto, sem acesso da chave anônima); a nova confere a sessão.
alter function public.open_cash_shift_secure(uuid, uuid, numeric, text) rename to _open_cash_shift_secure_base;
revoke all on function public._open_cash_shift_secure_base(uuid, uuid, numeric, text) from public, anon, authenticated;
create or replace function public.open_cash_shift_secure(p_store_id uuid, p_operator_user_id uuid, p_opening_float numeric, p_notes text default null, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare a jsonb;
begin
  a := _sessao_ator(p_token, p_store_id);
  if not _ator_ok(a) then return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.'); end if;
  if not _ator_caixa(a) then return jsonb_build_object('success', false, 'message', 'Sem permissão: só quem tem a aba Caixa abre o turno.'); end if;
  if not _ator_master(a) and p_operator_user_id is distinct from (a->>'user_id')::uuid then
    return jsonb_build_object('success', false, 'message', 'Sem permissão: o turno só abre no nome de quem está logado.');
  end if;
  return _open_cash_shift_secure_base(p_store_id, p_operator_user_id, p_opening_float, p_notes);
end $$;
revoke all on function public.open_cash_shift_secure(uuid, uuid, numeric, text, text) from public;
grant execute on function public.open_cash_shift_secure(uuid, uuid, numeric, text, text) to anon, authenticated;

alter function public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid) rename to _close_cash_shift_secure_base;
revoke all on function public._close_cash_shift_secure_base(uuid, numeric, jsonb, numeric, uuid) from public, anon, authenticated;
create or replace function public.close_cash_shift_secure(p_shift_id uuid, p_closing_counted_cash numeric, p_closing_cash_breakdown jsonb default null, p_max_tolerance numeric default null, p_approved_by_user_id uuid default null, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare sh cash_shifts%rowtype; a jsonb;
begin
  select * into sh from cash_shifts where id = p_shift_id;
  if not found then return jsonb_build_object('success', false, 'message', 'Turno não encontrado.'); end if;
  a := _sessao_ator(p_token, sh.store_id);
  if not _ator_ok(a) then return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.'); end if;
  -- o dono do turno, ou gerente/dono/Master/universal
  if not (_ator_dono(a) or a->>'role' = 'manager' or (sh.operator_user_id is not null and sh.operator_user_id = (a->>'user_id')::uuid)) then
    return jsonb_build_object('success', false, 'message', 'Sem permissão: só quem abriu o turno, o gerente ou o dono fecha o caixa.');
  end if;
  return _close_cash_shift_secure_base(p_shift_id, p_closing_counted_cash, p_closing_cash_breakdown, p_max_tolerance, p_approved_by_user_id);
end $$;
revoke all on function public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid, text) from public;
grant execute on function public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid, text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- F-17/F-18: cortesia. A antiga (sem conferência nenhuma) sai da chave anônima; a v2 confere a sessão quando o pagamento é COURTESY.
revoke execute on function public.close_table_orders_secure(uuid, text, jsonb) from public, anon, authenticated;

alter function public.close_table_orders_v2(uuid, text, jsonb, uuid, text) rename to _close_table_orders_v2_base;
revoke all on function public._close_table_orders_v2_base(uuid, text, jsonb, uuid, text) from public, anon, authenticated;
create or replace function public.close_table_orders_v2(p_table_id uuid, p_payment_method text default null, p_payment_details jsonb default null, p_operator_user_id uuid default null, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_store uuid; a jsonb; v_cortesia boolean;
begin
  select store_id into v_store from tables where id = p_table_id;
  if found then
    v_cortesia := upper(coalesce(p_payment_method, '')) = 'COURTESY'
      or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_payment_details->'methods') = 'array' then p_payment_details->'methods' else '[]'::jsonb end) m
                  where upper(coalesce(m->>'method', '')) = 'COURTESY');
    if v_cortesia then
      a := _sessao_ator(p_token, v_store);
      if not _ator_ok(a) then return jsonb_build_object('success', false, 'code', 'sessao', 'message', 'Sessão vencida. Saia e entre de novo.'); end if;
      if not _ator_cortesia(a, v_store)
         or (not _ator_master(a) and p_operator_user_id is not null and p_operator_user_id is distinct from (a->>'user_id')::uuid) then
        return jsonb_build_object('success', false, 'code', 'sem_permissao', 'message', 'Sem permissão: só quem recebe pagamento dá cortesia.');
      end if;
    end if;
  end if;
  return _close_table_orders_v2_base(p_table_id, p_payment_method, p_payment_details, p_operator_user_id, p_token);
end $$;
revoke all on function public.close_table_orders_v2(uuid, text, jsonb, uuid, text) from public;
grant execute on function public.close_table_orders_v2(uuid, text, jsonb, uuid, text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- F-21: a conferência de senha do modo Aberto devolve a prova (a mesma conta de antes, mais `prova` quando acerta).
create or replace function public.verify_store_staff_password_secure(p_store_id uuid, p_password text)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_locked timestamptz;
  v_count int;
  v_user record;
  v_attempts int;
  v_prova text;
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
    -- prova de que ESTA pessoa digitou a senha dela (reaproveita a que ainda tem mais de 15 dias)
    delete from provas_lancador where expira_em < now();
    select token into v_prova from provas_lancador
     where user_id = v_user.id and store_id = p_store_id and expira_em > now() + interval '15 days' limit 1;
    if v_prova is null then
      v_prova := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
      insert into provas_lancador (token, user_id, store_id) values (v_prova, v_user.id, p_store_id);
    end if;
    return jsonb_build_object('success', true, 'user_id', v_user.id, 'name', v_user.name, 'role', v_user.role, 'prova', v_prova);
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
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- F-21: lançar pedido. A create_order_secure de antes vira _base; a nova confere quem lança quando o nome é de alguém da equipe.
alter function public.create_order_secure(uuid, uuid, text, text, jsonb, text, text) rename to _create_order_secure_base;
revoke all on function public._create_order_secure_base(uuid, uuid, text, text, jsonb, text, text) from public, anon, authenticated;
create or replace function public.create_order_secure(p_table_id uuid, p_store_id uuid, p_order_type text, p_customer_name text, p_items jsonb, p_added_by_role text default 'cliente', p_added_by_name text default null, p_token text default null, p_prova text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_nome text; a jsonb; v_ok boolean := false;
begin
  v_nome := lower(btrim(coalesce(p_added_by_name, '')));
  if p_added_by_role = 'garcom' and v_nome <> ''
     and (exists (select 1 from store_users where store_id = p_store_id and role <> 'open' and lower(btrim(name)) = v_nome)
          or exists (select 1 from universal_users where lower(btrim(name)) = v_nome)) then
    a := _sessao_ator(p_token, p_store_id);
    if _ator_ok(a) then
      v_ok := _ator_master(a) or exists (select 1 from store_users where id = (a->>'user_id')::uuid and lower(btrim(name)) = v_nome);
    end if;
    if not v_ok and p_prova is not null then
      v_ok := exists (select 1 from provas_lancador p join store_users u on u.id = p.user_id
                       where p.token = p_prova and p.store_id = p_store_id and p.expira_em > now() and lower(btrim(u.name)) = v_nome);
    end if;
    if not v_ok then
      return jsonb_build_object('success', false, 'message', 'Não foi possível confirmar quem está lançando o pedido. Saia e entre de novo.');
    end if;
  end if;
  return _create_order_secure_base(p_table_id, p_store_id, p_order_type, p_customer_name, p_items, p_added_by_role, p_added_by_name);
end $$;
revoke all on function public.create_order_secure(uuid, uuid, text, text, jsonb, text, text, text, text) from public;
grant execute on function public.create_order_secure(uuid, uuid, text, text, jsonb, text, text, text, text) to anon, authenticated;

drop function if exists public.create_order_v3(uuid, uuid, text, text, jsonb, text, text, uuid);
create or replace function public.create_order_v3(p_table_id uuid, p_store_id uuid, p_order_type text, p_customer_name text, p_items jsonb, p_added_by_role text, p_added_by_name text, p_client_request_id uuid, p_token text default null, p_prova text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_prev jsonb;
  v_res jsonb;
begin
  if p_client_request_id is null then
    return create_order_secure(p_table_id, p_store_id, p_order_type, p_customer_name, p_items, p_added_by_role, p_added_by_name, p_token, p_prova);
  end if;

  -- serializa tentativas com o mesmo id (reenvio simultâneo)
  perform pg_advisory_xact_lock(hashtextextended(p_client_request_id::text, 0));

  select response into v_prev from order_requests
   where client_request_id = p_client_request_id and store_id = p_store_id;
  if v_prev is not null then
    return v_prev || jsonb_build_object('duplicado', true);
  end if;

  v_res := create_order_secure(p_table_id, p_store_id, p_order_type, p_customer_name, p_items, p_added_by_role, p_added_by_name, p_token, p_prova);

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
$$;
revoke all on function public.create_order_v3(uuid, uuid, text, text, jsonb, text, text, uuid, text, text) from public;
grant execute on function public.create_order_v3(uuid, uuid, text, text, jsonb, text, text, uuid, text, text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;

-- =====================================================================================================================
-- PLANO DE VOLTA ATRÁS (rodar só se a 197 precisar sair; reabre F-15, F-17, F-18 e F-21):
--
-- begin;
-- -- pedido: volta a base e a v3 de 8 argumentos
-- drop function if exists public.create_order_v3(uuid, uuid, text, text, jsonb, text, text, uuid, text, text);
-- drop function if exists public.create_order_secure(uuid, uuid, text, text, jsonb, text, text, text, text);
-- alter function public._create_order_secure_base(uuid, uuid, text, text, jsonb, text, text) rename to create_order_secure;
-- grant execute on function public.create_order_secure(uuid, uuid, text, text, jsonb, text, text) to anon, authenticated;
-- create or replace function public.create_order_v3(p_table_id uuid, p_store_id uuid, p_order_type text, p_customer_name text, p_items jsonb, p_added_by_role text, p_added_by_name text, p_client_request_id uuid)
-- returns jsonb language plpgsql security definer set search_path to 'public' as $f$
-- declare v_prev jsonb; v_res jsonb;
-- begin
--   if p_client_request_id is null then return create_order_secure(p_table_id, p_store_id, p_order_type, p_customer_name, p_items, p_added_by_role, p_added_by_name); end if;
--   perform pg_advisory_xact_lock(hashtextextended(p_client_request_id::text, 0));
--   select response into v_prev from order_requests where client_request_id = p_client_request_id and store_id = p_store_id;
--   if v_prev is not null then return v_prev || jsonb_build_object('duplicado', true); end if;
--   v_res := create_order_secure(p_table_id, p_store_id, p_order_type, p_customer_name, p_items, p_added_by_role, p_added_by_name);
--   if coalesce((v_res->>'success')::boolean, false) then
--     insert into order_requests (client_request_id, store_id, order_id, response) values (p_client_request_id, p_store_id, nullif(v_res->>'order_id', '')::uuid, v_res) on conflict (client_request_id) do nothing;
--   end if;
--   delete from order_requests where ctid in (select ctid from order_requests where created_at < now() - interval '14 days' limit 50);
--   return v_res;
-- end; $f$;
-- grant execute on function public.create_order_v3(uuid, uuid, text, text, jsonb, text, text, uuid) to anon, authenticated;
-- -- verify_store_staff_password_secure: reaplicar o corpo da migration 135/166 (sem a coluna `prova`); a tabela provas_lancador pode ficar.
-- -- cortesia: volta a v2 e reabre a antiga
-- drop function if exists public.close_table_orders_v2(uuid, text, jsonb, uuid, text);
-- alter function public._close_table_orders_v2_base(uuid, text, jsonb, uuid, text) rename to close_table_orders_v2;
-- grant execute on function public.close_table_orders_v2(uuid, text, jsonb, uuid, text) to anon, authenticated;
-- grant execute on function public.close_table_orders_secure(uuid, text, jsonb) to anon, authenticated;
-- -- turno de caixa
-- drop function if exists public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid, text);
-- alter function public._close_cash_shift_secure_base(uuid, numeric, jsonb, numeric, uuid) rename to close_cash_shift_secure;
-- grant execute on function public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid) to anon, authenticated;
-- drop function if exists public.open_cash_shift_secure(uuid, uuid, numeric, text, text);
-- alter function public._open_cash_shift_secure_base(uuid, uuid, numeric, text) rename to open_cash_shift_secure;
-- grant execute on function public.open_cash_shift_secure(uuid, uuid, numeric, text) to anon, authenticated;
-- -- taxa, cancelar item e trocar mesa: reaplicar os corpos de antes (toggle: update tables set service_fee_removed = p_removed where id = p_table_id;
-- --   cancel_order_item_v2 e move_table_v2: corpos da migration 159/161, sem a conferência de sessão)
-- drop function if exists public.toggle_service_fee_secure(uuid, boolean, text);
-- create function public.toggle_service_fee_secure(p_table_id uuid, p_removed boolean) returns void language plpgsql security definer set search_path to 'public' as $f$
-- begin update tables set service_fee_removed = p_removed where id = p_table_id; end $f$;
-- grant execute on function public.toggle_service_fee_secure(uuid, boolean) to anon, authenticated;
-- drop function if exists public.cancel_order_item_v2(uuid, uuid, text, text, text, text);
-- create function public.cancel_order_item_v2(p_item_id uuid, p_operator_user_id uuid, p_operator_name text default null, p_reason text default null, p_action text default 'cancelar_item')
-- returns jsonb language plpgsql security definer set search_path to 'public' as $f$
-- declare v_store uuid;
-- begin
--   select store_id into v_store from order_items where id = p_item_id;
--   if v_store is null then return jsonb_build_object('success', false, 'message', 'Item não encontrado.'); end if;
--   if p_action not in ('cancelar_item', 'cancelar_pedido') then p_action := 'cancelar_item'; end if;
--   if not operator_can_secure(v_store, p_operator_user_id, p_action) then return jsonb_build_object('success', false, 'message', 'Sem permissão: só o gerente (ou quem tem a permissão de trocas) cancela item ou pedido.'); end if;
--   perform cancel_order_item_secure(p_item_id, p_operator_user_id, p_operator_name, p_reason);
--   return jsonb_build_object('success', true);
-- end; $f$;
-- grant execute on function public.cancel_order_item_v2(uuid, uuid, text, text, text) to anon, authenticated;
-- drop function if exists public.move_table_v2(uuid, uuid, uuid, text);
-- create function public.move_table_v2(p_source_table_id uuid, p_target_table_id uuid, p_operator_user_id uuid)
-- returns jsonb language plpgsql security definer set search_path to 'public' as $f$
-- declare v_store uuid; v_store_t uuid;
-- begin
--   select store_id into v_store from tables where id = p_source_table_id;
--   select store_id into v_store_t from tables where id = p_target_table_id;
--   if v_store is null or v_store is distinct from v_store_t then return jsonb_build_object('success', false, 'message', 'Mesa inválida.'); end if;
--   if not operator_can_secure(v_store, p_operator_user_id, 'trocar_mesa') then return jsonb_build_object('success', false, 'message', 'Sem permissão: só o gerente (ou quem tem a permissão de trocas) troca de mesa.'); end if;
--   perform set_config('ntb.trocar_mesa_ok', '1', true);
--   return move_table_secure(p_source_table_id, p_target_table_id);
-- end; $f$;
-- grant execute on function public.move_table_v2(uuid, uuid, uuid) to anon, authenticated;
-- notify pgrst, 'reload schema';
-- commit;
