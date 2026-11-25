-- Teste da 212 (maquininhas da loja só com sessão de gestão). Roda dentro de BEGIN ... ROLLBACK; nada fica no banco.
-- Uso: docker exec -i ntb-vendas-local-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/maquininhas_so_gestao_212.sql
begin;
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000a212'; s2 uuid := '00000000-0000-0000-0000-00000000b212';
  dono uuid; dono2 uuid; ger uuid; cx uuid; coz uuid; gar uuid;
  t_dono text := 'tk212dono'; t_ger text := 'tk212ger'; t_cx text := 'tk212cx'; t_coz text := 'tk212coz'; t_gar text := 'tk212gar'; t_adm text := 'tk212adm'; t_outra text := 'tk212outra';
  r jsonb; lista text[];
begin
  insert into stores (id, name, slug) values (s, 'T212', 't212'), (s2, 'T212b', 't212b');
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'dono', 'dono@t212', 'sx1', 'owner', '{}') returning id into dono;
  insert into store_users (store_id, name, email, password, role, permissions) values (s2, 'dono2', 'dono2@t212', 'sx0', 'owner', '{}') returning id into dono2;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'ger', 'ger@t212', 'sx2', 'manager', '{}') returning id into ger;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'cx', 'cx@t212', 'sx3', 'cashier', '{}') returning id into cx;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'coz', 'coz@t212', 'sx4', 'cook', '{}') returning id into coz;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'gar', 'gar@t212', 'sx5', 'waiter', '{}') returning id into gar;
  insert into sessoes_app (token, tipo, user_id, store_id) values (t_dono, 'loja', dono, s), (t_ger, 'loja', ger, s), (t_cx, 'loja', cx, s), (t_coz, 'loja', coz, s), (t_gar, 'loja', gar, s), (t_adm, 'admin', gen_random_uuid(), null), (t_outra, 'loja', dono2, s2);

  -- token inválido ou ausente: recusa e não grava
  r := update_store_maquininhas_secure(s, '{getnet}', null);          assert (r->>'success')::boolean = false, 'sem token deveria recusar';
  r := update_store_maquininhas_secure(s, '{getnet}', 'token-falso'); assert (r->>'success')::boolean = false, 'token inválido deveria recusar';
  r := update_store_maquininhas_secure(s, '{getnet}', t_outra);       assert (r->>'success')::boolean = false, 'sessão de outra loja deveria recusar';
  assert (select maquininhas from stores where id = s) = '{}', 'nada devia ter sido gravado';

  -- caixa, cozinha e garçom (equipe sem gestão): recusam
  r := update_store_maquininhas_secure(s, '{getnet}', t_cx);   assert (r->>'success')::boolean = false, 'caixa deveria recusar';
  r := update_store_maquininhas_secure(s, '{getnet}', t_coz);  assert (r->>'success')::boolean = false, 'cozinha deveria recusar';
  r := update_store_maquininhas_secure(s, '{getnet}', t_gar);  assert (r->>'success')::boolean = false, 'garçom deveria recusar';
  assert (select maquininhas from stores where id = s) = '{}', 'equipe sem gestão gravou as maquininhas';

  -- gestão grava
  r := update_store_maquininhas_secure(s, '{rede,getnet,rede}', t_dono); assert (r->>'success')::boolean = true, 'dono deveria gravar';
  select maquininhas into lista from stores where id = s;                assert lista = '{getnet,rede}', 'ordenada e sem repetição: ' || lista::text;
  r := update_store_maquininhas_secure(s, '{cielo}', t_ger);             assert (r->>'success')::boolean = true, 'gerente deveria gravar';
  r := update_store_maquininhas_secure(s, '{stone}', t_adm);             assert (r->>'success')::boolean = true, 'Master deveria gravar';
  assert (select maquininhas from stores where id = s) = '{stone}', 'Master não gravou';

  -- caixa com a aba Configurações (permissão settings) grava; sem ela, não
  update store_users set permissions = '{"settings":true}' where id = cx;
  r := update_store_maquininhas_secure(s, '{sumup}', t_cx);              assert (r->>'success')::boolean = true, 'caixa com a aba Configurações deveria gravar';
  update store_users set permissions = '{}' where id = cx;
  r := update_store_maquininhas_secure(s, '{rede}', t_cx);               assert (r->>'success')::boolean = false, 'caixa sem a aba voltou a gravar';

  -- validações do corpo continuam: maquininha desconhecida, limpar tudo, loja de outra sessão
  r := update_store_maquininhas_secure(s, '{xpto}', t_dono);             assert (r->>'success')::boolean = false and r->>'message' = 'Maquininha desconhecida.', 'maquininha desconhecida';
  r := update_store_maquininhas_secure(s, '{}', t_dono);                 assert (r->>'success')::boolean = true, 'limpar a lista';
  assert (select maquininhas from stores where id = s) = '{}', 'lista não limpou';
  r := update_store_maquininhas_secure(s2, '{getnet}', t_dono);          assert (r->>'success')::boolean = false, 'dono de outra loja deveria recusar';
  r := update_store_maquininhas_secure(s2, '{getnet}', t_outra);         assert (r->>'success')::boolean = true, 'dono da própria loja deveria gravar';
  r := update_store_maquininhas_secure(gen_random_uuid(), '{getnet}', t_adm); assert (r->>'success')::boolean = false and r->>'message' = 'Loja não encontrada.', 'loja inexistente';
  raise notice '212 MAQUININHAS SO GESTAO OK';
end $$;
rollback;
