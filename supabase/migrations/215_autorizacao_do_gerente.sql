-- 215: autorização do gerente na hora (desconto e cortesia liberados por gerente/dono), 15/12/2026.
-- SÓ ADITIVO: cria uma tabela e uma função nova. Nenhuma função, assinatura, grant ou coluna existente muda; o app que está
-- na loja continua fechando conta e dando cortesia como hoje (a trava "só gerente" é do app novo; trava no servidor é outro passo).
--
-- autorizar_gerente_secure confere e-mail (ou nome) + senha de uma pessoa da MESMA loja, com o mesmo critério de senha, de
-- tentativas e de bloqueio do authenticate_store_user_secure (corpo de 182/179: 5 erros = 5 minutos bloqueado, contador em
-- store_users.login_attempts / login_locked_until). Só vale para owner, manager ou permissions.admin = true (nunca 'open').
-- Grava quem liberou em autorizacoes_gerente e devolve o id, que o pedido guarda em payment_details.
-- Senha errada, e-mail inexistente e pessoa sem cargo de gerente respondem a MESMA mensagem (não revela se o e-mail existe).
-- p_token (sessão de quem está no caixa) é opcional: se vier e for válido, grava quem pediu a liberação; sem ele a liberação
-- continua valendo (app sem token / sem sessão no servidor).
begin;

create table if not exists public.autorizacoes_gerente (
  id uuid primary key default gen_random_uuid(),
  store_id uuid not null references public.stores(id) on delete cascade,
  gerente_id uuid not null,
  gerente_nome text not null,
  acao text not null check (acao in ('DESCONTO', 'CORTESIA')),
  valor numeric(12,2),
  motivo text,
  solicitante_id uuid,              -- quem estava no caixa (pela sessão), se o token veio e valia
  order_id uuid,                    -- preenchido depois, quando a conta fecha
  conta_ref text,                   -- mesa/comanda, se o app informar depois
  criado_em timestamptz not null default now(),
  usado_em timestamptz
);
create index if not exists autorizacoes_gerente_loja_data on public.autorizacoes_gerente (store_id, criado_em desc);
alter table public.autorizacoes_gerente enable row level security;
-- sem política: só as funções security definer mexem.
revoke all on table public.autorizacoes_gerente from public, anon, authenticated;

create or replace function public.autorizar_gerente_secure(
  p_store_id uuid, p_email text, p_password text, p_acao text,
  p_valor numeric default null, p_motivo text default null, p_token text default null)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_msg constant text := 'E-mail ou senha incorretos, ou a pessoa não é gerente.';
  v_email text := lower(regexp_replace(btrim(coalesce(p_email, '')), '\s+', ' ', 'g'));
  v_acao text := upper(btrim(coalesce(p_acao, '')));
  v_cand int;
  v_livres int;
  v_ok uuid[];
  v_user store_users%rowtype;
  v_sol uuid;
  v_id uuid;
begin
  if p_store_id is null or v_acao not in ('DESCONTO', 'CORTESIA') then
    return jsonb_build_object('success', false, 'message', 'Pedido de liberação inválido.');
  end if;
  if v_email = '' or coalesce(p_password, '') = '' then
    return jsonb_build_object('success', false, 'message', v_msg);
  end if;
  if p_valor is not null and p_valor < 0 then
    return jsonb_build_object('success', false, 'message', 'Pedido de liberação inválido.');
  end if;

  -- trava as linhas candidatas (mesmo "for update" do login), só da loja pedida
  perform 1 from store_users
   where store_id = p_store_id and role <> 'open'
     and (lower(btrim(email)) = v_email or lower(regexp_replace(btrim(name), '\s+', ' ', 'g')) = v_email)
   for update;
  get diagnostics v_cand = row_count;
  if v_cand = 0 then
    return jsonb_build_object('success', false, 'message', v_msg);
  end if;

  select count(*) into v_livres from store_users
   where store_id = p_store_id and role <> 'open'
     and (lower(btrim(email)) = v_email or lower(regexp_replace(btrim(name), '\s+', ' ', 'g')) = v_email)
     and (login_locked_until is null or login_locked_until <= now());
  if v_livres = 0 then
    return jsonb_build_object('success', false, 'locked', true, 'message', 'Muitas tentativas. Aguarde alguns minutos e tente de novo.');
  end if;

  -- linhas cuja senha confere, não bloqueadas, de loja ativa
  select array_agg(u.id order by u.created_at) into v_ok
    from store_users u join stores s on s.id = u.store_id
   where u.store_id = p_store_id and u.role <> 'open'
     and (lower(btrim(u.email)) = v_email or lower(regexp_replace(btrim(u.name), '\s+', ' ', 'g')) = v_email)
     and (u.login_locked_until is null or u.login_locked_until <= now())
     and u.password = p_password
     and coalesce(s.is_active, true);

  if v_ok is null then
    -- senha errada (ou loja inativa): conta tentativa, como o login
    update store_users set
      login_attempts = login_attempts + 1,
      login_locked_until = case when login_attempts + 1 >= 5 then now() + interval '5 minutes' else login_locked_until end
    where store_id = p_store_id and role <> 'open'
      and (lower(btrim(email)) = v_email or lower(regexp_replace(btrim(name), '\s+', ' ', 'g')) = v_email)
      and (login_locked_until is null or login_locked_until <= now());
    return jsonb_build_object('success', false, 'message', v_msg);
  end if;

  -- senha certa: zera o contador e vê se tem cargo de gerente
  update store_users set login_attempts = 0, login_locked_until = null where id = any(v_ok);

  select * into v_user from store_users
   where id = any(v_ok) and (role in ('owner', 'manager') or coalesce(permissions->>'admin', '') = 'true')
   order by (role = 'owner') desc, created_at limit 1;
  if not found then
    return jsonb_build_object('success', false, 'message', v_msg);
  end if;

  v_sol := _usuario_da_sessao(p_token);
  if v_sol is not null and not exists (select 1 from store_users where id = v_sol and store_id = p_store_id) then
    v_sol := null;
  end if;

  insert into autorizacoes_gerente (store_id, gerente_id, gerente_nome, acao, valor, motivo, solicitante_id)
  values (p_store_id, v_user.id, v_user.name, v_acao, p_valor, nullif(left(btrim(coalesce(p_motivo, '')), 200), ''), v_sol)
  returning id into v_id;

  return jsonb_build_object('success', true, 'autorizacao_id', v_id, 'gerente_id', v_user.id, 'gerente_nome', v_user.name);
end $$;

revoke all on function public.autorizar_gerente_secure(uuid, text, text, text, numeric, text, text) from public;
grant execute on function public.autorizar_gerente_secure(uuid, text, text, text, numeric, text, text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
