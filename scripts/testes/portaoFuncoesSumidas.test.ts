// Portão, ticket 05: (a) função que chama função que não existe; (b) plano de volta de cada migration.
// Roda num Postgres descartável em 127.0.0.1 (initdb numa pasta temporária). Sem Postgres instalado, avisa e pula.
// O teste com o esquema real (dump local + migrations 196 a 212) só roda se achar o dump (NORTE_DUMP_VENDAS ou a cópia local da worktree do robô).
// Rodar com: node --test scripts/testes/portaoFuncoesSumidas.test.ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { subirPgTemporario, acharBinarioPg } from '../portao/lib/pgTemporario.mjs';
import { acharFuncoesSumidas, funcoesNovasDaMigration, provarVolta, exigirBancoLocal, psqlJson, psqlExec, psqlArquivo } from '../portao/funcoes-sumidas.mjs';

let pg: any = null;
let n = 0;
const tmp = mkdtempSync(join(tmpdir(), 'portao-testes-'));
const SKIP = { skip: 'sem Postgres instalado (initdb/pg_ctl/psql)' };
let semPg = false;

before(async () => {
  pg = await subirPgTemporario();
  if (!pg) { semPg = true; return; }
  psqlExec(pg.urlAdmin, `create role anon nologin; create role authenticated nologin;`);
});
after(() => { pg?.parar(); rmSync(tmp, { recursive: true, force: true }); });

// Cria um banco novo e aplica o SQL inicial; devolve a URL.
function bancoNovo(sqlInicial = ''): string {
  const nome = `t${++n}`;
  psqlExec(pg.urlAdmin, `create database ${nome}`);
  const url = pg.urlDe(nome);
  if (sqlInicial) psqlExec(url, `set check_function_bodies = off; ${sqlInicial}`);
  return url;
}
function pasta(arquivos: Record<string, string>): string {
  const d = mkdtempSync(join(tmp, 'p-'));
  for (const [nome, sql] of Object.entries(arquivos)) writeFileSync(join(d, nome), sql);
  return d;
}

// ---------- (a) função que chama função sumida ----------

test('acusa a função que chama outra que não existe (caso do close_cash_shift_v2)', { ...(semPg ? SKIP : {}) }, () => {
  if (semPg) return;
  const url = bancoNovo(`
    create function public.close_cash_shift_v2(p uuid) returns jsonb language plpgsql as $$
    begin return _close_cash_shift_secure_base(p); end $$;
  `);
  const r = acharFuncoesSumidas(url);
  assert.equal(r.length, 1);
  assert.equal(r[0].funcao, 'public.close_cash_shift_v2(p uuid)');
  assert.equal(r[0].chama, '_close_cash_shift_secure_base');
});

test('acusa também função em SQL puro e chamada com o schema escrito', () => {
  if (semPg) return;
  const url = bancoNovo(`
    create function public.a() returns int language sql as $$ select sumida_um() $$;
    create function public.b() returns int language plpgsql as $$ begin return public.sumida_dois(1, 2); end $$;
  `);
  const r = acharFuncoesSumidas(url).map((x: any) => `${x.funcao} -> ${x.chama}`).sort();
  assert.deepEqual(r, ['public.a() -> sumida_um', 'public.b() -> public.sumida_dois']);
});

test('banco sem o defeito passa limpo: builtins, tipos, CTE, insert, comentário, texto e função que existe', () => {
  if (semPg) return;
  const url = bancoNovo(`
    create table public.t (id int, nome varchar(20), v numeric(10,2));
    create function public.existe(x int) returns int language sql as $$ select x + 1 $$;
    create function public.limpa(p int) returns jsonb language plpgsql as $$
    declare v_n numeric(10,2); v_t varchar(30);
    begin
      -- sumida_no_comentario(1)
      /* outra_sumida() */
      v_t := 'texto com sumida_no_texto(1) dentro';
      with c(a, b) as (select 1, 2), d as (select existe(p) as e)
      insert into public.t(id, nome, v) select coalesce(a, 0), upper(v_t), greatest(1, 2)::numeric(10,2) from c, d
      where exists (select 1 from unnest(array[1,2]) u(x) where x in (1, 2)) and p between 0 and 10;
      perform pg_sleep(0);
      return jsonb_build_object('ok', true, 'n', (select count(*) from public.t where id in (select generate_series(1, 3))));
    end $$;
    create function public.chama_existe() returns int language plpgsql as $$ begin return existe(1) + public.existe(2); end $$;
  `);
  assert.deepEqual(acharFuncoesSumidas(url), []);
});

test('novas: defeito que já existia antes da migration não reprova; o que ela cria de novo reprova (achado 6)', () => {
  if (semPg) return;
  const velho = `create function public.close_cash_shift_v2(p uuid) returns jsonb language plpgsql as $$ begin return _close_cash_shift_secure_base(p); end $$;`;
  const url = bancoNovo(velho);
  const m = pasta({
    'boa.sql': `create function public.nova_ok() returns int language sql as $$ select 1 $$;`,
    'ruim.sql': `create function public.nova_ruim() returns int language plpgsql as $$ begin return funcao_que_nao_existe(1); end $$;`,
    'volta.sql': `drop function if exists public.nova_ok(); drop function if exists public.nova_ruim();`,
  });
  const ok = funcoesNovasDaMigration(url, join(m, 'boa.sql'), join(m, 'volta.sql'));
  assert.equal(ok.antes.length, 1, 'o defeito antigo é visto antes');
  assert.deepEqual(ok.novos, [], 'e não conta como da migration');
  const ruim = funcoesNovasDaMigration(url, join(m, 'ruim.sql'), join(m, 'volta.sql'));
  assert.deepEqual(ruim.novos.map((x: any) => x.chama), ['funcao_que_nao_existe']);
  assert.equal(acharFuncoesSumidas(url).length, 1, 'o banco termina como começou (voltou)');
  // CLI: PASSOU com aviso / REPROVOU só pelo novo
  const cli = (arq: string) => spawnSync('node', [resolve('scripts/portao/funcoes-sumidas.mjs'), 'novas', '--db', url, '--migration', join(m, arq), '--volta', join(m, 'volta.sql')], { encoding: 'utf8' });
  const a = cli('boa.sql'); assert.equal(a.status, 0, a.stdout + a.stderr); assert.match(a.stdout, /PASSOU/); assert.match(a.stdout, /AVISO.*close_cash_shift_v2/); assert.doesNotMatch(a.stdout, /REPROVOU/);
  const b = cli('ruim.sql'); assert.equal(b.status, 1, b.stdout + b.stderr); assert.match(b.stdout, /REPROVOU[\s\S]*nova_ruim/);
});

test('recusa banco que não é local (127.0.0.1 / localhost / ::1)', () => {
  assert.throws(() => exigirBancoLocal('postgresql://u@185.193.66.240:5432/ntb_vendas'), /127\.0\.0\.1/);
  assert.throws(() => exigirBancoLocal('postgresql://u@db.exemplo.com/x'), /127\.0\.0\.1/);
  assert.throws(() => exigirBancoLocal('postgresql://u@/x?host=185.193.66.240'), /127\.0\.0\.1/);
  assert.throws(() => exigirBancoLocal('postgresql://u@127.0.0.1/x?hostaddr=185.193.66.240'), /127\.0\.0\.1/);
  assert.doesNotThrow(() => exigirBancoLocal('postgresql://u@127.0.0.1:54460/x'));
  assert.doesNotThrow(() => exigirBancoLocal('postgresql://u@localhost/x'));
  assert.doesNotThrow(() => exigirBancoLocal('postgresql://u@[::1]:5432/x'));
});

// ---------- (b) plano de volta ----------

const BASE = `create function public.f() returns int language sql as $$ select 1 $$; grant execute on function public.f() to anon;`;

test('aplicar e voltar deixa funções e permissões idênticas: passa', () => {
  if (semPg) return;
  const url = bancoNovo(BASE);
  const m = pasta({
    '301_nova.sql': `begin; create function public.g() returns int language sql as $$ select 2 $$; grant execute on function public.g() to anon;
      create or replace function public.f() returns int language sql as $$ select 10 $$; revoke execute on function public.f() from anon; commit;`,
  });
  const r = pasta({
    '301_voltar.sql': `begin; drop function public.g();
      create or replace function public.f() returns int language sql as $$ select 1 $$; grant execute on function public.f() to anon; commit;`,
  });
  const res = provarVolta(url, { migrations: m, rollbacks: r, numero: 301 });
  assert.deepEqual(res.problemas, []);
  assert.equal(res.passou, true);
});

test('volta que esquece de devolver a permissão reprova e diz qual função', () => {
  if (semPg) return;
  const url = bancoNovo(BASE);
  const m = pasta({ '302_x.sql': `revoke execute on function public.f() from anon;` });
  const r = pasta({ '302_voltar.sql': `select 1;` });
  const res = provarVolta(url, { migrations: m, rollbacks: r, numero: 302 });
  assert.equal(res.passou, false);
  assert.match(res.problemas.join('\n'), /permiss.*public\.f\(\)/i);
});

test('volta que não devolve o corpo da função reprova', () => {
  if (semPg) return;
  const url = bancoNovo(BASE);
  const m = pasta({ '303_x.sql': `create or replace function public.f() returns int language sql as $$ select 99 $$;` });
  const r = pasta({ '303_voltar.sql': `select 1;` });
  const res = provarVolta(url, { migrations: m, rollbacks: r, numero: 303 });
  assert.equal(res.passou, false);
  assert.match(res.problemas.join('\n'), /definição.*public\.f\(\)/i);
});

test('volta que não apaga a função criada reprova (sobrou função)', () => {
  if (semPg) return;
  const url = bancoNovo(BASE);
  const m = pasta({ '304_x.sql': `create function public.h() returns int language sql as $$ select 3 $$;` });
  const r = pasta({ '304_voltar.sql': `select 1;` });
  const res = provarVolta(url, { migrations: m, rollbacks: r, numero: 304 });
  assert.equal(res.passou, false);
  assert.match(res.problemas.join('\n'), /sobrou.*public\.h\(\)/i);
});

test('migration sem plano de volta reprova', () => {
  if (semPg) return;
  const url = bancoNovo(BASE);
  const m = pasta({ '305_sem_volta.sql': `create function public.k() returns int language sql as $$ select 3 $$;` });
  const r = pasta({});
  const res = provarVolta(url, { migrations: m, rollbacks: r, numero: 305 });
  assert.equal(res.passou, false);
  assert.match(res.problemas.join('\n'), /sem plano de volta/i);
});

test('faixa: aplica e volta cada migration em ordem e avança o banco; uma sem volta reprova só ela', () => {
  if (semPg) return;
  const url = bancoNovo(BASE);
  const m = pasta({
    '311_a.sql': `create function public.a1() returns int language sql as $$ select 1 $$;`,
    '312_b.sql': `create function public.b1() returns int language sql as $$ select a1() $$;`,
    '313_c.sql': `create function public.c1() returns int language sql as $$ select 3 $$;`,
  });
  const r = pasta({ '311_voltar.sql': `drop function public.a1();`, '312_voltar.sql': `drop function public.b1();` });
  const res = provarVolta(url, { migrations: m, rollbacks: r, de: 311, ate: 313 });
  assert.equal(res.passou, false);
  assert.equal(res.problemas.length, 1);
  assert.match(res.problemas[0], /313.*sem plano de volta/i);
  // o banco avançou: as três migrations ficaram aplicadas
  const nomes = psqlJson(url, `select proname from pg_proc where proname in ('a1','b1','c1') order by 1`).map((x: any) => x.proname);
  assert.deepEqual(nomes, ['a1', 'b1', 'c1']);
});

test('migration que dá erro no SQL reprova com a mensagem do banco', () => {
  if (semPg) return;
  const url = bancoNovo(BASE);
  const m = pasta({ '321_x.sql': `select * from tabela_que_nao_existe;` });
  const r = pasta({ '321_voltar.sql': `select 1;` });
  const res = provarVolta(url, { migrations: m, rollbacks: r, numero: 321 });
  assert.equal(res.passou, false);
  assert.match(res.problemas.join('\n'), /tabela_que_nao_existe/);
});

// ---------- CLI ----------

test('CLI: sai com 2 quando o banco não é local e com 1 quando reprova', () => {
  const cli = resolve('scripts/portao/funcoes-sumidas.mjs');
  const ruim = spawnSync(process.execPath, [cli, 'funcoes', '--db', 'postgresql://u@185.193.66.240:5432/ntb_vendas'], { encoding: 'utf8' });
  assert.equal(ruim.status, 2);
  assert.match(ruim.stderr, /127\.0\.0\.1/);
  if (semPg) return;
  const url = bancoNovo(`create function public.a() returns int language sql as $$ select sumida() $$;`);
  const r = spawnSync(process.execPath, [cli, 'funcoes', '--db', url], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /REPROVOU/);
  assert.match(r.stdout, /sumida/);
  const url2 = bancoNovo(BASE);
  const ok = spawnSync(process.execPath, [cli, 'funcoes', '--db', url2], { encoding: 'utf8' });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /PASSOU/);
});

// ---------- esquema real (dump local + migrations 196 a 212) ----------

function acharDump(): string | null {
  if (process.env.NORTE_DUMP_VENDAS && existsSync(process.env.NORTE_DUMP_VENDAS)) return process.env.NORTE_DUMP_VENDAS;
  for (const base of [resolve('.local-data/dump'), resolve('../vendas-robo-teste-etapa1/.local-data/dump')]) {
    // Este teste parte do esquema de ANTES das 196 a 212 (a 196 recusa aplicar sobre o corpo que já é o dela). O backup noturno da produção de hoje
    // (banco.sh refazer) já tem a 196 a 212 aplicadas (menos a 198), então só servem dumps de antes de 01/12/2026, quando o pacote subiu.
    if (existsSync(base)) { const f = readdirSync(base).filter((x) => /^vendas-2.*\.dump$/.test(x) && (x.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? '9999') < '2026-12-01').sort().pop(); if (f) return join(base, f); }
  }
  return null;
}

test('esquema real: 196 a 212 aplicadas passam limpas; sem a base da 198 acusa o close_cash_shift_v2; voltas 196 a 212 idênticas', { timeout: 240000 }, () => {
  const dump = acharDump();
  const pgRestore = acharBinarioPg('pg_restore');
  if (semPg || !dump || !pgRestore) { console.log('  (pulado: sem Postgres ou sem dump local do Vendas)'); return; }
  psqlExec(pg.urlAdmin, `do $$ declare r text; begin foreach r in array array['supabase_admin','authenticator','supabase_storage_admin','supabase_realtime_admin','norte_admin_svc','supabase_auth_admin','dashboard_user','service_role'] loop
    if not exists (select 1 from pg_roles where rolname = r) then execute format('create role %I %s', r, case r when 'supabase_admin' then 'superuser login' when 'service_role' then 'nologin bypassrls' else 'nologin' end); end if; end loop; end $$;`);
  psqlExec(pg.urlAdmin, `create database real_base owner supabase_admin`);
  const url = pg.urlDe('real_base', 'supabase_admin'); // dono como na produção (as permissões padrão do schema dependem de quem cria)
  // só o esquema: nenhum dado de loja entra na cópia de teste
  spawnSync(pgRestore, ['-d', url, '--schema-only', '--no-owner', '--exclude-schema=realtime', '--exclude-schema=_realtime', '--exclude-schema=bkp_*', '--exclude-schema=norte_admin', dump], { encoding: 'utf8' });
  const m = resolve('supabase/migrations'); const r = resolve('supabase/rollbacks');
  psqlArquivo(url, join(m, readdirSync(m).find((x) => x.startsWith('195_'))!)); // a 195 (maquininhas) vem da main e não tem volta aqui; é a base da 212
  // 1) esquema de antes das 196: tem de estar limpo para a comparação valer
  const antes = acharFuncoesSumidas(url);
  // 2) provar aplicar+voltar de cada uma, em ordem; ao fim o banco fica com 196 a 212 aplicadas
  const res = provarVolta(url, { migrations: m, rollbacks: r, de: 196, ate: 212 });
  assert.deepEqual(res.problemas, [], `voltas: ${res.problemas.join('\n')}`);
  assert.deepEqual(acharFuncoesSumidas(url), [], `com 196 a 212 aplicadas não deve sobrar função sumida (antes das 196: ${antes.length})`);
  // 3) o defeito de hoje: a volta da 198 sozinha, com a 205 por cima, deixa close_cash_shift_v2 chamando base que sumiu
  psqlExec(url, readFileSyncUtf8(join(r, '198_voltar.sql')));
  const sumidas = acharFuncoesSumidas(url);
  assert.ok(sumidas.some((x: any) => x.funcao.startsWith('public.close_cash_shift_v2(') && x.chama === '_close_cash_shift_secure_base'), JSON.stringify(sumidas.slice(0, 5)));
});

import { readFileSync } from 'node:fs';
function readFileSyncUtf8(p: string) { return readFileSync(p, 'utf8'); }
