// Prova scripts/portao/exportar-versoes-em-loja.sh num Postgres descartável (127.0.0.1) e o conferir-versoes.mjs.
// NUNCA toca produção: --producao só é provado com host inválido (recusa antes de qualquer ssh).
// Rodar com: node --test scripts/testes/exportarVersoes.test.ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { subirPgTemporario, acharBinarioPg } from '../portao/lib/pgTemporario.mjs';
import { psqlExec, psqlJson } from '../portao/funcoes-sumidas.mjs';
import { validarArquivoVersoes } from '../portao/conferir-versoes.mjs';

const EXPORTAR = resolve('scripts/portao/exportar-versoes-em-loja.sh');
let pg: any = null;
const tmp = mkdtempSync(join(tmpdir(), 'exportar-versoes-'));
before(async () => {
  pg = await subirPgTemporario();
  if (!pg) return;
  psqlExec(pg.urlAdmin, 'create database lojas');
  psqlExec(pg.urlDe('lojas'), `
    create table stores (id uuid primary key, name text);
    create table app_instances (store_id uuid not null, machine text not null, platform text not null default 'windows', app_version text not null, last_seen_at timestamptz not null default now(), primary key (store_id, machine));
    insert into stores values ('00000000-0000-0000-0000-000000000001', 'Joy'), ('00000000-0000-0000-0000-000000000002', 'Sertão');
    insert into app_instances values
      ('00000000-0000-0000-0000-000000000001', 'PC1', 'windows', '1.2.121', now()),
      ('00000000-0000-0000-0000-000000000001', 'PC2', 'windows', '1.2.121', now() - interval '1 day'),
      ('00000000-0000-0000-0000-000000000002', 'PC1', 'windows', '1.2.115', now() - interval '2 days'),
      ('00000000-0000-0000-0000-000000000002', 'Android-AB12CD', 'android', '1.0.55', now()),
      ('00000000-0000-0000-0000-000000000002', 'VELHO', 'windows', '1.0.1', now() - interval '90 days');`);
});
after(() => { pg?.parar(); rmSync(tmp, { recursive: true, force: true }); });
const psqlBin = acharBinarioPg('psql') ?? '';
const rodar = (args: string[], env: Record<string, string> = {}) => spawnSync('bash', [EXPORTAR, ...args], { encoding: 'utf8', env: { ...process.env, PSQL: psqlBin, ...env } });

test('exporta versão x loja (Windows e Android), tira o que sumiu há mais de 30 dias, e o arquivo vale na conferência', () => {
  if (!pg) return;
  const saida = join(tmp, 'versoes.json');
  const r = rodar(['--local', pg.urlDe('lojas'), '--saida', saida]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const c = JSON.parse(readFileSync(saida, 'utf8'));
  assert.equal(c.fonte, 'app_instances');
  assert.ok(Math.abs(Date.now() - Date.parse(c.geradoEm)) < 60000, 'geradoEm é agora');
  assert.deepEqual(c.versoes.map((v: any) => `${v.platform} ${v.app_version} ${v.loja}`), ['android 1.0.55 Sertão', 'windows 1.2.115 Sertão', 'windows 1.2.121 Joy']);
  assert.deepEqual(validarArquivoVersoes(c), []);
  // computadores de cada loja, para o portão dizer QUAL máquina segura a publicação
  assert.deepEqual(c.versoes.find((v: any) => v.loja === 'Joy').maquinas, ['PC1', 'PC2']);
  assert.deepEqual(c.versoes.find((v: any) => v.loja === 'Sertão' && v.platform === 'android').maquinas, ['Android-AB12CD']);
  assert.ok(Date.parse(c.versoes[0].visto) > 0);
});

test('não altera nada no banco (somente leitura)', () => {
  if (!pg) return;
  const antes = psqlJson(pg.urlDe('lojas'), 'select count(*) as n, max(last_seen_at) as m from app_instances');
  rodar(['--local', pg.urlDe('lojas'), '--saida', join(tmp, 'v2.json')]);
  assert.deepEqual(psqlJson(pg.urlDe('lojas'), 'select count(*) as n, max(last_seen_at) as m from app_instances'), antes);
});

test('banco vazio na janela: não grava arquivo (lista vazia aprovaria qualquer migration)', () => {
  if (!pg) return;
  psqlExec(pg.urlAdmin, 'create database vazio'); psqlExec(pg.urlDe('vazio'), 'create table stores (id uuid primary key, name text); create table app_instances (store_id uuid, machine text, platform text, app_version text, last_seen_at timestamptz);');
  const saida = join(tmp, 'vazio.json');
  const r = rodar(['--local', pg.urlDe('vazio'), '--saida', saida]);
  assert.equal(r.status, 1, r.stdout + r.stderr); assert.ok(!existsSync(saida));
});

test('recusas: banco que não é local, host do ssh inválido, uso errado', () => {
  assert.equal(rodar(['--local', 'postgresql://u@185.193.66.240:5432/ntb_vendas']).status, 2);
  assert.equal(rodar(['--local', 'postgresql://u@127.0.0.1:5432/x?host=185.193.66.240']).status, 2);
  const h = rodar(['--producao', '--saida', join(tmp, 'p.json')], { PUBLICAR_SSH_HOST: '-oProxyCommand=touch /tmp/pwn' });
  assert.equal(h.status, 2, h.stdout + h.stderr); assert.ok(!existsSync(join(tmp, 'p.json')));
  assert.equal(rodar([]).status, 2); assert.equal(rodar(['--local']).status, 2); assert.equal(rodar(['--local', 'x', '--dias', 'abc']).status, 2);
});

test('conferir-versoes: simulada, velha, futura, sem fonte, lista solta e vazia são recusadas; a boa passa', () => {
  const boa = { geradoEm: new Date().toISOString(), fonte: 'app_instances', versoes: [{ platform: 'windows', app_version: '1.2.121', loja: 'Joy' }] };
  assert.deepEqual(validarArquivoVersoes(boa), []);
  assert.match(validarArquivoVersoes({ ...boa, fonte: 'simulada' })[0], /simulada/);
  assert.match(validarArquivoVersoes({ ...boa, geradoEm: new Date(Date.now() - 25 * 3600e3).toISOString() })[0], /velha/);
  assert.deepEqual(validarArquivoVersoes({ ...boa, geradoEm: new Date(Date.now() - 23 * 3600e3).toISOString() }), []);
  assert.match(validarArquivoVersoes({ ...boa, geradoEm: new Date(Date.now() + 3 * 3600e3).toISOString() })[0], /futuro/);
  assert.match(validarArquivoVersoes({ geradoEm: boa.geradoEm, versoes: boa.versoes })[0], /fonte/);
  assert.match(validarArquivoVersoes(boa.versoes)[0], /formato antigo/);
  assert.match(validarArquivoVersoes({ ...boa, versoes: [] }).join(), /vazio/);
  assert.match(validarArquivoVersoes({ ...boa, versoes: [{ platform: 'windows', loja: 'Joy' }] }).join(), /sem versão/);
  // o arquivo do repositório hoje é simulado
  const repo = JSON.parse(readFileSync(resolve('contratos/versoes-em-loja.json'), 'utf8'));
  assert.equal(repo.fonte, 'simulada'); assert.notDeepEqual(validarArquivoVersoes(repo), []);
});
