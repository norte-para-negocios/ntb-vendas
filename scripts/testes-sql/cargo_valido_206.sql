-- Teste da 206 (revisão Vendas, A5): cargo só da lista; _ator_dono só Master/owner; CHECK na tabela store_users.
-- Roda dentro de BEGIN ... ROLLBACK; nada fica no banco.
-- Uso: docker exec -i ntb-vendas-local-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/cargo_valido_206.sql
begin;
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000a206'; dono uuid; gar uuid; t_dono text := 'tk206dono'; r jsonb; c text; ok boolean;
begin
  insert into stores (id, name, slug) values (s, 'T206', 't206');
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'dono', 'dono@t206', 'sx1', 'owner', '{}') returning id into dono;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'gar', 'gar@t206', 'sx2', 'waiter', '{}') returning id into gar;
  insert into sessoes_app (token, tipo, user_id, store_id) values (t_dono, 'loja', dono, s);

  -- criar: só cargo da lista (inclui nulo, maiúscula, 'admin' e 'universal')
  foreach c in array array['admin', 'universal', 'Owner', 'dono', 'boss', ''] loop
    r := create_store_team_member_secure(s, 'N-' || c, 'n' || md5(c) || '@t206', 'senha-x', c, '{}', null, t_dono);
    assert (r->>'success')::boolean = false, 'criou pessoa com o cargo inválido "' || c || '"';
  end loop;
  r := create_store_team_member_secure(s, 'Nnulo', 'nnulo@t206', 'senha-x', null, '{}', null, t_dono);
  assert (r->>'success')::boolean = false, 'criou pessoa sem cargo';
  foreach c in array array['owner', 'manager', 'cashier', 'waiter', 'cook', 'attendant'] loop
    r := create_store_team_member_secure(s, 'N-' || c, 'ok-' || c || '@t206', 'senha-' || c, c, '{}', null, t_dono);
    assert (r->>'success')::boolean = true, 'não criou pessoa com o cargo válido ' || c || ': ' || r::text;
  end loop;

  -- editar: o cargo novo também só da lista
  foreach c in array array['admin', 'universal', 'boss', ''] loop
    r := update_store_user_secure(gar, jsonb_build_object('role', c), t_dono);
    assert (r->>'success')::boolean = false, 'trocou o cargo para o inválido "' || c || '"';
  end loop;
  assert (select role from store_users where id = gar) = 'waiter', 'o cargo do garçom mudou';
  r := update_store_user_secure(gar, '{"role":"cashier"}', t_dono); assert (r->>'success')::boolean = true, 'cargo válido recusado';
  r := update_store_user_secure(gar, '{"name":"gar-b"}', t_dono);   assert (r->>'success')::boolean = true, 'edição sem cargo recusada';

  -- _ator_dono: só Master ou owner (o cargo "universal" de uma linha de store_users não vale)
  assert _ator_dono('{"ok":true,"role":"owner","master":false}'::jsonb), 'owner deveria ser dono';
  assert _ator_dono('{"ok":true,"role":"admin","master":true}'::jsonb), 'Master deveria ser dono';
  assert not _ator_dono('{"ok":true,"role":"universal","master":false}'::jsonb), 'cargo universal de loja não é dono';
  assert not _ator_dono('{"ok":true,"role":"manager","master":false}'::jsonb), 'gerente não é dono';

  -- CHECK da tabela
  begin insert into store_users (store_id, name, email, password, role, permissions) values (s, 'x', 'x@t206', 'p', 'boss', '{}'); assert false, 'a tabela aceitou o cargo boss';
  exception when check_violation then null; end;
  raise notice '206 CARGO VÁLIDO OK';
end $$;
rollback;
