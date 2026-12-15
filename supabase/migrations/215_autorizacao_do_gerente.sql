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
--
-- close_table_orders_desconto_v1 (ticket 02): fechar mesa de uma venda COM desconto. close_table_orders_v2 (191) recusa pagamento
-- menor que os itens, então ela não serve para venda com desconto. Em vez de mexer na v2 (o app da loja a usa em toda venda), esta
-- função é NOVA e só o app novo a chama, e só quando a conta tem payment_details.discount. Mesmo contrato e mesmas conferências da
-- v2 (sessão, mesa, itens, pagamento), trocando só a conferência de valor (valor devido menos o desconto, sempre sobrando 1 centavo).
-- Se o desconto traz autorizacao_id, confere que a liberação existe, é da mesma loja, é de DESCONTO, não foi usada, tem no máximo
-- 6 horas e cobre o valor; e a marca como usada. Sem autorizacao_id (gerente logado ou conferida sem internet) segue: a recusa
-- "sem liberação" do servidor é uma trava de outro passo, só depois de todas as lojas no app novo.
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

create or replace function public.close_table_orders_desconto_v1(
  p_table_id uuid, p_payment_method text default null, p_payment_details jsonb default null,
  p_operator_user_id uuid default null, p_token text default null)
returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare
  v_store uuid;
  v_ids uuid[];
  v_devido numeric;
  v_total numeric;
  v_soma numeric;
  v_metodos jsonb;
  v_det jsonb := p_payment_details;
  v_dsc jsonb;
  v_desc numeric;
  v_min numeric;
  v_aut uuid;
  v_a autorizacoes_gerente%rowtype;
begin
  select store_id into v_store from tables where id = p_table_id;
  if not found then return jsonb_build_object('success', false, 'code', 'mesa', 'message', 'Mesa não encontrada.'); end if;
  if not _sessao_equipe_ok(p_token, v_store, true) then
    return jsonb_build_object('success', false, 'code', 'sessao', 'message', 'Sessão vencida. Saia e entre de novo.');
  end if;
  if v_det is null or jsonb_typeof(v_det) <> 'object' or coalesce(jsonb_typeof(v_det->'discount'), '') <> 'object' then
    return jsonb_build_object('success', false, 'code', 'pagamento', 'message', 'Pagamento inválido.');
  end if;
  v_dsc := v_det->'discount';
  if coalesce(jsonb_typeof(v_dsc->'total_desconto'), '') <> 'number' or (v_dsc->>'total_desconto')::numeric <= 0 then
    return jsonb_build_object('success', false, 'code', 'desconto', 'message', 'Desconto inválido.');
  end if;
  v_desc := (v_dsc->>'total_desconto')::numeric;
  perform 1 from tables where id = p_table_id for update; -- dois caixas fechando a mesma mesa: um espera o outro

  select array_agg(id) into v_ids from orders
   where table_id = p_table_id and store_id = v_store and status not in ('delivered', 'canceled');
  if v_ids is null then return jsonb_build_object('success', true, 'fechados', 0); end if;

  select coalesce(round(sum(quantity * price_at_time)::numeric, 2), 0) into v_devido
    from order_items where order_id = any(v_ids) and status <> 'canceled';

  v_metodos := case when jsonb_typeof(v_det->'methods') = 'array' then v_det->'methods' else '[]'::jsonb end;
  -- conta com desconto sempre tem valor a cobrar (sobra no mínimo R$ 0,01): precisa de pelo menos uma forma de pagamento
  if jsonb_array_length(v_metodos) = 0 then
    return jsonb_build_object('success', false, 'code', 'pagamento', 'message', 'Informe a forma de pagamento antes de fechar a mesa.');
  end if;
  if not exists (select 1 from jsonb_array_elements(v_metodos) m where m->>'method' = 'COURTESY') then
    v_total := case when jsonb_typeof(v_det->'total') = 'number' then (v_det->>'total')::numeric end;
    select coalesce(sum(case when jsonb_typeof(m->'amount') = 'number' then (m->>'amount')::numeric else 0 end), 0)
      into v_soma from jsonb_array_elements(v_metodos) m;
    v_min := greatest(0.01, round(v_devido - v_desc, 2));
    if v_total is null or v_total < v_min - 0.01 or v_soma < v_min - 0.01 then
      return jsonb_build_object('success', false, 'code', 'valor', 'devido', v_min,
        'message', 'O valor pago é menor que o total da mesa com o desconto (R$ ' || replace(to_char(v_min, 'FM999999990.00'), '.', ',') || '). Confira a conta e receba de novo.');
    end if;
  end if;

  -- liberação do gerente, quando o app trouxe o id
  if coalesce(v_dsc->>'autorizacao_id', '') <> '' then
    begin
      v_aut := (v_dsc->>'autorizacao_id')::uuid;
    exception when others then
      return jsonb_build_object('success', false, 'code', 'desconto', 'message', 'Liberação do gerente inválida. Peça de novo.');
    end;
    select * into v_a from autorizacoes_gerente where id = v_aut for update;
    if not found or v_a.store_id <> v_store or v_a.acao <> 'DESCONTO' or v_a.usado_em is not null
       or v_a.criado_em < now() - interval '6 hours' or (v_a.valor is not null and v_desc > v_a.valor + 0.01) then
      return jsonb_build_object('success', false, 'code', 'desconto', 'message', 'A liberação do gerente não vale mais para este desconto. Peça de novo.');
    end if;
    update autorizacoes_gerente set usado_em = now(), order_id = v_ids[1] where id = v_aut;
  end if;

  if p_operator_user_id is not null and not (v_det ? 'operador_id')
     and exists (select 1 from store_users where id = p_operator_user_id and store_id = v_store) then
    v_det := v_det || jsonb_build_object('operador_id', p_operator_user_id);
  end if;
  if not (v_det ? 'pago_em') then
    v_det := v_det || jsonb_build_object('pago_em', now());
  end if;

  update orders set
    status = 'delivered',
    payment_method = coalesce(p_payment_method, payment_method),
    payment_details = v_det,
    updated_at = now()
  where id = any(v_ids);

  update order_items set status = 'delivered'
   where order_id = any(v_ids) and status <> 'canceled';

  return jsonb_build_object('success', true, 'fechados', array_length(v_ids, 1));
end $$;

revoke all on function public.close_table_orders_desconto_v1(uuid, text, jsonb, uuid, text) from public;
grant execute on function public.close_table_orders_desconto_v1(uuid, text, jsonb, uuid, text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
