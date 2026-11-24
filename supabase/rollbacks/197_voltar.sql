-- Volta atrás da 197: devolve a policy allow_all_anon e a escrita da chave anônima em `stores`, e devolve update_store_config_secure,
-- create_store_team_member_secure, update_store_user_password_secure e update_store_user_secure aos corpos de antes (182: conferência de sessão que
-- cede quando seg_flags.exigir_sessao está desligada). Apaga as funções de apoio da 197. Reabre F-20.
-- Os corpos abaixo são os que estavam no banco de produção (backup de 21/11/2026) antes da 197. Rodar só na ORDEM de supabase/rollbacks/ORDEM.md. Não altera dados.
begin;

drop policy if exists "stores_leitura_publica" on public.stores;
create policy "allow_all_anon" on public.stores for all to anon, authenticated using (true) with check (true);
grant insert, update, delete, truncate on public.stores to anon, authenticated;

CREATE OR REPLACE FUNCTION public.update_store_config_secure(p_store_id uuid, p_config jsonb, p_token text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not _sessao_equipe_ok(p_token, p_store_id, false) then return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.'); end if;
  if p_config is null or jsonb_typeof(p_config) <> 'object' then return jsonb_build_object('success', false, 'message', 'Configuração inválida.'); end if;
  update stores set config = p_config where id = p_store_id;
  if not found then return jsonb_build_object('success', false, 'message', 'Loja não encontrada.'); end if;
  return jsonb_build_object('success', true);
end $function$;
revoke all on function public.update_store_config_secure(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.update_store_config_secure(uuid, jsonb, text) to public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_store_team_member_secure(p_store_id uuid, p_name text, p_email text, p_password text, p_role text, p_permissions jsonb, p_assigned_table_ids uuid[] DEFAULT NULL::uuid[], p_token text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_id uuid;
begin
  if not _sessao_ok(p_token, p_store_id) then return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.'); end if;
  insert into store_users (store_id, name, email, password, role, permissions, must_change_password, assigned_table_ids)
  values (p_store_id, p_name, p_email, p_password, p_role, p_permissions, p_role <> 'waiter', p_assigned_table_ids)
  returning id into v_id;
  return jsonb_build_object('success', true, 'id', v_id);
exception when unique_violation then
  return jsonb_build_object('success', false, 'message', 'Este e-mail já está cadastrado nesta loja.');
end $function$;
revoke all on function public.create_store_team_member_secure(uuid, text, text, text, text, jsonb, uuid[], text) from public, anon, authenticated;
grant execute on function public.create_store_team_member_secure(uuid, text, text, text, text, jsonb, uuid[], text) to public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.update_store_user_password_secure(p_user_id uuid, p_new_password text, p_token text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not _sessao_ok(p_token, (select store_id from store_users where id = p_user_id), p_user_id, true) then raise exception 'sessao_invalida'; end if;
  update store_users set password = p_new_password, must_change_password = false where id = p_user_id;
end $function$;
revoke all on function public.update_store_user_password_secure(uuid, text, text) from public, anon, authenticated;
grant execute on function public.update_store_user_password_secure(uuid, text, text) to public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.update_store_user_secure(p_user_id uuid, p_updates jsonb, p_token text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not _sessao_ok(p_token, (select store_id from store_users where id = p_user_id), p_user_id,
       (select not exists (select 1 from jsonb_object_keys(p_updates) k where k <> 'photo_url'))) then
    return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.');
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
end;
$function$;
revoke all on function public.update_store_user_secure(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.update_store_user_secure(uuid, jsonb, text) to public, anon, authenticated;

-- funções de apoio da 197
drop function if exists public._sessao_alvo_estrita(text, uuid, boolean);
drop function if exists public._sessao_gestao(text, uuid, text);
drop function if exists public._sessao_dono(text, uuid);
drop function if exists public._sessao_master(text);

notify pgrst, 'reload schema';
commit;
