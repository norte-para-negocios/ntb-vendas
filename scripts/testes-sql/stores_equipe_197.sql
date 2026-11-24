-- Teste da 197 (stores, configuração e equipe só com sessão). Roda dentro de BEGIN ... ROLLBACK; nada fica no banco.
-- Uso: docker exec -i ntb-vendas-local-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/stores_equipe_197.sql
begin;
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000a196'; s2 uuid := '00000000-0000-0000-0000-00000000b196';
  dono uuid; ger uuid; gar uuid; t_dono text := 'tk196dono'; t_ger text := 'tk196ger'; t_gar text := 'tk196gar'; t_adm text := 'tk196adm';
  r jsonb; papel text; tem_policy int;
begin
  insert into stores (id, name, slug) values (s, 'T196', 't196'), (s2, 'T196b', 't196b');
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'dono', 'dono@t196', 'sx1', 'owner', '{}') returning id into dono;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'ger', 'ger@t196', 'sx2', 'manager', '{}') returning id into ger;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'gar', 'gar@t196', 'sx3', 'waiter', '{}') returning id into gar;
  insert into sessoes_app (token, tipo, user_id, store_id) values (t_dono, 'loja', dono, s), (t_ger, 'loja', ger, s), (t_gar, 'loja', gar, s), (t_adm, 'admin', gen_random_uuid(), null);

  -- policy: só leitura; sem escrita pela anon
  select count(*) into tem_policy from pg_policies where tablename = 'stores' and (policyname = 'allow_all_anon' or cmd in ('ALL', 'UPDATE', 'INSERT', 'DELETE'));
  assert tem_policy = 0, 'stores não pode ter policy de escrita';
  assert not has_table_privilege('anon', 'public.stores', 'UPDATE'), 'anon ainda atualiza stores';

  -- configuração
  r := update_store_config_secure(s, '{"a":1}', null);            assert (r->>'success')::boolean = false, 'sem token deveria recusar';
  r := update_store_config_secure(s, '{"a":1}', t_gar);           assert (r->>'success')::boolean = false, 'garçom deveria recusar';
  r := update_store_config_secure(s, '{"a":1}', t_dono);          assert (r->>'success')::boolean = true, 'dono deveria gravar';
  r := update_store_config_secure(s, '{"a":2}', t_ger);           assert (r->>'success')::boolean = true, 'gerente deveria gravar';
  r := update_store_config_secure(s, '{"a":3}', t_adm);           assert (r->>'success')::boolean = true, 'Master deveria gravar';
  update store_users set permissions = '{"settings":true}' where id = gar;
  r := update_store_config_secure(s, '{"a":4}', t_gar);           assert (r->>'success')::boolean = true, 'garçom com a aba Configurações deveria gravar';
  update store_users set permissions = '{}' where id = gar;
  r := update_store_config_secure(s2, '{"a":5}', t_dono);         assert (r->>'success')::boolean = false, 'dono de outra loja deveria recusar';

  -- criar pessoa
  r := create_store_team_member_secure(s, 'N1', 'n1@t196', 'senha-n1', 'manager', '{}', null, null);   assert (r->>'success')::boolean = false, 'sem token';
  r := create_store_team_member_secure(s, 'N2', 'n2@t196', 'senha-n2', 'manager', '{}', null, t_gar);  assert (r->>'success')::boolean = false, 'garçom';
  r := create_store_team_member_secure(s, 'N3', 'n3@t196', 'senha-n3', 'waiter', '{}', null, t_ger);   assert (r->>'success')::boolean = true, 'gerente cria garçom';
  r := create_store_team_member_secure(s, 'N4', 'n4@t196', 'senha-n4', 'owner', '{}', null, t_ger);    assert (r->>'success')::boolean = false, 'gerente não cria dono';
  r := create_store_team_member_secure(s, 'N5', 'n5@t196', 'senha-n5', 'owner', '{}', null, t_dono);   assert (r->>'success')::boolean = true, 'dono cria dono';

  -- senha
  begin perform update_store_user_password_secure(gar, 'nova', null); assert false, 'senha sem token passou'; exception when others then assert sqlerrm = 'sessao_invalida', sqlerrm; end;
  begin perform update_store_user_password_secure(ger, 'nova', t_gar); assert false, 'garçom trocou senha do gerente'; exception when others then assert sqlerrm = 'sessao_invalida', sqlerrm; end;
  perform update_store_user_password_secure(gar, 'nova1', t_gar);   -- a própria pessoa
  perform update_store_user_password_secure(gar, 'nova2', t_ger);   -- gerente
  assert (select password from store_users where id = gar) = 'nova2', 'senha não trocou';

  -- editar pessoa
  r := update_store_user_secure(gar, '{"role":"manager"}', null);   assert (r->>'success')::boolean = false, 'promoção sem token';
  r := update_store_user_secure(gar, '{"role":"manager"}', t_gar);  assert (r->>'success')::boolean = false, 'garçom se promove';
  select role into papel from store_users where id = gar;           assert papel = 'waiter', 'garçom virou ' || papel;
  r := update_store_user_secure(gar, '{"photo_url":"http://x/f.png"}', t_gar); assert (r->>'success')::boolean = true, 'própria foto';
  r := update_store_user_secure(gar, '{"permissions":{"tables":true}}', t_ger); assert (r->>'success')::boolean = true, 'gerente edita permissão';
  r := update_store_user_secure(gar, '{"role":"owner"}', t_ger);    assert (r->>'success')::boolean = false, 'gerente dá dono';
  r := update_store_user_secure(gar, jsonb_build_object('store_id', s2), t_dono); assert (r->>'success')::boolean = false, 'dono muda de loja';
  r := update_store_user_secure(gar, jsonb_build_object('store_id', s2), t_adm);  assert (r->>'success')::boolean = true, 'Master muda de loja';
  raise notice '197 STORES E EQUIPE OK';
end $$;
rollback;
