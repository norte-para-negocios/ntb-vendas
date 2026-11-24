-- Teste da 204 (revisão Vendas, C3): taxa, esgotar produto e fechar turno deixam de confiar em uuid enviado; supervisor do fechamento só por senha (aprovação).
-- Roda dentro de BEGIN ... ROLLBACK; nada fica no banco.
-- Uso: docker exec -i ntb-vendas-local-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/ator_por_token_204.sql
begin;
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000a204'; s2 uuid := '00000000-0000-0000-0000-00000000b204';
  dono uuid; cx uuid; gar uuid; sup uuid; dono2 uuid; mesa uuid; cat uuid; prod uuid; taxa uuid; ped uuid; sh uuid; r jsonb; ap text; ap2 text;
  t_dono text := 'tk204dono'; t_cx text := 'tk204cx'; t_gar text := 'tk204gar'; t_dono2 text := 'tk204dono2'; t_sup text := 'tk204sup';
begin
  insert into stores (id, name, slug, config) values (s, 'T204', 't204', '{"cash_shift_max_tolerance": 5}'), (s2, 'T204b', 't204b', '{}');
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'dono', 'dono@t204', 'sx1', 'owner', '{}') returning id into dono;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'cx', 'cx@t204', 'sx2', 'cashier', '{"caixa":true}') returning id into cx;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'gar', 'gar@t204', 'sx3', 'waiter', '{}') returning id into gar;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'sup', 'sup@t204', 'sx4', 'manager', '{"supervisiona_caixa":true}') returning id into sup;
  insert into store_users (store_id, name, email, password, role, permissions) values (s2, 'dono2', 'dono2@t204', 'sx5', 'owner', '{}') returning id into dono2;
  insert into sessoes_app (token, tipo, user_id, store_id) values (t_dono, 'loja', dono, s), (t_cx, 'loja', cx, s), (t_gar, 'loja', gar, s), (t_dono2, 'loja', dono2, s2), (t_sup, 'loja', sup, s);
  insert into tables (store_id, number, pin) values (s, 1, '1111') returning id into mesa;
  insert into categories (store_id, name) values (s, 'C204') returning id into cat;
  insert into products (store_id, category_id, name, price) values (s, cat, 'P204', 10) returning id into prod;
  insert into products (store_id, category_id, name, price, fee_type) values (s, cat, 'Couvert', 5, 'fixed') returning id into taxa;
  insert into orders (store_id, table_id, status, order_type, total) values (s, mesa, 'accepted', 'table', 10) returning id into ped;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'pending', 10, s);

  -- as funções que confiavam em uuid enviado saem da chave anônima
  assert not has_function_privilege('anon', 'public.set_product_sold_out_v2(uuid, uuid, boolean, uuid)', 'execute'), 'set_product_sold_out_v2 ainda aberta à anon';
  assert not has_function_privilege('anon', 'public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid, text)', 'execute'), 'close_cash_shift_secure (por uuid) ainda aberta à anon';
  assert not has_function_privilege('anon', 'public.verify_cash_supervisor_secure(uuid, text, text)', 'execute'), 'verify_cash_supervisor_secure (sem sessão) ainda aberta à anon';
  assert to_regprocedure('public.add_fee_item_secure(uuid, uuid, uuid, integer, uuid, text, numeric, numeric)') is null, 'add_fee_item_secure antiga (sem token) ainda existe';

  -- taxa: só com sessão de quem tem caixa; o uuid enviado não vale
  r := add_fee_item_secure(s, mesa, taxa, 1, dono, 'forjado', null, null, null);
  assert (r->>'success')::boolean = false, 'taxa sem token passou com uuid do dono';
  r := add_fee_item_secure(s, mesa, taxa, 1, dono, 'forjado', null, null, t_gar);
  assert (r->>'success')::boolean = false, 'garçom lançou taxa mandando o uuid do dono';
  r := add_fee_item_secure(s, mesa, taxa, 1, dono, 'forjado', null, null, t_dono2);
  assert (r->>'success')::boolean = false, 'dono de outra loja lançou taxa';
  r := add_fee_item_secure(s, mesa, taxa, 1, null, null, null, null, t_cx);
  assert (r->>'success')::boolean = true, 'caixa com sessão deveria lançar taxa: ' || r::text;

  -- esgotar produto: v3 por token continua; a v2 por uuid não é mais chamável pela anon (conferido acima)
  assert set_product_sold_out_v3(s, prod, true, t_dono) = true, 'v3 do dono deveria esgotar';

  -- fechar turno: abre pelo caixa, conta com diferença acima da tolerância
  r := open_cash_shift_secure(s, cx, 100, null, t_cx);
  assert (r->>'success')::boolean, 'abrir turno: ' || r::text;
  sh := (r->>'id')::uuid;
  r := close_cash_shift_v2(sh, 999, null, 5, null, null);
  assert (r->>'success')::boolean = false, 'fechar sem token passou';
  r := close_cash_shift_v2(sh, 999, null, 5, null, t_gar);
  assert (r->>'success')::boolean = false, 'garçom fechou o turno do caixa';
  r := close_cash_shift_v2(sh, 999, null, 5, null, t_cx);
  assert (r->>'success')::boolean = false and (r->>'requires_approval')::boolean, 'diferença alta deveria pedir aprovação: ' || r::text;
  -- aprovação inventada ou uuid de supervisor no lugar da aprovação: recusa
  r := close_cash_shift_v2(sh, 999, null, 5, 'inventada', t_cx);
  assert (r->>'success')::boolean = false, 'aprovação inventada passou';
  r := close_cash_shift_v2(sh, 999, null, 5, sup::text, t_cx);
  assert (r->>'success')::boolean = false, 'uuid do supervisor valeu como aprovação';
  -- supervisor por senha: precisa de sessão, senha certa e o papel
  begin perform verify_cash_supervisor_v2(s, 'sup@t204', 'sx4', null); assert false, 'verificar supervisor sem sessão passou'; exception when others then assert sqlerrm = 'sessao', sqlerrm; end;
  r := verify_cash_supervisor_v2(s, 'sup@t204', 'errada', t_cx);
  assert (r->>'success')::boolean = false and r->>'aprovacao' is null, 'senha errada deu aprovação';
  r := verify_cash_supervisor_v2(s, 'cx@t204', 'sx2', t_cx);
  assert (r->>'success')::boolean = false and r->>'aprovacao' is null, 'quem não é supervisor deu aprovação';
  r := verify_cash_supervisor_v2(s, 'sup@t204', 'sx4', t_cx);
  assert (r->>'success')::boolean = true and r->>'aprovacao' is not null, 'supervisor com senha certa deveria dar aprovação: ' || r::text;
  assert r->>'user_id' is null, 'o uuid do supervisor não deveria voltar';
  ap := r->>'aprovacao';
  -- aprovação vale na própria loja e só para ela
  insert into cash_shifts (store_id, operator_user_id, opening_float) values (s2, dono2, 10) returning id into ap2;
  r := close_cash_shift_v2(ap2::uuid, 999, null, 5, ap, t_dono2);
  assert (r->>'success')::boolean = false, 'aprovação de outra loja valeu';
  r := close_cash_shift_v2(sh, 999, null, 5, ap, t_cx);
  assert (r->>'success')::boolean = true, 'com a aprovação do supervisor deveria fechar: ' || r::text;
  assert (select approved_by_user_id from cash_shifts where id = sh) = sup, 'o turno deveria guardar o supervisor';
  raise notice '204 ATOR POR TOKEN OK';
end $$;
rollback;
