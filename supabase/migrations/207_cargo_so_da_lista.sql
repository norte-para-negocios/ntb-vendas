-- 207 (revisão do Vendas, achado A5): o cargo de uma pessoa da loja só pode ser um dos cargos reais.
--
--  Antes (197): create_store_team_member_secure e update_store_user_secure gravavam QUALQUER texto em `role` (um gerente com a sessão
--  certa podia criar "universal", "admin" ou um cargo com erro de digitação, e as funções de permissão tratam cargo desconhecido como
--  gente de confiança ou como ninguém, conforme o caso). _ator_dono (198) aceitava o cargo "universal" vindo de uma linha de store_users
--  como dono; a conta universal de verdade é outra tabela e chega como Master.
--
--  Agora:
--    - Cargos aceitos (os que a tela e os dados usam): owner, manager, cashier, waiter, cook, attendant, kitchen, bar, open.
--      (kitchen e bar são cargos antigos que ainda existem nos dados; cook e attendant são os da tela de Equipe.)
--    - create_store_team_member_secure recusa cargo vazio ou fora da lista; update_store_user_secure recusa troca para cargo fora da lista.
--    - _ator_dono vale só para o Master/conta universal (sessão) e para owner.
--    - CHECK `store_users_role_valido` na tabela: só entra se TODAS as linhas de hoje já cumprem (senão a migration avisa e deixa sem o
--      CHECK, para nunca travar a edição de uma pessoa antiga). Conferido na cópia local: waiter, cashier, kitchen, owner, manager, bar.
--
-- ORDEM DE DEPLOY (produção, quando o Joaquim mandar): só esta migration (nenhuma mudança de app). Antes, rodar:
--   select role, count(*) from store_users group by 1;   -- se aparecer cargo fora da lista, o CHECK não é criado e a migration avisa.
-- NÃO aplicada na produção. Cópia local: scripts/local/local.sh, banco ntb_vendas em 127.0.0.1:54430.
-- Volta atrás: supabase/rollbacks/207_voltar.sql.
begin;

create or replace function public._cargo_valido(p_role text) returns boolean
language sql immutable as $$ select coalesce(p_role, '') in ('owner', 'manager', 'cashier', 'waiter', 'cook', 'attendant', 'kitchen', 'bar', 'open') $$;
revoke all on function public._cargo_valido(text) from public, anon, authenticated;

create or replace function public._ator_dono(p_ator jsonb) returns boolean
language sql immutable as $$ select _ator_master(p_ator) or p_ator->>'role' = 'owner' $$;
revoke all on function public._ator_dono(jsonb) from public, anon, authenticated;

create or replace function public.create_store_team_member_secure(p_store_id uuid, p_name text, p_email text, p_password text, p_role text, p_permissions jsonb, p_assigned_table_ids uuid[] default null, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_id uuid;
begin
  if not _sessao_gestao(p_token, p_store_id, null) then return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.'); end if;
  if not _cargo_valido(p_role) then return jsonb_build_object('success', false, 'message', 'Função inválida.'); end if;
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

create or replace function public.update_store_user_secure(p_user_id uuid, p_updates jsonb, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare v_loja uuid; v_so_foto boolean;
begin
  select store_id into v_loja from store_users where id = p_user_id;
  v_so_foto := not exists (select 1 from jsonb_object_keys(p_updates) k where k <> 'photo_url');
  if not _sessao_alvo_estrita(p_token, p_user_id, v_so_foto) then
    return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.');
  end if;
  if p_updates ? 'role' and p_updates->>'role' is not null and not _cargo_valido(p_updates->>'role') then
    return jsonb_build_object('success', false, 'message', 'Função inválida.');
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

-- CHECK na tabela: só se todas as linhas de hoje já cumprem.
do $mig$
begin
  alter table public.store_users drop constraint if exists store_users_role_valido;
  if exists (select 1 from public.store_users where not public._cargo_valido(role)) then
    raise warning '207: há pessoas com cargo fora da lista em store_users; o CHECK store_users_role_valido NÃO foi criado. Corrija os cargos e crie o CHECK depois.';
  else
    alter table public.store_users add constraint store_users_role_valido check (role in ('owner', 'manager', 'cashier', 'waiter', 'cook', 'attendant', 'kitchen', 'bar', 'open'));
  end if;
end $mig$;

notify pgrst, 'reload schema';
commit;
