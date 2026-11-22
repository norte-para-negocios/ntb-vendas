-- 196: fecha no servidor o F-20 da lista final de falhas (ticket 28, robô robo:permissoes).
--
--  F-20  Sem login dava para: gravar a configuração da loja (inclui a matriz de permissões), criar gerente com senha escolhida,
--        trocar a senha de outra pessoa e promover garçom a gerente. Dois furos juntos:
--          1) a policy allow_all_anon de `stores` deixava a chave anônima ESCREVER direto na tabela (PATCH 200);
--          2) update_store_config_secure, create_store_team_member_secure, update_store_user_password_secure e
--             update_store_user_secure só conferiam a sessão quando seg_flags.exigir_sessao estava ligada (e ela segue desligada).
--
--  O que muda:
--    - `stores`: a policy allow_all_anon (ALL) sai; entra só leitura pública (o cardápio e o login leem a loja). INSERT/UPDATE/DELETE/
--      TRUNCATE da chave anônima e da authenticated são revogados. Quem escreve em `stores` agora são só as funções security definer
--      (update_store_config_secure, update_store_cover_secure, create/update/delete_store_secure da 191) e o servidor (service role).
--      O app só escrevia direto em `stores` como CAMINHO DE COMPATIBILIDADE (servidor sem a 191, erro PGRST202): nada muda na tela.
--    - As 4 funções passam a exigir sessão (token do login) SEMPRE, sem depender de exigir_sessao:
--        update_store_config_secure          dono, gerente, quem tem permissions.admin ou permissions.settings (a aba Configurações é
--                                            liberada por essa chave), Master e conta universal. Conta "Aberto" nunca.
--        create_store_team_member_secure     dono, gerente, permissions.admin, Master, universal. Só dono/Master/universal cria alguém com
--                                            o papel 'owner' (gerente não se promove a dono criando outro dono).
--        update_store_user_password_secure   idem; a própria pessoa troca a própria senha (tela de senha provisória).
--        update_store_user_secure            idem; a própria pessoa só troca a própria foto (como era). Só dono/Master/universal dá o papel
--                                            'owner'; só Master/universal muda a pessoa de loja (store_id).
--
-- ORDEM DE DEPLOY (produção, quando o Joaquim mandar): 1) app novo já está pronto para isto (as telas mandam o token desde a 182);
-- 2) esta migration. Sessão aberta ANTES da migration 182 (sem token) precisa sair e entrar de novo para salvar Configurações
-- e Equipe. App antigo que ainda escrevia direto em `stores` (versões anteriores à 191) perde essa escrita.
-- NÃO aplicada na produção. Cópia local: scripts/local/local.sh, banco ntb_vendas em 127.0.0.1:54430.
-- Plano de volta atrás: bloco comentado no fim deste arquivo.

begin;

-- ---------------------------------------------------------------------------------------------------------------------
-- Conferência estrita de gestão (ignora seg_flags). p_perm = chave de permissions que também vale (ex.: 'settings').
create or replace function public._sessao_gestao(p_token text, p_loja uuid, p_perm text default null) returns boolean
language plpgsql stable security definer set search_path to 'public' as $$
declare s sessoes_app%rowtype; u store_users%rowtype;
begin
  if p_token is null or p_loja is null then return false; end if;
  select * into s from sessoes_app where token = p_token and expira_em > now();
  if not found then return false; end if;
  if s.tipo in ('admin', 'universal') then return true; end if;
  select * into u from store_users where id = s.user_id and store_id = p_loja;
  if not found or u.role = 'open' then return false; end if;
  return u.role in ('owner', 'manager')
    or coalesce(u.permissions->>'admin', '') = 'true'
    or (p_perm is not null and coalesce(u.permissions->>p_perm, '') = 'true');
end $$;
revoke all on function public._sessao_gestao(text, uuid, text) from public, anon, authenticated;

-- Dono da loja, Master ou conta universal (quem pode dar o papel 'owner').
create or replace function public._sessao_dono(p_token text, p_loja uuid) returns boolean
language plpgsql stable security definer set search_path to 'public' as $$
declare s sessoes_app%rowtype;
begin
  if p_token is null or p_loja is null then return false; end if;
  select * into s from sessoes_app where token = p_token and expira_em > now();
  if not found then return false; end if;
  if s.tipo in ('admin', 'universal') then return true; end if;
  return exists (select 1 from store_users u where u.id = s.user_id and u.store_id = p_loja and u.role = 'owner');
end $$;
revoke all on function public._sessao_dono(text, uuid) from public, anon, authenticated;

-- Master ou conta universal (sessão que não é de uma loja).
create or replace function public._sessao_master(p_token text) returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from sessoes_app where token = p_token and expira_em > now() and tipo in ('admin', 'universal'));
$$;
revoke all on function public._sessao_master(text) from public, anon, authenticated;

-- Sobre a pessoa-alvo: gestão da loja dela, ou a própria pessoa (p_proprio).
create or replace function public._sessao_alvo_estrita(p_token text, p_alvo uuid, p_proprio boolean default false) returns boolean
language plpgsql stable security definer set search_path to 'public' as $$
declare v_loja uuid; v_user uuid;
begin
  if p_token is null or p_alvo is null then return false; end if;
  select store_id into v_loja from store_users where id = p_alvo;
  if not found then return false; end if;
  if p_proprio then
    select user_id into v_user from sessoes_app where token = p_token and expira_em > now() and tipo = 'loja';
    if v_user is not null and v_user = p_alvo then return true; end if;
  end if;
  return public._sessao_gestao(p_token, v_loja, null);
end $$;
revoke all on function public._sessao_alvo_estrita(text, uuid, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 1) `stores`: só leitura pública; escrita pelas funções security definer e pelo servidor.
drop policy if exists "allow_all_anon" on public.stores;
drop policy if exists "stores_leitura_publica" on public.stores;
create policy "stores_leitura_publica" on public.stores for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.stores from anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2) As 4 funções (mesmos corpos de antes; só muda a conferência de sessão).
create or replace function public.update_store_config_secure(p_store_id uuid, p_config jsonb, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
begin
  if not _sessao_gestao(p_token, p_store_id, 'settings') then return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.'); end if;
  if p_config is null or jsonb_typeof(p_config) <> 'object' then return jsonb_build_object('success', false, 'message', 'Configuração inválida.'); end if;
  update stores set config = p_config where id = p_store_id;
  if not found then return jsonb_build_object('success', false, 'message', 'Loja não encontrada.'); end if;
  return jsonb_build_object('success', true);
end $$;
grant execute on function public.update_store_config_secure(uuid, jsonb, text) to anon, authenticated;

create or replace function public.create_store_team_member_secure(p_store_id uuid, p_name text, p_email text, p_password text, p_role text, p_permissions jsonb, p_assigned_table_ids uuid[] default null, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_id uuid;
begin
  if not _sessao_gestao(p_token, p_store_id, null) then return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.'); end if;
  if p_role = 'owner' and not _sessao_dono(p_token, p_store_id) then
    return jsonb_build_object('success', false, 'message', 'Só o dono da loja pode criar outro dono.');
  end if;
  insert into store_users (store_id, name, email, password, role, permissions, must_change_password, assigned_table_ids)
  values (p_store_id, p_name, p_email, p_password, p_role, p_permissions, p_role <> 'waiter', p_assigned_table_ids)
  returning id into v_id;
  return jsonb_build_object('success', true, 'id', v_id);
exception when unique_violation then
  return jsonb_build_object('success', false, 'message', 'Este e-mail já está cadastrado nesta loja.');
end $$;
grant execute on function public.create_store_team_member_secure(uuid, text, text, text, text, jsonb, uuid[], text) to anon, authenticated;

create or replace function public.update_store_user_password_secure(p_user_id uuid, p_new_password text, p_token text default null)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not _sessao_alvo_estrita(p_token, p_user_id, true) then raise exception 'sessao_invalida'; end if;
  update store_users set password = p_new_password, must_change_password = false where id = p_user_id;
end $$;
grant execute on function public.update_store_user_password_secure(uuid, text, text) to anon, authenticated;

create or replace function public.update_store_user_secure(p_user_id uuid, p_updates jsonb, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_loja uuid; v_so_foto boolean;
begin
  select store_id into v_loja from store_users where id = p_user_id;
  v_so_foto := not exists (select 1 from jsonb_object_keys(p_updates) k where k <> 'photo_url');
  if not _sessao_alvo_estrita(p_token, p_user_id, v_so_foto) then
    return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.');
  end if;
  if p_updates->>'role' = 'owner' and not _sessao_dono(p_token, v_loja) then
    return jsonb_build_object('success', false, 'message', 'Só o dono da loja pode dar o papel de dono.');
  end if;
  if p_updates ? 'store_id' and (p_updates->>'store_id')::uuid is distinct from v_loja and not _sessao_master(p_token) then
    return jsonb_build_object('success', false, 'message', 'Só o Master muda a pessoa de loja.');
  end if;
  update store_users set
    name = coalesce(p_updates->>'name', name),
    email = coalesce(p_updates->>'email', email),
    store_id = coalesce((p_updates->>'store_id')::uuid, store_id),
    role = coalesce(p_updates->>'role', role),
    permissions = coalesce(p_updates->'permissions', permissions),
    password = coalesce(p_updates->>'password', password),
    photo_url = case when p_updates ? 'photo_url' then p_updates->>'photo_url' else photo_url end,
    assigned_table_ids = case
      when p_updates ? 'assigned_table_ids' then (
        case
          when p_updates->'assigned_table_ids' is null
            or jsonb_typeof(p_updates->'assigned_table_ids') = 'null'
            or jsonb_array_length(p_updates->'assigned_table_ids') = 0
          then null
          else (select array_agg(x::uuid) from jsonb_array_elements_text(p_updates->'assigned_table_ids') x)
        end
      )
      else assigned_table_ids
    end,
    must_change_password = case
      when p_updates ? 'password' then coalesce(p_updates->>'role', role) <> 'waiter'
      when p_updates ? 'must_change_password' then (p_updates->>'must_change_password')::boolean
      else must_change_password
    end
  where id = p_user_id;

  if not found then
    return jsonb_build_object('success', false, 'message', 'Usuário não encontrado.');
  end if;
  return jsonb_build_object('success', true);
exception when unique_violation then
  return jsonb_build_object('success', false, 'message', 'Este e-mail já está em uso.');
end $$;
grant execute on function public.update_store_user_secure(uuid, jsonb, text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;

-- =====================================================================================================================
-- PLANO DE VOLTA ATRÁS (rodar só se a 196 precisar sair; reabre o F-20):
--
-- begin;
-- drop policy if exists "stores_leitura_publica" on public.stores;
-- create policy "allow_all_anon" on public.stores for all to anon, authenticated using (true) with check (true);
-- grant insert, update, delete, truncate on public.stores to anon, authenticated;
-- create or replace function public.update_store_config_secure(p_store_id uuid, p_config jsonb, p_token text default null)
-- returns jsonb language plpgsql security definer set search_path to 'public' as $f$
-- begin
--   if not _sessao_equipe_ok(p_token, p_store_id, false) then return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.'); end if;
--   if p_config is null or jsonb_typeof(p_config) <> 'object' then return jsonb_build_object('success', false, 'message', 'Configuração inválida.'); end if;
--   update stores set config = p_config where id = p_store_id;
--   if not found then return jsonb_build_object('success', false, 'message', 'Loja não encontrada.'); end if;
--   return jsonb_build_object('success', true);
-- end $f$;
-- -- create_store_team_member_secure, update_store_user_password_secure e update_store_user_secure: reaplicar os trechos
-- -- "create or replace function" de 182_sessao_no_servidor.sql (conferência _sessao_ok). Mesmas assinaturas, sem drop.
-- notify pgrst, 'reload schema';
-- commit;
-- -- Funções de apoio (_sessao_gestao, _sessao_dono, _sessao_master, _sessao_alvo_estrita): podem ficar (sem acesso de anon) ou sair com drop function.
