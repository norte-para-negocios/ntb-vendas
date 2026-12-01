-- 206 (revisão do Vendas, achado C4): gerente não troca senha, e-mail, cargo nem permissões do dono (nem de outro gerente).
--
--  Antes (197): _sessao_alvo_estrita deixava qualquer gestão da loja (gerente, ou quem tem permissions.admin) mexer em QUALQUER pessoa da
--  loja. Um gerente podia trocar a senha do dono, entrar como dono, trocar o e-mail dele ou rebaixá-lo.
--
--  Agora: quando a pessoa-alvo é dono (owner) ou gerente (manager), só o dono da loja, o Master ou a conta universal mexem nela
--  (_sessao_dono). Gerente e quem só tem permissions.admin continuam gerindo caixa, garçom e as demais funções. A própria pessoa segue
--  trocando a própria senha (update_store_user_password_secure) e a própria foto.
--  Vale para update_store_user_password_secure e update_store_user_secure (as duas usam esta função; os corpos delas não mudam).
--
-- ORDEM DE DEPLOY (produção, quando o Joaquim mandar): só esta migration (nenhuma mudança de app). Depois dela, mexer em dono ou em outro
-- gerente (senha, e-mail, cargo, permissões) pede o login do dono.
-- NÃO aplicada na produção. Cópia local: scripts/local/local.sh, banco ntb_vendas em 127.0.0.1:54430.
-- Volta atrás: supabase/rollbacks/206_voltar.sql.
begin;

create or replace function public._sessao_alvo_estrita(p_token text, p_alvo uuid, p_proprio boolean default false) returns boolean
language plpgsql stable security definer set search_path to 'public' as $$
declare v_loja uuid; v_user uuid; v_papel text;
begin
  if p_token is null or p_alvo is null then return false; end if;
  select store_id, role into v_loja, v_papel from store_users where id = p_alvo;
  if not found then return false; end if;
  if p_proprio then
    select user_id into v_user from sessoes_app where token = p_token and expira_em > now() and tipo = 'loja';
    if v_user is not null and v_user = p_alvo then return true; end if;
  end if;
  -- dono e gerente (cargo igual ou acima do de quem gere) só pelo dono da loja, Master ou conta universal
  if v_papel in ('owner', 'manager') then return public._sessao_dono(p_token, v_loja); end if;
  return public._sessao_gestao(p_token, v_loja, null);
end $$;
revoke all on function public._sessao_alvo_estrita(text, uuid, boolean) from public, anon, authenticated;

notify pgrst, 'reload schema';
commit;
