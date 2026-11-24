-- 204 (revisão do Vendas, achado C3): taxa, esgotar produto e fechar o caixa deixam de confiar no uuid enviado pelo app.
--
--  Antes: add_fee_item_secure (150), set_product_sold_out_v2 (200) e close_cash_shift_secure (197:202, `p_approved_by_user_id`) aceitavam um
--  uuid de pessoa vindo do app, abertas à chave anônima. Quem soubesse o uuid de um dono/gerente fazia a ação no nome dele; no fechamento
--  do caixa, o uuid do supervisor dispensava a senha dele (a diferença acima da tolerância passava).
--
--  Agora:
--    - add_fee_item_secure ganha `p_token` (a de 8 argumentos vira `_add_fee_item_secure_base`, sem acesso da anon): quem lança a taxa é o
--      dono do token; precisa da aba Caixa (dono, Master, universal ou permissions.caixa), como a tela já exige. O uuid e o nome enviados
--      só entram no registro se baterem com o dono do token.
--    - set_product_sold_out_v2 (por uuid) sai da chave anônima; a v3 (por token, 195/200) já faz o mesmo e é a que a tela usa.
--    - close_cash_shift_v2 (por token): como a 197, só quem abriu o turno, gerente, dono, Master ou universal fecha. O supervisor que aprova
--      uma diferença acima da tolerância não vai mais por uuid: vai por `p_aprovacao`, um código que nasce SÓ quando o supervisor digita
--      e-mail e senha (verify_cash_supervisor_v2) e vale por 24 horas para aquela loja. close_cash_shift_secure (por uuid) sai da anon.
--    - verify_cash_supervisor_v2 (por token) devolve `aprovacao` e o nome, nunca o uuid; verify_cash_supervisor_secure sai da anon.
--
-- ORDEM DE DEPLOY (produção, quando o Joaquim mandar): 1) app novo (manda o token; fecha o caixa com `aprovacao`; cai nas funções antigas
-- por PGRST202 se a migration ainda não existe); 2) esta migration. App antigo (sem token) perde: lançar taxa e fechar caixa com aprovação
-- de supervisor. Fechamento de caixa enfileirado SEM internet antes do app novo, com aprovação por uuid, volta a pedir aprovação.
-- NÃO aplicada na produção. Cópia local: scripts/local/local.sh, banco ntb_vendas em 127.0.0.1:54430.
-- Volta atrás: supabase/rollbacks/204_voltar.sql.
begin;

-- Aprovações de supervisor do fechamento de caixa. Tabela própria, não é sessão (nenhuma outra função a aceita).
create table if not exists public.aprovacoes_caixa (
  token text primary key,
  user_id uuid not null,
  store_id uuid not null,
  criado_em timestamptz not null default now(),
  expira_em timestamptz not null default now() + interval '24 hours'
);
alter table public.aprovacoes_caixa enable row level security;
revoke all on table public.aprovacoes_caixa from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- Taxa: a de antes vira base (corpo intacto, sem acesso da chave anônima); a nova confere o dono do token.
alter function public.add_fee_item_secure(uuid, uuid, uuid, integer, uuid, text, numeric, numeric) rename to _add_fee_item_secure_base;
revoke all on function public._add_fee_item_secure_base(uuid, uuid, uuid, integer, uuid, text, numeric, numeric) from public, anon, authenticated;
create or replace function public.add_fee_item_secure(p_store_id uuid, p_table_id uuid, p_product_id uuid, p_quantity integer default 1, p_operator_user_id uuid default null, p_operator_name text default null, p_amount numeric default null, p_percent numeric default null, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare a jsonb; v_nome text;
begin
  a := _sessao_ator(p_token, p_store_id);
  if not _ator_ok(a) then return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.'); end if;
  if not _ator_caixa(a) then return jsonb_build_object('success', false, 'message', 'Só quem tem permissão de caixa pode lançar taxa.'); end if;
  select name into v_nome from store_users where id = (a->>'user_id')::uuid;
  return _add_fee_item_secure_base(p_store_id, p_table_id, p_product_id, p_quantity, (a->>'user_id')::uuid, coalesce(v_nome, p_operator_name), p_amount, p_percent);
end $$;
revoke all on function public.add_fee_item_secure(uuid, uuid, uuid, integer, uuid, text, numeric, numeric, text) from public;
grant execute on function public.add_fee_item_secure(uuid, uuid, uuid, integer, uuid, text, numeric, numeric, text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- Esgotar produto: a v2 (por uuid) sai da anon. A tela usa a v3 (por token); a v2 só era caminho de compatibilidade de servidor sem a 195.
revoke execute on function public.set_product_sold_out_v2(uuid, uuid, boolean, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- Supervisor do fechamento: a conferência de e-mail e senha (a função de antes, intacta) passa a exigir sessão e devolve um código de
-- aprovação, nunca o uuid. A de antes sai da chave anônima.
revoke execute on function public.verify_cash_supervisor_secure(uuid, text, text) from public, anon, authenticated;
create or replace function public.verify_cash_supervisor_v2(p_store_id uuid, p_email text, p_password text, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare r jsonb; v_cod text;
begin
  if not _ator_ok(_sessao_ator(p_token, p_store_id)) then raise exception 'sessao'; end if;
  r := public.verify_cash_supervisor_secure(p_store_id, p_email, p_password);
  if not coalesce((r->>'success')::boolean, false) then return r - 'user_id'; end if;
  delete from aprovacoes_caixa where expira_em < now();
  v_cod := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into aprovacoes_caixa (token, user_id, store_id) values (v_cod, (r->>'user_id')::uuid, p_store_id);
  return (r - 'user_id') || jsonb_build_object('aprovacao', v_cod);
end $$;
revoke all on function public.verify_cash_supervisor_v2(uuid, text, text, text) from public;
grant execute on function public.verify_cash_supervisor_v2(uuid, text, text, text) to anon, authenticated;

-- Fechar turno: mesma conferência da 197 (dono do turno, gerente, dono, Master, universal); o supervisor entra pela aprovação.
revoke execute on function public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid, text) from public, anon, authenticated;
create or replace function public.close_cash_shift_v2(p_shift_id uuid, p_closing_counted_cash numeric, p_closing_cash_breakdown jsonb default null, p_max_tolerance numeric default null, p_aprovacao text default null, p_token text default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare sh cash_shifts%rowtype; a jsonb; v_sup uuid := null;
begin
  select * into sh from cash_shifts where id = p_shift_id;
  if not found then return jsonb_build_object('success', false, 'message', 'Turno não encontrado.'); end if;
  a := _sessao_ator(p_token, sh.store_id);
  if not _ator_ok(a) then return jsonb_build_object('success', false, 'message', 'Sessão vencida. Saia e entre de novo.'); end if;
  if not (_ator_dono(a) or a->>'role' = 'manager' or (sh.operator_user_id is not null and sh.operator_user_id = (a->>'user_id')::uuid)) then
    return jsonb_build_object('success', false, 'message', 'Sem permissão: só quem abriu o turno, o gerente ou o dono fecha o caixa.');
  end if;
  if p_aprovacao is not null then
    select user_id into v_sup from aprovacoes_caixa where token = p_aprovacao and store_id = sh.store_id and expira_em > now();
    if v_sup is null then
      return jsonb_build_object('success', false, 'message', 'A aprovação do supervisor venceu ou não vale para esta loja. Peça a senha dele de novo.');
    end if;
  end if;
  return _close_cash_shift_secure_base(p_shift_id, p_closing_counted_cash, p_closing_cash_breakdown, p_max_tolerance, v_sup);
end $$;
revoke all on function public.close_cash_shift_v2(uuid, numeric, jsonb, numeric, text, text) from public;
grant execute on function public.close_cash_shift_v2(uuid, numeric, jsonb, numeric, text, text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
