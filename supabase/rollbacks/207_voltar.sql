-- Volta atrás da 207: devolve create_store_team_member_secure, update_store_user_secure e _ator_dono aos corpos da 197/198 (cargo sem validação,
-- "universal" de loja vale como dono) e tira o CHECK de cargo. Rodar só se a 207 precisar sair. Reabre o achado A5 da revisão do Vendas. Não altera dados.
begin;

alter table public.store_users drop constraint if exists store_users_role_valido;

create or replace function public._ator_dono(p_ator jsonb) returns boolean
language sql immutable as $$ select _ator_master(p_ator) or p_ator->>'role' in ('owner', 'universal') $$;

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

drop function if exists public._cargo_valido(text);

notify pgrst, 'reload schema';
commit;
