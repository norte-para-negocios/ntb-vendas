-- Teste da 213 (chave por loja `exigir_app_novo`). Roda dentro de BEGIN ... ROLLBACK; nada fica no banco. Precisa da 213 aplicada.
-- Uso: docker exec -i ntb-vendas-local-db psql -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 < scripts/testes-sql/chave_por_loja_213.sql
--   A) chave DESLIGADA (padrão de toda loja): tudo responde como hoje, com ou sem token, com ou sem prova.
--   B) chave LIGADA só na loja s: as regras da 198 valem em s; a loja s2 segue como hoje.
--   C) chave desligada de novo: volta ao normal na hora.
--   D) quem liga e desliga: nunca a chave anônima, só Master ou conexão direta ao banco.
--   E) papéis (anon, authenticated, service_role) nos 9 invólucros e nas _base; service_role só lê as tabelas da chave; histórico imutável e com DELETE registrado.
begin;
do $$
declare
  s uuid := '00000000-0000-0000-0000-00000000a213'; s2 uuid := '00000000-0000-0000-0000-00000000b213';
  dono uuid; ger uuid; gar uuid; cx uuid; outro uuid; ger2 uuid; cx2 uuid;
  m1 uuid; m2 uuid; m3 uuid; m4 uuid; mx uuid; n1 uuid; n2 uuid;
  prod uuid; cat uuid; prod2 uuid; cat2 uuid; ped uuid; item uuid; turno uuid;
  r jsonb; v_prova text; its jsonb; its2 jsonb; ok boolean; f text; n_hist int;
begin
  insert into stores (id, name, slug, config) values (s, 'T213', 't213', '{"modules":{"caixa":true}}'), (s2, 'T213b', 't213b', '{"modules":{"caixa":true}}');
  assert not _trava_ligada(s) and not _trava_ligada(s2), 'chave nasce desligada (sem linha)';
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Dono213', 'dono@t213', 'pw-dono', 'owner', '{}') returning id into dono;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Ger213', 'ger@t213', 'pw-ger', 'manager', '{}') returning id into ger;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Gar213', 'gar@t213', 'pw-gar', 'waiter', '{"tables":true}') returning id into gar;
  insert into store_users (store_id, name, email, password, role, permissions) values (s, 'Cx213', 'cx@t213', 'pw-cx', 'cashier', '{"caixa":true}') returning id into cx;
  insert into store_users (store_id, name, email, password, role, permissions) values (s2, 'Dono213b', 'd2@t213', 'pw-d2', 'owner', '{}') returning id into outro;
  insert into store_users (store_id, name, email, password, role, permissions) values (s2, 'Ger213b', 'g2@t213', 'pw-g2', 'manager', '{}') returning id into ger2;
  insert into store_users (store_id, name, email, password, role, permissions) values (s2, 'Cx213b', 'c2@t213', 'pw-c2', 'cashier', '{"caixa":true}') returning id into cx2;
  insert into sessoes_app (token, tipo, user_id, store_id) values
    ('tk213dono', 'loja', dono, s), ('tk213ger', 'loja', ger, s), ('tk213gar', 'loja', gar, s), ('tk213cx', 'loja', cx, s), ('tk213adm', 'admin', gen_random_uuid(), null);
  insert into tables (store_id, number) values (s, 1) returning id into m1;
  insert into tables (store_id, number) values (s, 2) returning id into m2;
  insert into tables (store_id, number) values (s, 3) returning id into m3;
  insert into tables (store_id, number) values (s, 4) returning id into m4;
  insert into tables (store_id, number) values (s2, 1) returning id into n1;
  insert into tables (store_id, number) values (s2, 2) returning id into n2;
  insert into categories (store_id, name) values (s, 'C213') returning id into cat;
  insert into products (store_id, category_id, name, price) values (s, cat, 'P213', 10) returning id into prod;
  insert into categories (store_id, name) values (s2, 'C213b') returning id into cat2;
  insert into products (store_id, category_id, name, price) values (s2, cat2, 'P213b', 10) returning id into prod2;
  its := jsonb_build_array(jsonb_build_object('product_id', prod, 'quantity', 1, 'notes', '', 'option_ids', '[]'::jsonb));
  its2 := jsonb_build_array(jsonb_build_object('product_id', prod2, 'quantity', 1, 'notes', '', 'option_ids', '[]'::jsonb));

  -- ================= A) chave DESLIGADA: como hoje, app antigo (sem token) e app novo (com token/prova) =================
  perform toggle_service_fee_secure(m1, true);                     -- app antigo (2 argumentos)
  assert (select service_fee_removed from tables where id = m1), 'A: taxa sem token funciona';
  perform toggle_service_fee_secure(m1, false, 'token-que-nao-existe'); -- app novo, token ruim: ignorado
  assert not (select service_fee_removed from tables where id = m1), 'A: taxa com token qualquer funciona (chave desligada ignora)';

  insert into orders (store_id, table_id, order_type, status) values (s, m1, 'table', 'pending') returning id into ped;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'pending', 10, s) returning id into item;
  r := cancel_order_item_v2(item, ger, 'x', 'teste', 'cancelar_item');
  assert (r->>'success')::boolean, 'A: gerente cancela por uuid sem token (app antigo): ' || r::text;
  r := move_table_v2(m1, m2, ger);
  assert (r->>'success')::boolean, 'A: trocar mesa por uuid sem token (app antigo): ' || r::text;
  r := move_table_v2(m2, m1, ger, null);
  assert (r->>'success')::boolean, 'A: trocar mesa com p_token nulo (app novo) igual: ' || r::text;

  r := open_cash_shift_secure(s, cx, 50, 'x');
  assert (r->>'success')::boolean, 'A: abrir turno sem token (app antigo): ' || r::text;
  turno := (r->>'id')::uuid;
  r := close_cash_shift_secure(turno, 50, null, 100, null);
  assert (r->>'success')::boolean, 'A: fechar turno sem token (app antigo): ' || r::text;
  r := open_cash_shift_secure(s, cx, 50, 'x', 'tk213gar');
  assert (r->>'success')::boolean, 'A: abrir turno com token de outra pessoa passa (chave desligada): ' || r::text;
  turno := (r->>'id')::uuid;
  r := close_cash_shift_secure(turno, 50, null, 100, null, 'tk213gar');
  assert (r->>'success')::boolean, 'A: fechar turno com token qualquer: ' || r::text;
  -- a 213 NÃO conserta close_cash_shift_v2 (não pode mudar nada com a chave desligada)
  assert to_regprocedure('public._close_cash_shift_secure_base(uuid,numeric,jsonb,numeric,uuid)') is null, 'A: a 213 não cria _close_cash_shift_secure_base (estado de hoje preservado)';

  insert into orders (store_id, table_id, order_type, status) values (s, m3, 'table', 'pending') returning id into ped;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'pending', 10, s);
  r := close_table_orders_v2(m3, 'COURTESY', '{"total":10,"methods":[{"method":"COURTESY","amount":10}]}', gar, null);
  assert (r->>'success')::boolean, 'A: cortesia sem token passa como hoje: ' || r::text;
  set local role anon;
  perform close_table_orders_secure(m4, 'cash', null);             -- a antiga segue aberta à anon
  reset role;

  r := create_order_secure(m1, s, 'table', null, its, 'garcom', 'Ger213');                       -- app antigo, 7 argumentos
  assert (r->>'success')::boolean, 'A: pedido no nome da equipe sem prova (app antigo): ' || r::text;
  r := create_order_v3(m1, s, 'table', null, its, 'garcom', 'Ger213', gen_random_uuid());        -- v3 de 8 argumentos
  assert (r->>'success')::boolean, 'A: v3 antigo: ' || r::text;
  r := create_order_v3(m1, s, 'table', null, its, 'garcom', 'Ger213', gen_random_uuid(), 'tk213gar', 'prova-falsa');
  assert (r->>'success')::boolean, 'A: v3 novo com token/prova ruins passa (chave desligada): ' || r::text;

  -- ================= B) chave LIGADA só em s =================
  r := definir_trava_loja(s, 'exigir_app_novo', true, 'tk213adm');
  assert (r->>'success')::boolean and _trava_ligada(s) and not _trava_ligada(s2), 'B: liga só em s: ' || r::text;
  assert (select count(*) from travas_loja_historico where store_id = s and ligada_depois) = 1, 'B: histórico registrou';

  begin perform toggle_service_fee_secure(m1, true); assert false, 'B: taxa sem token deveria recusar'; exception when others then if sqlerrm like 'B:%' then raise; end if; end;
  perform toggle_service_fee_secure(m1, true, 'tk213gar');
  assert (select service_fee_removed from tables where id = m1), 'B: taxa com sessão da loja funciona';
  perform toggle_service_fee_secure(n1, true);                      -- s2 segue como hoje (sem token)
  assert (select service_fee_removed from tables where id = n1), 'B: outra loja segue sem exigir token';

  insert into orders (store_id, table_id, order_type, status) values (s, m1, 'table', 'pending') returning id into ped;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'pending', 10, s) returning id into item;
  r := cancel_order_item_v2(item, ger, 'x', 'teste', 'cancelar_item');
  assert not (r->>'success')::boolean, 'B: cancelar por uuid sem token recusa';
  r := cancel_order_item_v2(item, ger, 'x', 'teste', 'cancelar_item', 'tk213gar');
  assert not (r->>'success')::boolean, 'B: cancelar com token do garçom e uuid do gerente recusa';
  r := cancel_order_item_v2(item, ger, 'x', 'teste', 'cancelar_item', 'tk213ger');
  assert (r->>'success')::boolean, 'B: gerente com o próprio token cancela: ' || r::text;
  r := move_table_v2(m1, m2, ger);
  assert not (r->>'success')::boolean, 'B: trocar mesa sem token recusa';
  r := move_table_v2(m1, m2, ger, 'tk213ger');
  assert (r->>'success')::boolean, 'B: gerente com token troca mesa: ' || r::text;

  r := open_cash_shift_secure(s, cx, 50, 'x');
  assert not (r->>'success')::boolean, 'B: abrir turno sem token recusa';
  r := open_cash_shift_secure(s, cx, 50, 'x', 'tk213cx');
  assert (r->>'success')::boolean, 'B: caixa abre o próprio turno: ' || r::text;
  turno := (r->>'id')::uuid;
  r := close_cash_shift_secure(turno, 50, null, 100, null);
  assert not (r->>'success')::boolean, 'B: fechar sem token recusa';
  r := close_cash_shift_secure(turno, 50, null, 100, null, 'tk213gar');
  assert not (r->>'success')::boolean, 'B: garçom não fecha turno alheio';
  r := close_cash_shift_secure(turno, 50, null, 100, null, 'tk213cx');
  assert (r->>'success')::boolean, 'B: dono do turno fecha: ' || r::text;
  -- loja s2 (chave desligada) abre e fecha sem token
  r := open_cash_shift_secure(s2, cx2, 50, 'x');
  assert (r->>'success')::boolean, 'B: outra loja abre turno sem token: ' || r::text;
  r := close_cash_shift_secure((r->>'id')::uuid, 50, null, 100, null);
  assert (r->>'success')::boolean, 'B: outra loja fecha turno sem token: ' || r::text;

  insert into orders (store_id, table_id, order_type, status) values (s, m4, 'table', 'pending') returning id into ped;
  insert into order_items (order_id, product_id, quantity, status, price_at_time, store_id) values (ped, prod, 1, 'pending', 10, s);
  r := close_table_orders_v2(m4, 'COURTESY', '{"total":10,"methods":[{"method":"COURTESY","amount":10}]}', gar, null);
  assert not (r->>'success')::boolean, 'B: cortesia sem token recusa';
  r := close_table_orders_v2(m4, 'COURTESY', '{"total":10,"methods":[{"method":"COURTESY","amount":10}]}', gar, 'tk213gar');
  assert not (r->>'success')::boolean, 'B: garçom não dá cortesia';
  r := close_table_orders_v2(m4, 'COURTESY', '{"total":10,"methods":[{"method":"COURTESY","amount":10}]}', cx, 'tk213cx');
  assert (r->>'success')::boolean, 'B: caixa dá cortesia: ' || r::text;
  begin
    set local role anon; perform close_table_orders_secure(m4, 'cash', null); reset role;
    assert false, 'B: close_table_orders_secure deveria recusar à anon na loja com a chave ligada';
  exception when insufficient_privilege then reset role; end;
  set local role anon; perform close_table_orders_secure(n2, 'cash', null); reset role;   -- s2 segue aberta

  r := create_order_secure(m1, s, 'table', null, its, 'garcom', 'Ger213', null, null);
  assert not (r->>'success')::boolean, 'B: pedido no nome do gerente sem prova recusa';
  r := create_order_secure(m1, s, 'table', null, its, 'garcom', 'Ger213', 'tk213gar', null);
  assert not (r->>'success')::boolean, 'B: token do garçom não lança no nome do gerente';
  r := create_order_secure(m1, s, 'table', null, its, 'garcom', 'Gar213', 'tk213gar', null);
  assert (r->>'success')::boolean, 'B: garçom lança no próprio nome: ' || r::text;
  r := create_order_secure(m1, s, 'table', null, its, 'garcom', 'Nome Livre', null, null);
  assert (r->>'success')::boolean, 'B: nome fora da equipe não precisa de prova: ' || r::text;
  r := create_order_secure(m1, s, 'table', null, its, 'cliente', null, null, null);
  assert (r->>'success')::boolean, 'B: cliente do QR segue sem login: ' || r::text;
  r := verify_store_staff_password_secure(s, 'pw-ger');
  v_prova := r->>'prova';
  assert v_prova is not null, 'B: a conferência de senha devolve a prova';
  r := create_order_v3(m1, s, 'table', null, its, 'garcom', 'Ger213', gen_random_uuid(), null, v_prova);
  assert (r->>'success')::boolean, 'B: v3 com a prova do gerente: ' || r::text;
  r := create_order_v3(m1, s, 'table', null, its, 'garcom', 'Dono213', gen_random_uuid(), null, v_prova);
  assert not (r->>'success')::boolean, 'B: prova do gerente não vale para o dono';
  r := create_order_v3(m1, s, 'table', null, its, 'garcom', 'Ger213', gen_random_uuid());
  assert not (r->>'success')::boolean, 'B: v3 do app antigo (sem prova) recusado na loja com a chave ligada';
  r := create_order_v3(n1, s2, 'table', null, its2, 'garcom', 'Ger213b', gen_random_uuid());
  assert (r->>'success')::boolean, 'B: v3 do app antigo na outra loja passa: ' || r::text;

  -- ================= C) desliga: volta tudo na hora =================
  r := definir_trava_loja(s, 'exigir_app_novo', false, 'tk213adm');
  assert (r->>'success')::boolean and not _trava_ligada(s), 'C: desliga';
  perform toggle_service_fee_secure(m1, false);
  r := create_order_v3(m1, s, 'table', null, its, 'garcom', 'Ger213', gen_random_uuid());
  assert (r->>'success')::boolean, 'C: app antigo volta a lançar no nome da equipe: ' || r::text;
  r := move_table_v2(m2, m1, ger);
  assert coalesce(r->>'message','') not like 'Sessão%' and coalesce(r->>'message','') not like 'Sem permissão%', 'C: trocar mesa sem token não é mais recusado por sessão: ' || r::text;
  set local role anon; perform close_table_orders_secure(m4, 'cash', null); reset role;
  assert (select count(*) from travas_loja_historico where store_id = s) = 2, 'C: histórico tem ligar e desligar';

  -- ================= D) quem liga e desliga =================
  assert not has_function_privilege('anon', 'public.definir_trava_loja(uuid,text,boolean,text)', 'execute'), 'D: anon não executa definir_trava_loja';
  assert not has_function_privilege('authenticated', 'public.definir_trava_loja(uuid,text,boolean,text)', 'execute'), 'D: authenticated não executa';
  assert not has_function_privilege('anon', 'public._trava_ligada(uuid,text)', 'execute'), 'D: anon não lê a chave';
  assert not has_table_privilege('anon', 'public.travas_loja', 'select') and not has_table_privilege('anon', 'public.travas_loja', 'update'), 'D: anon não mexe na tabela';
  set local session authorization authenticator;   -- como a API, com a chave de serviço (o único papel com acesso)
  set local role service_role;
  begin perform definir_trava_loja(s, 'exigir_app_novo', true, null); assert false, 'D: sem token deveria recusar'; exception when insufficient_privilege then null; end;
  begin perform definir_trava_loja(s, 'exigir_app_novo', true, 'tk213dono'); assert false, 'D: sessão de loja não liga'; exception when insufficient_privilege then null; end;
  begin perform definir_trava_loja(s, 'exigir_app_novo', true, 'token-falso'); assert false, 'D: token falso não liga'; exception when insufficient_privilege then null; end;
  r := definir_trava_loja(s, 'exigir_app_novo', true, 'tk213adm');
  assert (r->>'success')::boolean, 'D: Master liga';
  reset role; reset session authorization;
  r := definir_trava_loja(s, 'exigir_app_novo', false);          -- conexão direta como supabase_admin
  assert (r->>'success')::boolean and not _trava_ligada(s), 'D: conexão direta ao banco desliga';
  r := definir_trava_loja(s, 'outra_trava', true);
  assert not (r->>'success')::boolean, 'D: trava desconhecida recusa';

  -- ================= E) papéis e histórico =================
  foreach f in array array[
    'public.toggle_service_fee_secure(uuid, boolean, text)', 'public.cancel_order_item_v2(uuid, uuid, text, text, text, text)',
    'public.move_table_v2(uuid, uuid, uuid, text)', 'public.open_cash_shift_secure(uuid, uuid, numeric, text, text)',
    'public.close_cash_shift_secure(uuid, numeric, jsonb, numeric, uuid, text)', 'public.close_table_orders_v2(uuid, text, jsonb, uuid, text)',
    'public.close_table_orders_secure(uuid, text, jsonb)', 'public.create_order_secure(uuid, uuid, text, text, jsonb, text, text, text, text)',
    'public.create_order_v3(uuid, uuid, text, text, jsonb, text, text, uuid, text, text)'] loop
    assert has_function_privilege('anon', f, 'execute') and has_function_privilege('authenticated', f, 'execute'), 'E: o app (anon/authenticated) segue chamando ' || f;
    assert has_function_privilege('service_role', f, 'execute'), 'E: service_role executa ' || f;
  end loop;
  foreach f in array array[
    'public._toggle_service_fee_secure_base(uuid, boolean)', 'public._cancel_order_item_v2_base(uuid, uuid, text, text, text)',
    'public._move_table_v2_base(uuid, uuid, uuid)', 'public._open_cash_shift_secure_base(uuid, uuid, numeric, text)',
    'public._close_cash_shift_secure_213(uuid, numeric, jsonb, numeric, uuid)', 'public._close_table_orders_v2_base(uuid, text, jsonb, uuid, text)',
    'public._close_table_orders_secure_base(uuid, text, jsonb)', 'public._create_order_secure_base(uuid, uuid, text, text, jsonb, text, text)',
    'public._create_order_v3_base(uuid, uuid, text, text, jsonb, text, text, uuid)', 'public._trava_ligada(uuid, text)'] loop
    assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'), 'E: corpo interno fechado para o app: ' || f;
  end loop;
  assert has_function_privilege('service_role', 'public.definir_trava_loja(uuid, text, boolean, text)', 'execute'), 'E: service_role chega ao definir_trava_loja (que confere o Master)';
  -- service_role só lê as duas tabelas da chave
  foreach f in array array['public.travas_loja', 'public.travas_loja_historico'] loop
    assert has_table_privilege('service_role', f, 'select'), 'E: service_role lê ' || f;
    assert not has_table_privilege('service_role', f, 'insert') and not has_table_privilege('service_role', f, 'update')
       and not has_table_privilege('service_role', f, 'delete') and not has_table_privilege('service_role', f, 'truncate'), 'E: service_role não escreve em ' || f;
  end loop;
  assert not has_sequence_privilege('service_role', 'public.travas_loja_historico_id_seq', 'usage'), 'E: service_role não usa o sequence do histórico';
  -- apagar a linha da trava (ou a loja inteira) fica no histórico como desligada
  perform definir_trava_loja(s2, 'exigir_app_novo', true);
  select count(*) into n_hist from travas_loja_historico where store_id = s2;
  delete from travas_loja where store_id = s2 and trava = 'exigir_app_novo';
  assert (select count(*) from travas_loja_historico where store_id = s2) = n_hist + 1, 'E: DELETE da trava é registrado';
  assert (select not ligada_depois and ligada_antes from travas_loja_historico where store_id = s2 order by id desc limit 1), 'E: DELETE registra ligada -> desligada';
  assert not _trava_ligada(s2), 'E: sem linha = desligada';
  -- histórico imutável
  begin update travas_loja_historico set por = 'x' where store_id = s2; assert false, 'E: update do histórico deveria falhar'; exception when insufficient_privilege then null; end;
  begin delete from travas_loja_historico where store_id = s2; assert false, 'E: delete do histórico deveria falhar'; exception when insufficient_privilege then null; end;
  begin truncate travas_loja_historico; assert false, 'E: truncate do histórico deveria falhar'; exception when insufficient_privilege then null; end;
end $$;
rollback;
