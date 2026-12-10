-- 213: chave por loja para travas novas de segurança (ticket 10 do portão de compatibilidade) e a 198 REFEITA lendo essa chave.
--
--  REGRA Nº 1 (CLAUDE.md): nada novo pode afetar a operação das lojas. A 198 de 01/12 derrubou o lançar pedido, o caixa e a taxa
--  porque a trava entrou ligada para todo mundo antes de os apps novos chegarem. Aqui a mesma proteção entra DESLIGADA.
--
--  A chave: public.travas_loja (loja, trava, ligada). Sem linha, ou com ligada = false, a trava está DESLIGADA. A trava de hoje é
--  `exigir_app_novo` (a prova de quem chama da 198: token de sessão e prova da senha do modo Aberto).
--
--  Chave DESLIGADA (o estado de TODAS as lojas depois desta migration): toda função abaixo repassa a chamada, sem mudar nada, para o
--  corpo que está na produção hoje (guardado como `_<nome>_base`). Responde igual para QUALQUER versão de app, com ou sem token, com ou
--  sem prova. O app novo pode mandar p_token e p_prova; com a chave desligada o servidor ignora os dois.
--  Chave LIGADA numa loja: SÓ essa loja passa a exigir a prova de quem chama (as regras da 198, linha por linha):
--    - F-17 taxa de serviço (toggle_service_fee_secure): sessão da loja.
--    - F-15 cancelar item (cancel_order_item_v2) e trocar de mesa (move_table_v2): sessão + permissão da matriz; o uuid do operador tem de ser o dono do token.
--    - F-17/F-18 abrir e fechar turno de caixa (open/close_cash_shift_secure): sessão; abrir só com a aba Caixa e no próprio nome; fechar só o dono do turno, gerente, dono, Master.
--    - F-18 cortesia (close_table_orders_v2, pagamento COURTESY): sessão de quem recebe pagamento.
--    - close_table_orders_secure (antiga, sem conferência nenhuma): recusada à chave anônima/autenticada (a 198 revogava o grant; aqui a chave é por loja).
--    - F-21 pedido de garçom no nome de uma pessoa da equipe (create_order_secure/create_order_v3): sessão dela ou a prova da senha (modo Aberto).
--  Desligar a chave volta tudo ao normal na hora, sem migration de volta.
--
--  Ligar e desligar: public.definir_trava_loja(loja, trava, ligada, token). Só com sessão Master (tipo admin) ou conectado direto ao banco
--  como supabase_admin/postgres. NUNCA acessível à chave anônima nem à autenticada (só service_role). Cada mudança fica em travas_loja_historico.
--  Roteiro para ligar numa loja real: docs/portao/ligar-chave-loja.md (só com OK do Joaquim, loja fechada, todos os aparelhos no app novo).
--
--  Por dentro (mesma técnica da 198, mas com a chave): a função de hoje vira `_<nome>_base` (corpo intacto, sem acesso da chave anônima) e
--  o nome público passa a ser um invólucro que lê a chave. Quem tinha 2 assinaturas (a de hoje e a nova com p_token) fica só com a nova,
--  que aceita a chamada antiga pelos argumentos com valor padrão.
--  ATENÇÃO, de propósito: o corpo de hoje de close_cash_shift_secure vira `_close_cash_shift_secure_213` (e NÃO `_close_cash_shift_secure_base`, o nome que a 198 usava).
--  close_cash_shift_v2 (205) chama `_close_cash_shift_secure_base`, que não existe na produção desde que a 198 foi desfeita (fechar caixa pelo web
--  falha hoje). Se esta migration batizasse o corpo de hoje como `_close_cash_shift_secure_base`, consertaria o fechamento, mas MUDARIA o que o app
--  responde (o portão acusa), e esta migration não pode mudar nada com a chave desligada. O conserto do fechamento é uma entrega à parte
--  (plano do portão, passo 1). O portão de funções reprova só o que for NOVO: esse defeito já existe antes da 213 e fica como aviso.
--
--  NÃO aplicada na produção. Cópia local: scripts/local/local.sh, banco ntb_vendas em 127.0.0.1:54430.
--  Volta atrás: supabase/rollbacks/213_voltar.sql (devolve cada função ao corpo de hoje e apaga a chave e o histórico).
--  Não use junto com a 198_seguranca_prova_de_quem_chama.sql (a 198 original liga a trava para todas as lojas): esta a substitui.
begin;

-- Trava de segurança desta migration: precisa do estado de hoje da produção (198 desfeita, ajudantes da sessão no banco).
do $$
begin
  if to_regprocedure('public._create_order_secure_base(uuid,uuid,text,text,jsonb,text,text)') is not null then
    raise exception '213: a 198 original está aplicada neste banco (existe _create_order_secure_base). Volte a 198 (supabase/rollbacks/198_voltar.sql) antes.';
  end if;
  if to_regprocedure('public._sessao_ator(text,uuid)') is null or to_regprocedure('public._ator_caixa(jsonb)') is null
     or to_regprocedure('public._ator_cortesia(jsonb,uuid)') is null or to_regprocedure('public._ator_pode(jsonb,uuid,text)') is null
     or to_regprocedure('public._ator_ok(jsonb)') is null or to_regprocedure('public._ator_master(jsonb)') is null
     or to_regprocedure('public._ator_dono(jsonb)') is null then
    raise exception '213: faltam os ajudantes _sessao_ator/_ator_* (estado de hoje da produção).';
  end if;
  if to_regprocedure('public.create_order_secure(uuid,uuid,text,text,jsonb,text,text)') is null
     or to_regprocedure('public.create_order_v3(uuid,uuid,text,text,jsonb,text,text,uuid)') is null
     or to_regprocedure('public.open_cash_shift_secure(uuid,uuid,numeric,text)') is null
     or to_regprocedure('public.close_cash_shift_secure(uuid,numeric,jsonb,numeric,uuid)') is null
     or to_regprocedure('public.close_table_orders_v2(uuid,text,jsonb,uuid,text)') is null
     or to_regprocedure('public.close_table_orders_secure(uuid,text,jsonb)') is null
     or to_regprocedure('public.toggle_service_fee_secure(uuid,boolean)') is null
     or to_regprocedure('public.cancel_order_item_v2(uuid,uuid,text,text,text)') is null
     or to_regprocedure('public.move_table_v2(uuid,uuid,uuid)') is null then
    raise exception '213: as funções de hoje da produção não estão com as assinaturas esperadas.';
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- A chave por loja. Sem linha = desligada. Nenhum acesso da chave anônima ou autenticada (só as funções abaixo mexem).
create table if not exists public.travas_loja (
  store_id uuid not null references public.stores(id) on delete cascade,
  trava text not null check (trava in ('exigir_app_novo')),
  ligada boolean not null default false,
  alterado_em timestamptz not null default now(),
  alterado_por text,
  primary key (store_id, trava)
);
alter table public.travas_loja enable row level security;
revoke all on table public.travas_loja from public, anon, authenticated;

-- Todas as lojas que existem hoje entram com a chave DESLIGADA (o mesmo que não ter linha; a linha deixa a conferência visível).
insert into public.travas_loja (store_id, trava, ligada, alterado_por)
select id, 'exigir_app_novo', false, 'migration 213' from public.stores
on conflict (store_id, trava) do nothing;

-- Quem mexeu, quando e de quê para quê (vale para qualquer caminho: a função, o psql direto).
create table if not exists public.travas_loja_historico (
  id bigserial primary key,
  store_id uuid not null,
  trava text not null,
  ligada_antes boolean,
  ligada_depois boolean not null,
  por text,
  em timestamptz not null default now()
);
alter table public.travas_loja_historico enable row level security;
revoke all on table public.travas_loja_historico from public, anon, authenticated;
revoke all on sequence public.travas_loja_historico_id_seq from public, anon, authenticated;
-- A chave de serviço (service_role, o papel da API com poderes totais) só LÊ as duas tabelas: escrever é só pelo definir_trava_loja (que confere
-- o Master) ou conectado direto ao banco. O histórico é só de inserção feita pelo gatilho (security definer), então o sequence também fecha.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    revoke insert, update, delete, truncate on table public.travas_loja from service_role;
    revoke insert, update, delete, truncate on table public.travas_loja_historico from service_role;
    revoke all on sequence public.travas_loja_historico_id_seq from service_role;
  end if;
end $$;

create or replace function public._travas_loja_registrar() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  if tg_op = 'DELETE' then
    -- apagar a linha de uma trava (inclusive por cascata ao apagar a loja) conta como DESLIGAR e fica registrado
    insert into travas_loja_historico (store_id, trava, ligada_antes, ligada_depois, por)
    values (old.store_id, old.trava, old.ligada, false,
            coalesce(nullif(current_setting('ntb.trava_quem', true), ''), 'banco:' || session_user) || ' (linha apagada)');
    return old;
  end if;
  if tg_op = 'INSERT' or new.ligada is distinct from old.ligada then
    insert into travas_loja_historico (store_id, trava, ligada_antes, ligada_depois, por)
    values (new.store_id, new.trava, case when tg_op = 'UPDATE' then old.ligada end, new.ligada,
            coalesce(nullif(current_setting('ntb.trava_quem', true), ''), 'banco:' || session_user));
  end if;
  return new;
end $$;
revoke all on function public._travas_loja_registrar() from public, anon, authenticated;
drop trigger if exists trg_travas_loja_registrar on public.travas_loja;
create trigger trg_travas_loja_registrar after insert or update or delete on public.travas_loja
  for each row execute function public._travas_loja_registrar();

-- O histórico só recebe linhas novas: não se corrige nem se apaga (o drop table do plano de volta continua funcionando).
create or replace function public._travas_loja_historico_imutavel() returns trigger
language plpgsql set search_path to 'public' as $$
begin
  raise exception 'travas_loja_historico é imutável: só aceita linhas novas.' using errcode = '42501';
end $$;
revoke all on function public._travas_loja_historico_imutavel() from public, anon, authenticated;
drop trigger if exists trg_travas_loja_historico_imutavel on public.travas_loja_historico;
create trigger trg_travas_loja_historico_imutavel before update or delete on public.travas_loja_historico
  for each row execute function public._travas_loja_historico_imutavel();
drop trigger if exists trg_travas_loja_historico_sem_truncate on public.travas_loja_historico;
create trigger trg_travas_loja_historico_sem_truncate before truncate on public.travas_loja_historico
  for each statement execute function public._travas_loja_historico_imutavel();

-- A chave de uma loja. Sem linha, loja nula ou trava desconhecida = DESLIGADA.
create or replace function public._trava_ligada(p_loja uuid, p_trava text default 'exigir_app_novo') returns boolean
language sql stable security definer set search_path to 'public' as $$
  select coalesce((select ligada from travas_loja where store_id = p_loja and trava = p_trava), false)
$$;
revoke all on function public._trava_ligada(uuid, text) from public, anon, authenticated;

-- Ligar e desligar. Sessão Master (tipo admin) ou conexão direta como supabase_admin/postgres. Nunca a chave anônima.
create or replace function public.definir_trava_loja(p_loja uuid, p_trava text, p_ligada boolean, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare s sessoes_app%rowtype; v_quem text; v_antes boolean;
begin
  if p_token is not null then select * into s from sessoes_app where token = p_token and expira_em > now(); end if;
  if s.token is not null and s.tipo = 'admin' then
    v_quem := 'master:' || s.user_id::text;
  elsif session_user in ('supabase_admin', 'postgres') then
    v_quem := 'banco:' || session_user;
  else
    raise exception 'Só o login Master (Norte) liga ou desliga a trava de uma loja.' using errcode = '42501';
  end if;
  if p_trava is null or p_trava not in ('exigir_app_novo') then
    return jsonb_build_object('success', false, 'message', 'Trava desconhecida.');
  end if;
  if p_ligada is null or not exists (select 1 from stores where id = p_loja) then
    return jsonb_build_object('success', false, 'message', 'Loja ou valor inválido.');
  end if;
  select ligada into v_antes from travas_loja where store_id = p_loja and trava = p_trava;
  perform set_config('ntb.trava_quem', v_quem, true);
  insert into travas_loja (store_id, trava, ligada, alterado_em, alterado_por) values (p_loja, p_trava, p_ligada, now(), v_quem)
  on conflict (store_id, trava) do update set ligada = excluded.ligada, alterado_em = now(), alterado_por = excluded.alterado_por;
  return jsonb_build_object('success', true, 'loja', p_loja, 'trava', p_trava, 'ligada', p_ligada, 'antes', coalesce(v_antes, false));
end $$;
revoke all on function public.definir_trava_loja(uuid, text, boolean, text) from public, anon, authenticated;
-- norte_admin_svc: papel de login da conexão do MCP "norte-admin" (a IA do dono; repositório norte-admin, sql/002_leitor.sql cria o papel só de
-- leitura que ele assume). O EXECUTE abaixo existe para o painel Master do dono poder ligar/desligar a chave pelo norte-admin no futuro. Ele NÃO
-- dá poder sozinho: a função recusa quem não traz um token de sessão Master (tipo admin) e quem não é supabase_admin/postgres (session_user).
-- Hoje nada no norte-admin chama definir_trava_loja (conferido em 08/12/2026). Mantido de propósito, só quando o papel existe; remover é
-- decisão do Joaquim junto com o norte-admin (a volta atrás da 213 dropa a função, então o grant some junto).
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'norte_admin_svc') then
    grant execute on function public.definir_trava_loja(uuid, text, boolean, text) to norte_admin_svc;
  end if;
end $$;

-- Tabela das provas da senha do modo Aberto (a de hoje já existe; só garante).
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
-- F-17: taxa de serviço.
alter function public.toggle_service_fee_secure(uuid, boolean) rename to _toggle_service_fee_secure_base;
revoke all on function public._toggle_service_fee_secure_base(uuid, boolean) from public, anon, authenticated;
create or replace function public.toggle_service_fee_secure(p_table_id uuid, p_removed boolean, p_token text default null)
returns void language plpgsql security definer set search_path to 'public' as $$
declare v_loja uuid;
begin
  select store_id into v_loja from tables where id = p_table_id;
  if v_loja is null or not _trava_ligada(v_loja) then
    perform _toggle_service_fee_secure_base(p_table_id, p_removed);
    return;
  end if;
  if not _ator_ok(_sessao_ator(p_token, v_loja)) then raise exception 'Sessão vencida. Saia e entre de novo.'; end if;
  update tables set service_fee_removed = p_removed where id = p_table_id;
end $$;
revoke all on function public.toggle_service_fee_secure(uuid, boolean, text) from public;
grant execute on function public.toggle_service_fee_secure(uuid, boolean, text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- F-15: cancelar item e trocar de mesa por uuid.
alter function public.cancel_order_item_v2(uuid, uuid, text, text, text) rename to _cancel_order_item_v2_base;
revoke all on function public._cancel_order_item_v2_base(uuid, uuid, text, text, text) from public, anon, authenticated;
create or replace function public.cancel_order_item_v2(p_item_id uuid, p_operator_user_id uuid, p_operator_name text default null, p_reason text default null, p_action text default 'cancelar_item', p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_store uuid; a jsonb; v_user uuid; v_nome text;
begin
  select store_id into v_store from order_items where id = p_item_id;
  if v_store is null or not _trava_ligada(v_store) then
    return _cancel_order_item_v2_base(p_item_id, p_operator_user_id, p_operator_name, p_reason, p_action);
  end if;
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

alter function public.move_table_v2(uuid, uuid, uuid) rename to _move_table_v2_base;
revoke all on function public._move_table_v2_base(uuid, uuid, uuid) from public, anon, authenticated;
create or replace function public.move_table_v2(p_source_table_id uuid, p_target_table_id uuid, p_operator_user_id uuid, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_store uuid; v_store_t uuid; a jsonb;
begin
  select store_id into v_store from tables where id = p_source_table_id;
  select store_id into v_store_t from tables where id = p_target_table_id;
  if v_store is null or v_store is distinct from v_store_t or not _trava_ligada(v_store) then
    return _move_table_v2_base(p_source_table_id, p_target_table_id, p_operator_user_id);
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
-- F-17/F-18: turno de caixa.
alter function public.open_cash_shift_secure(uuid, uuid, numeric, text) rename to _open_cash_shift_secure_base;
revoke all on function public._open_cash_shift_secure_base(uuid, uuid, numeric, text) from public, anon, authenticated;
create or replace function public.open_cash_shift_secure(p_store_id uuid, p_operator_user_id uuid, p_opening_float numeric, p_notes text default null, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare a jsonb;
begin
  if not _trava_ligada(p_store_id) then
    return _open_cash_shift_secure_base(p_store_id, p_operator_user_id, p_opening_float, p_notes);
  end if;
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

alter function public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid) rename to _close_cash_shift_secure_213;
revoke all on function public._close_cash_shift_secure_213(uuid, numeric, jsonb, numeric, uuid) from public, anon, authenticated;
create or replace function public.close_cash_shift_secure(p_shift_id uuid, p_closing_counted_cash numeric, p_closing_cash_breakdown jsonb default null, p_max_tolerance numeric default null, p_approved_by_user_id uuid default null, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare sh cash_shifts%rowtype; a jsonb;
begin
  select * into sh from cash_shifts where id = p_shift_id;
  if not found or not _trava_ligada(sh.store_id) then
    return _close_cash_shift_secure_213(p_shift_id, p_closing_counted_cash, p_closing_cash_breakdown, p_max_tolerance, p_approved_by_user_id);
  end if;
  a := _sessao_ator(p_token, sh.store_id);
  if not _ator_ok(a) then return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.'); end if;
  -- o dono do turno, ou gerente/dono/Master/universal
  if not (_ator_dono(a) or a->>'role' = 'manager' or (sh.operator_user_id is not null and sh.operator_user_id = (a->>'user_id')::uuid)) then
    return jsonb_build_object('success', false, 'message', 'Sem permissão: só quem abriu o turno, o gerente ou o dono fecha o caixa.');
  end if;
  return _close_cash_shift_secure_213(p_shift_id, p_closing_counted_cash, p_closing_cash_breakdown, p_max_tolerance, p_approved_by_user_id);
end $$;
revoke all on function public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid, text) from public;
grant execute on function public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid, text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- F-17/F-18: cortesia. A v2 confere a sessão quando o pagamento é COURTESY e a chave da loja está ligada.
alter function public.close_table_orders_v2(uuid, text, jsonb, uuid, text) rename to _close_table_orders_v2_base;
revoke all on function public._close_table_orders_v2_base(uuid, text, jsonb, uuid, text) from public, anon, authenticated;
create or replace function public.close_table_orders_v2(p_table_id uuid, p_payment_method text default null, p_payment_details jsonb default null, p_operator_user_id uuid default null, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_store uuid; a jsonb; v_cortesia boolean;
begin
  select store_id into v_store from tables where id = p_table_id;
  if found and _trava_ligada(v_store) then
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

-- A antiga (sem conferência nenhuma). A 198 tirava o grant da chave anônima; aqui a chave é por loja: com a chave ligada, quem chega
-- pela API (papel anon/authenticated) é recusado com o mesmo erro de permissão; com a chave desligada, o grant de hoje segue valendo.
alter function public.close_table_orders_secure(uuid, text, jsonb) rename to _close_table_orders_secure_base;
revoke all on function public._close_table_orders_secure_base(uuid, text, jsonb) from public, anon, authenticated;
create or replace function public.close_table_orders_secure(p_table_id uuid, p_payment_method text default null, p_payment_details jsonb default null)
returns void language plpgsql security definer set search_path to 'public' as $$
declare v_store uuid;
begin
  select store_id into v_store from tables where id = p_table_id;
  if v_store is not null and _trava_ligada(v_store) and coalesce(current_setting('role', true), '') in ('anon', 'authenticated') then
    raise exception 'permission denied for function close_table_orders_secure' using errcode = '42501';
  end if;
  perform _close_table_orders_secure_base(p_table_id, p_payment_method, p_payment_details);
end $$;
revoke all on function public.close_table_orders_secure(uuid, text, jsonb) from public;
grant execute on function public.close_table_orders_secure(uuid, text, jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- F-21: lançar pedido. A de hoje vira _base; a nova confere quem lança (nome de gente da equipe) SÓ quando a chave da loja está ligada.
-- (verify_store_staff_password_secure já devolve `prova` na produção; não muda.)
alter function public.create_order_secure(uuid, uuid, text, text, jsonb, text, text) rename to _create_order_secure_base;
revoke all on function public._create_order_secure_base(uuid, uuid, text, text, jsonb, text, text) from public, anon, authenticated;
create or replace function public.create_order_secure(p_table_id uuid, p_store_id uuid, p_order_type text, p_customer_name text, p_items jsonb, p_added_by_role text default 'cliente', p_added_by_name text default null, p_token text default null, p_prova text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_nome text; a jsonb; v_ok boolean := false;
begin
  v_nome := lower(btrim(coalesce(p_added_by_name, '')));
  if p_added_by_role = 'garcom' and v_nome <> '' and _trava_ligada(p_store_id)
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

-- create_order_v3 (reenvio sem duplicar). A de hoje fica como _base (volta atrás). Com a chave DESLIGADA a nova só repassa a chamada ao corpo de hoje
-- (_create_order_v3_base, que por dentro chama a create_order_secure de cima com p_token e p_prova nulos = o de hoje), sem recopiar o corpo: responde
-- igual a hoje para qualquer app. Só com a chave LIGADA ela segue o corpo abaixo, que repassa p_token/p_prova à create_order_secure.
alter function public.create_order_v3(uuid, uuid, text, text, jsonb, text, text, uuid) rename to _create_order_v3_base;
revoke all on function public._create_order_v3_base(uuid, uuid, text, text, jsonb, text, text, uuid) from public, anon, authenticated;
create or replace function public.create_order_v3(p_table_id uuid, p_store_id uuid, p_order_type text, p_customer_name text, p_items jsonb, p_added_by_role text, p_added_by_name text, p_client_request_id uuid, p_token text default null, p_prova text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_prev jsonb;
  v_res jsonb;
begin
  if not _trava_ligada(p_store_id) then
    return _create_order_v3_base(p_table_id, p_store_id, p_order_type, p_customer_name, p_items, p_added_by_role, p_added_by_name, p_client_request_id);
  end if;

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

-- ---------------------------------------------------------------------------------------------------------------------
-- EXECUTE explícito para a chave de serviço nos 9 invólucros novos. Hoje o service_role já recebe EXECUTE pelo privilégio padrão do esquema
-- public (o mesmo que as versões de hoje tinham); deixar escrito faz a 213 não depender desse padrão. NÃO amplia nada para a chave anônima ou
-- a autenticada (o service_role é outro papel, e as duas continuam com exatamente os grants acima).
do $$
declare f text;
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    foreach f in array array[
      'public.toggle_service_fee_secure(uuid, boolean, text)',
      'public.cancel_order_item_v2(uuid, uuid, text, text, text, text)',
      'public.move_table_v2(uuid, uuid, uuid, text)',
      'public.open_cash_shift_secure(uuid, uuid, numeric, text, text)',
      'public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid, text)',
      'public.close_table_orders_v2(uuid, text, jsonb, uuid, text)',
      'public.close_table_orders_secure(uuid, text, jsonb)',
      'public.create_order_secure(uuid, uuid, text, text, jsonb, text, text, text, text)',
      'public.create_order_v3(uuid, uuid, text, text, jsonb, text, text, uuid, text, text)'
    ] loop
      execute format('grant execute on function %s to service_role', f);
    end loop;
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
