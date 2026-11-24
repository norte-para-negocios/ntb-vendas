-- Volta atrás da 206: devolve _sessao_alvo_estrita ao corpo da 197 (gestão da loja mexe em qualquer pessoa, inclusive no dono).
-- Rodar só se a 206 precisar sair. Reabre o achado C4 da revisão do Vendas. Não altera nenhum dado.
begin;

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

notify pgrst, 'reload schema';
commit;
