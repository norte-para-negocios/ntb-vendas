-- Teste da 205 (revisão Vendas, C4): gerente não troca senha, e-mail, cargo nem permissões do dono (nem de outro gerente); só o dono e o Master.
-- Roda dentro de BEGIN ... ROLLBACK; nada fica no banco.
-- Uso: docker exec -i ntb-vendas-local-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/dono_protegido_205.sql
begin;
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000a205';
  dono uuid; dono2 uuid; ger uuid; ger2 uuid; gar uuid; adm uuid;
  t_dono text := 'tk205dono'; t_ger text := 'tk205ger'; t_gar text := 'tk205gar'; t_adm text := 'tk205adm'; t_adg text := 'tk205admgar';
  r jsonb; papel text;
begin
  insert into stores (id, name, slug) values (s, 'T205', 't205');
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'dono', 'dono@t205', 'sx1', 'owner', '{}') returning id into dono;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'dono2', 'dono2@t205', 'sx1b', 'owner', '{}') returning id into dono2;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'ger', 'ger@t205', 'sx2', 'manager', '{}') returning id into ger;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'ger2', 'ger2@t205', 'sx2b', 'manager', '{}') returning id into ger2;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'gar', 'gar@t205', 'sx3', 'waiter', '{}') returning id into gar;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'cxadm', 'cxadm@t205', 'sx4', 'cashier', '{"admin":true}') returning id into adm;
  insert into sessoes_app (token, tipo, user_id, store_id) values (t_dono, 'loja', dono, s), (t_ger, 'loja', ger, s), (t_gar, 'loja', gar, s), (t_adm, 'admin', gen_random_uuid(), null), (t_adg, 'loja', adm, s);

  -- gerente contra o dono: senha, e-mail, cargo, permissões
  begin perform update_store_user_password_secure(dono, 'hackeada', t_ger); assert false, 'gerente trocou a senha do dono'; exception when others then assert sqlerrm = 'sessao_invalida', sqlerrm; end;
  assert (select password from store_users where id = dono) = 'sx1', 'senha do dono mudou';
  r := update_store_user_secure(dono, '{"email":"ladrao@x"}', t_ger);   assert (r->>'success')::boolean = false, 'gerente trocou o e-mail do dono';
  r := update_store_user_secure(dono, '{"role":"waiter"}', t_ger);      assert (r->>'success')::boolean = false, 'gerente rebaixou o dono';
  r := update_store_user_secure(dono, '{"permissions":{"admin":false}}', t_ger); assert (r->>'success')::boolean = false, 'gerente mexeu nas permissões do dono';
  select role into papel from store_users where id = dono; assert papel = 'owner', 'o dono virou ' || papel;
  assert (select email from store_users where id = dono) = 'dono@t205', 'e-mail do dono mudou';
  -- gerente contra outro gerente (cargo igual)
  begin perform update_store_user_password_secure(ger2, 'hackeada', t_ger); assert false, 'gerente trocou a senha de outro gerente'; exception when others then assert sqlerrm = 'sessao_invalida', sqlerrm; end;
  r := update_store_user_secure(ger2, '{"role":"waiter"}', t_ger);      assert (r->>'success')::boolean = false, 'gerente rebaixou outro gerente';
  -- quem tem só a permissão admin (caixa com admin) contra gerente e dono
  r := update_store_user_secure(ger, '{"name":"X"}', t_adg);            assert (r->>'success')::boolean = false, 'caixa com admin mexeu no gerente';
  r := update_store_user_secure(dono, '{"name":"X"}', t_adg);           assert (r->>'success')::boolean = false, 'caixa com admin mexeu no dono';

  -- o que continua valendo
  perform update_store_user_password_secure(gar, 'g1', t_ger);          -- gerente troca a senha do garçom
  r := update_store_user_secure(gar, '{"permissions":{"tables":true}}', t_ger); assert (r->>'success')::boolean = true, 'gerente edita garçom';
  r := update_store_user_secure(gar, '{"name":"gar2"}', t_adg);         assert (r->>'success')::boolean = true, 'caixa com admin edita garçom';
  perform update_store_user_password_secure(ger, 'minha-nova', t_ger);  -- a própria pessoa troca a própria senha
  assert (select password from store_users where id = ger) = 'minha-nova', 'a própria senha não trocou';
  perform update_store_user_password_secure(dono, 'dono-nova', t_dono); assert (select password from store_users where id = dono) = 'dono-nova', 'dono troca a própria senha';
  perform update_store_user_password_secure(ger2, 'g2', t_dono);        -- dono troca a senha de gerente
  r := update_store_user_secure(ger2, '{"role":"cashier"}', t_dono);    assert (r->>'success')::boolean = true, 'dono rebaixa gerente';
  r := update_store_user_secure(dono2, '{"name":"dono2b"}', t_dono);    assert (r->>'success')::boolean = true, 'dono edita outro dono';
  perform update_store_user_password_secure(dono, 'master-nova', t_adm); assert (select password from store_users where id = dono) = 'master-nova', 'Master troca a senha do dono';
  r := update_store_user_secure(ger, '{"photo_url":"http://x/f.png"}', t_ger); assert (r->>'success')::boolean = true, 'gerente troca a própria foto';
  raise notice '205 DONO PROTEGIDO OK';
end $$;
rollback;
