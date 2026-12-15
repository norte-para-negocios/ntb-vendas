// rodar com: npx tsx --test scripts/testes/autorizarGerente.test.ts
// Ticket 01 do desconto-gerente (migration 215): autorizar_gerente_secure e a volta 215_voltar.sql.
// Parte 1 (sempre): confere o texto da migration (só aditiva, grants, RLS). Parte 2: roda a SQL num banco DESCARTÁVEL
// criado a partir do instantâneo da cópia local (contêiner ntb-vendas-local-db, 127.0.0.1) e apaga no fim. Sem a cópia local, a parte 2 é pulada.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const raiz = process.cwd();
const mig = readFileSync(join(raiz, 'supabase/migrations/215_autorizacao_do_gerente.sql'), 'utf8');
const volta = readFileSync(join(raiz, 'supabase/rollbacks/215_voltar.sql'), 'utf8');
const semComentarios = (s: string) => s.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

test('215 é só aditiva: cria tabela e função nova, não mexe em função, grant ou coluna existente', () => {
  const sql = semComentarios(mig);
  assert.match(sql, /create table if not exists public\.autorizacoes_gerente/);
  assert.match(sql, /alter table public\.autorizacoes_gerente enable row level security/);
  assert.doesNotMatch(sql, /create policy/i);
  assert.match(sql, /create or replace function public\.autorizar_gerente_secure\(/);
  assert.match(sql, /grant execute on function public\.autorizar_gerente_secure\(uuid, text, text, text, numeric, text, text\) to anon, authenticated/);
  assert.doesNotMatch(sql, /alter table public\.(?!autorizacoes_gerente)/i);
  assert.doesNotMatch(sql, /drop (function|table|column)/i);
  // o único update é o contador de tentativas de store_users, igual ao login
  const updates = [...sql.matchAll(/^\s*update (\w+)/gim)].map((m) => m[1]);
  assert.deepEqual([...new Set(updates)], ['store_users']);
});

test('215_voltar apaga só o que a 215 criou', () => {
  const sql = semComentarios(volta);
  assert.match(sql, /begin;/);
  assert.match(sql, /commit;/);
  assert.match(sql, /drop function if exists public\.autorizar_gerente_secure\(uuid, text, text, text, numeric, text, text\)/);
  assert.match(sql, /drop table if exists public\.autorizacoes_gerente/);
});

const CONTEINER = 'ntb-vendas-local-db';
const BASE = 'ntb_vendas_contrato_base';
const BANCO = 'ntb_t215_teste';
function psql(db: string, sql: string, args: string[] = []): string {
  return execFileSync('docker', ['exec', '-i', CONTEINER, 'psql', '-h', '127.0.0.1', '-U', 'supabase_admin', '-d', db, '-v', 'ON_ERROR_STOP=1', '-tA', ...args], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
function temBanco(): boolean {
  try {
    return psql('postgres', `select 1 from pg_database where datname='${BASE}'`) === '1';
  } catch {
    return false;
  }
}

test('RPC no banco local descartável', { skip: !temBanco() && 'cópia local do banco (Docker) não está no ar; SQL não executada' }, () => {
  psql('postgres', `drop database if exists ${BANCO}`);
  psql('postgres', `create database ${BANCO} template ${BASE}`);
  try {
    const q = (sql: string) => psql(BANCO, sql);
    const j = (sql: string) => JSON.parse(q(sql)) as Record<string, unknown>;

    // antes da 215: assinaturas e grants que o app antigo usa (retrato para comparar depois)
    const retrato = () => q(`select string_agg(p.oid::regprocedure::text || ':' || coalesce(p.proacl::text,'') || ':' || md5(pg_get_functiondef(p.oid)), E'\\n' order by p.oid::regprocedure::text) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname <> 'autorizar_gerente_secure'`);
    const antes = retrato();
    q(mig);
    assert.equal(retrato(), antes, 'nenhuma função existente mudou (corpo nem grant)');

    const [lojaA, lojaB] = q(`select id from stores where coalesce(is_active,true) order by created_at limit 2`).split('\n');
    assert.ok(lojaA && lojaB, 'duas lojas no instantâneo');
    const ins = (loja: string, nome: string, email: string, role: string, perms = '{}') =>
      q(`insert into store_users (store_id, name, email, password, role, permissions) values ('${loja}', '${nome}', '${email}', 'senha-${email}', '${role}', '${perms}'::jsonb) returning id`).split('\n')[0];
    const gerente = ins(lojaA, 'Gerente Teste', 'ger@t215.test', 'manager');
    const dono = ins(lojaA, 'Dona Teste', 'dono@t215.test', 'owner');
    const caixa = ins(lojaA, 'Caixa Teste', 'cx@t215.test', 'cashier');
    ins(lojaA, 'Garcom Teste', 'gar@t215.test', 'waiter');
    ins(lojaA, 'Admin Por Permissao', 'adm@t215.test', 'cashier', '{"admin": true}');
    ins(lojaA, 'Aberto Teste', 'aberto@t215.test', 'open', '{"admin": true}');
    ins(lojaB, 'Gerente Outra Loja', 'gerb@t215.test', 'manager');

    const chamar = (loja: string, email: string, senha: string, acao = 'DESCONTO', valor = '12.5', motivo = 'Sócio', token = 'null') =>
      j(`select public.autorizar_gerente_secure('${loja}', '${email}', '${senha}', '${acao}', ${valor}, '${motivo}', ${token})::text`);
    const MSG = 'E-mail ou senha incorretos, ou a pessoa não é gerente.';

    // gerente certo
    const ok = chamar(lojaA, 'ger@t215.test', 'senha-ger@t215.test');
    assert.equal(ok.success, true);
    assert.equal(ok.gerente_nome, 'Gerente Teste');
    assert.equal(ok.gerente_id, gerente);
    assert.ok(typeof ok.autorizacao_id === 'string');
    const linha = q(`select acao||'|'||valor||'|'||motivo||'|'||gerente_id||'|'||store_id||'|'||(usado_em is null) from autorizacoes_gerente where id='${ok.autorizacao_id}'`);
    assert.equal(linha, `DESCONTO|12.50|Sócio|${gerente}|${lojaA}|true`);

    // por nome, com maiúscula e espaços; cortesia; dono; admin por permissão
    assert.equal(chamar(lojaA, '  GERENTE   teste ', 'senha-ger@t215.test', 'cortesia').success, true);
    assert.equal(chamar(lojaA, 'dono@t215.test', 'senha-dono@t215.test', 'CORTESIA', 'null', '').gerente_nome, 'Dona Teste');
    assert.equal(chamar(lojaA, 'adm@t215.test', 'senha-adm@t215.test').success, true);

    // quem pediu (sessão do caixa) fica gravado; token inválido ou de outra loja não derruba a liberação
    q(`insert into sessoes_app (token, tipo, user_id, store_id) values ('tk-caixa-215', 'loja', '${caixa}', '${lojaA}')`);
    const comTk = chamar(lojaA, 'ger@t215.test', 'senha-ger@t215.test', 'DESCONTO', '1', 'x', `'tk-caixa-215'`);
    assert.equal(q(`select solicitante_id from autorizacoes_gerente where id='${comTk.autorizacao_id}'`), caixa);
    const semTk = chamar(lojaA, 'ger@t215.test', 'senha-ger@t215.test', 'DESCONTO', '1', 'x', `'token-que-nao-existe'`);
    assert.equal(semTk.success, true);
    assert.equal(q(`select coalesce(solicitante_id::text,'nulo') from autorizacoes_gerente where id='${semTk.autorizacao_id}'`), 'nulo');

    // garçom com a senha certa, caixa sem permissão, modo Aberto: recusados com a mesma mensagem
    for (const [e, s] of [['gar@t215.test', 'senha-gar@t215.test'], ['cx@t215.test', 'senha-cx@t215.test'], ['aberto@t215.test', 'senha-aberto@t215.test']]) {
      const r = chamar(lojaA, e, s);
      assert.equal(r.success, false, e);
      assert.equal(r.message, MSG, e);
      assert.equal(r.autorizacao_id, undefined);
    }

    // senha errada e e-mail inexistente: MESMA resposta (não revela se o e-mail existe)
    const errada = chamar(lojaA, 'dono@t215.test', 'errada');
    const inexistente = chamar(lojaA, 'ninguem@t215.test', 'errada');
    assert.deepEqual(errada, { success: false, message: MSG });
    assert.deepEqual(inexistente, errada);

    // loja errada: gerente da loja B não libera na loja A, e o da A não libera na B
    assert.deepEqual(chamar(lojaA, 'gerb@t215.test', 'senha-gerb@t215.test'), errada);
    assert.deepEqual(chamar(lojaB, 'ger@t215.test', 'senha-ger@t215.test'), errada);
    assert.equal(chamar(lojaB, 'gerb@t215.test', 'senha-gerb@t215.test').success, true);

    // entradas inválidas
    assert.equal(chamar(lojaA, 'ger@t215.test', 'senha-ger@t215.test', 'OUTRA').success, false);
    assert.equal(chamar(lojaA, 'ger@t215.test', 'senha-ger@t215.test', 'DESCONTO', '-1').success, false);
    assert.equal(chamar(lojaA, '', 'x').success, false);
    assert.equal(j(`select public.autorizar_gerente_secure(null, 'ger@t215.test', 'x', 'DESCONTO')::text`).success, false);

    // tentativas e bloqueio: 5 erros bloqueiam; com o bloqueio, nem a senha certa passa; erro de garçom/loja errada não bloqueia o gerente
    assert.equal(q(`select login_attempts from store_users where id='${dono}'`), '1'); // o "errada" de cima
    for (let i = 0; i < 4; i++) assert.equal(chamar(lojaA, 'dono@t215.test', 'errada').success, false);
    assert.equal(q(`select (login_locked_until > now()) from store_users where id='${dono}'`), 't');
    const bloq = chamar(lojaA, 'dono@t215.test', 'senha-dono@t215.test');
    assert.equal(bloq.success, false);
    assert.equal(bloq.locked, true);
    // senha certa zera o contador
    chamar(lojaA, 'ger@t215.test', 'errada');
    assert.equal(q(`select login_attempts from store_users where id='${gerente}'`), '1');
    chamar(lojaA, 'ger@t215.test', 'senha-ger@t215.test');
    assert.equal(q(`select login_attempts from store_users where id='${gerente}'`), '0');

    // privilégios: anon chama a função, não lê nem escreve a tabela; função de login segue com os mesmos argumentos
    assert.equal(q(`select has_function_privilege('anon', 'public.autorizar_gerente_secure(uuid,text,text,text,numeric,text,text)', 'execute')`), 't');
    assert.equal(q(`select has_function_privilege('authenticated', 'public.autorizar_gerente_secure(uuid,text,text,text,numeric,text,text)', 'execute')`), 't');
    assert.equal(q(`select has_table_privilege('anon', 'public.autorizacoes_gerente', 'select') or has_table_privilege('anon', 'public.autorizacoes_gerente', 'insert')`), 'f');
    assert.equal(q(`select relrowsecurity from pg_class where oid='public.autorizacoes_gerente'::regclass`), 't');
    assert.equal(q(`select count(*) from pg_policy where polrelid='public.autorizacoes_gerente'::regclass`), '0');
    q(`set role anon; select public.autorizar_gerente_secure('${lojaA}', 'x', 'y', 'DESCONTO')`);
    assert.throws(() => q(`set role anon; select count(*) from autorizacoes_gerente`));
    q(`select public.authenticate_store_user_secure('ger@t215.test', 'senha-ger@t215.test', '${lojaA}')`);

    // reaplicar a 215 é inofensivo; a volta devolve o esquema ao que era
    q(mig);
    q(volta);
    assert.equal(q(`select count(*) from pg_proc where proname='autorizar_gerente_secure'`), '0');
    assert.equal(q(`select to_regclass('public.autorizacoes_gerente') is null`), 't');
    assert.equal(retrato(), antes, 'depois da volta, todas as funções iguais às de antes');
  } finally {
    psql('postgres', `drop database if exists ${BANCO}`);
  }
});
