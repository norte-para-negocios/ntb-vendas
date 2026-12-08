#!/usr/bin/env node
// PORTÃO, passo 3 (ticket 05): funções que chamam funções e plano de volta das migrations.
//
//   node scripts/portao/funcoes-sumidas.mjs funcoes --db <url>
//       Acha toda função (plpgsql ou sql) que chama outra função que não existe no banco.
//       Caso real: close_cash_shift_v2 chama _close_cash_shift_secure_base, que sumiu quando a 198 foi desfeita.
//
//   node scripts/portao/funcoes-sumidas.mjs novas --db <url> --migration <arquivo.sql> [--volta <arquivo.sql>]
//       O que a publicação usa: mede ANTES da migration, aplica, mede DEPOIS, volta (se houver plano) e reprova só o que a migration
//       criou de NOVO. Defeito que já existia na cópia (ex.: close_cash_shift_v2 -> _close_cash_shift_secure_base) sai como AVISO.
//       (O comando `funcoes` puro continua reprovando tudo, para quem quer a lista completa.)
//
//   node scripts/portao/funcoes-sumidas.mjs volta --db <url> --numero 212 [--migrations dir] [--rollbacks dir]
//   node scripts/portao/funcoes-sumidas.mjs volta --db <url> --de 196 --ate 212
//       Prova o plano de volta: tira uma foto das funções (definição completa) e das permissões (grants),
//       aplica supabase/migrations/NNN_*.sql, aplica supabase/rollbacks/NNN_voltar.sql, tira outra foto e compara.
//       Migration sem volta reprova. Com --de/--ate cada migration é aplicada, voltada, comparada e reaplicada,
//       então o banco termina com a faixa toda aplicada (ele precisa começar com tudo antes de --de já aplicado).
//
// Sai com 0 (PASSOU), 1 (REPROVOU) ou 2 (uso errado ou banco que não é local).
// SÓ roda em banco local (127.0.0.1, localhost ou ::1): é sempre uma cópia descartável, nunca a produção.
// O banco informado é ALTERADO (migrations aplicadas): use uma cópia, não o banco que alguém está usando.
import { spawnSync } from 'node:child_process';
import { readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------- psql ----------

function acharPsql() {
  if (process.env.PSQL) return process.env.PSQL;
  for (const p of (process.env.PATH || '').split(':').concat(['/opt/homebrew/opt/postgresql@17/bin', '/opt/homebrew/bin', '/usr/local/bin'])) {
    if (p && existsSync(join(p, 'psql'))) return join(p, 'psql');
  }
  throw new Error('psql não encontrado (instale o cliente do Postgres ou defina PSQL).');
}

export function exigirBancoLocal(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error(`URL do banco inválida (use postgresql://usuario@127.0.0.1:porta/banco): ${url}`); }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const local = ['127.0.0.1', 'localhost', '::1'];
  if (!local.includes(host) || u.searchParams.has('host') || u.searchParams.has('hostaddr') || u.searchParams.has('service')) {
    throw new Error('O portão só roda em banco local (127.0.0.1, localhost ou ::1), sempre numa cópia descartável. Recusado.');
  }
}

function psql(url, args) {
  exigirBancoLocal(url);
  const r = spawnSync(acharPsql(), [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...args], {
    encoding: 'utf8', maxBuffer: 512 * 1024 * 1024,
    env: { ...process.env, PGOPTIONS: '-c client_min_messages=warning', PGSERVICEFILE: '/dev/null', PGHOST: '', PGHOSTADDR: '' },
  });
  if (r.status !== 0) throw new Error((r.stderr || r.error?.message || 'psql falhou').trim());
  return r.stdout;
}

export function psqlExec(url, sql) { psql(url, ['-c', sql]); }
export function psqlArquivo(url, arquivo) { psql(url, ['-f', arquivo]); }
export function psqlJson(url, sql) {
  const saida = psql(url, ['-A', '-t', '-c', `select coalesce(json_agg(t), '[]'::json) from (${sql}) t`]);
  return JSON.parse(saida.trim() || '[]');
}

// ---------- (a) função que chama função sumida ----------

// Palavras da linguagem SQL/plpgsql que aparecem antes de "(" e não são chamada de função.
const PALAVRAS = new Set(`select from where and or not in exists any all some values array row case when then else end cast extract position
  overlay trim substring coalesce nullif greatest least over filter within group order by having limit offset union intersect except with recursive
  lateral as on using join left right inner outer full cross natural insert into update delete set returning default if elsif elseif while loop for
  foreach return perform raise exception notice warning using execute begin declare is between like ilike similar to at time zone interval table only
  conflict do nothing key unique primary references check constraint foreign index create alter drop function returns language security definer
  window partition rows range unbounded preceding following current distinct asc desc nulls first last collate escape analyze verbose format
  call xmlelement xmlforest xmlagg xmlconcat xmlpi xmlroot xmlserialize json_object json_array jsonb_object using then`.split(/\s+/));
// Nomes de tipo escritos com parênteses (varchar(20), numeric(10,2)) além dos que vêm de pg_type.
const TIPOS = new Set('character char varchar varying numeric decimal dec float double precision timestamp timestamptz time timetz bit varbit interval national nchar'.split(' '));
// Palavra que, logo antes do nome, mostra que ele é objeto (tabela, alias, tipo) e não função.
const ANTES_OBJETO = new Set(['into', 'table', 'as', 'references', 'update', 'index', 'view', 'type', 'sequence', 'schema', 'trigger', 'extension', 'domain']);

// Tira comentários, textos entre aspas simples e blocos $tag$...$tag$ (que ficam em branco, mantendo o resto do corpo).
export function limparCorpo(src) {
  let out = ''; let i = 0; const n = src.length;
  while (i < n) {
    const c = src[i]; const d = src[i + 1];
    if (c === '-' && d === '-') { while (i < n && src[i] !== '\n') i++; out += ' '; continue; }
    if (c === '/' && d === '*') { let nivel = 1; i += 2; while (i < n && nivel > 0) { if (src[i] === '/' && src[i + 1] === '*') { nivel++; i += 2; } else if (src[i] === '*' && src[i + 1] === '/') { nivel--; i += 2; } else i++; } out += ' '; continue; }
    if (c === "'") { i++; while (i < n) { if (src[i] === "'" && src[i + 1] === "'") i += 2; else if (src[i] === "'") { i++; break; } else i++; } out += ' '; continue; }
    if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z_0-9]*)?\$/.exec(src.slice(i, i + 64));
      if (m) { const fim = src.indexOf(m[0], i + m[0].length); i = fim < 0 ? n : fim + m[0].length; out += ' '; continue; }
    }
    if (c === '"') { const j = src.indexOf('"', i + 1); const nome = src.slice(i + 1, j < 0 ? n : j); out += `"${nome.replace(/[^A-Za-z0-9_]/g, '_')}"`; i = j < 0 ? n : j + 1; continue; }
    out += c; i++;
  }
  return out;
}

// Chamadas "nome(" ou "schema.nome(" do corpo já limpo. Devolve {schema, nome, antes}.
export function chamadasDoCorpo(limpo) {
  const re = /(?:([A-Za-z_][A-Za-z_0-9]*)\s*\.\s*)?"?([A-Za-z_][A-Za-z_0-9]*)"?\s*\(/g;
  const achados = []; let m;
  while ((m = re.exec(limpo))) {
    const inicio = m.index;
    // palavra anterior (ignorando espaços): ajuda a reconhecer "insert into tabela (", "as alias (" etc.
    const ant = /([A-Za-z_][A-Za-z_0-9]*)\s*$/.exec(limpo.slice(Math.max(0, inicio - 40), inicio));
    // ponto antes do nome sem schema reconhecido (campo de registro, alias.coluna): não é chamada de função solta
    const charAntes = limpo.slice(0, inicio).trimEnd().slice(-1);
    // alias com lista de colunas ("unnest(x) u(a, b)", "tabela t(a, b)"): logo antes vem ")" ou um nome que não é palavra da linguagem
    const aposPonto = m[1] ? '' : charAntes;
    const antesPalavra = ant ? ant[1].toLowerCase() : '';
    const alias = !m[1] && (aposPonto === ')' || (antesPalavra && aposPonto !== '.' && /[A-Za-z0-9_"]/.test(aposPonto) && !PALAVRAS.has(antesPalavra) && !ANTES_OBJETO.has(antesPalavra)));
    // definição de CTE com colunas: "with c(a, b) as ("
    const abre = re.lastIndex - 1; let prof = 0; let fim = abre;
    for (; fim < limpo.length; fim++) { if (limpo[fim] === '(') prof++; else if (limpo[fim] === ')' && --prof === 0) break; }
    const cte = /^\s*as\s+(not\s+materialized\s+|materialized\s+)?\(/i.test(limpo.slice(fim + 1, fim + 60));
    achados.push({ schema: m[1] || null, nome: m[2].toLowerCase(), antes: antesPalavra, depoisDePonto: charAntes === '.', alias, cte });
  }
  return achados;
}

export function acharFuncoesSumidas(url) {
  exigirBancoLocal(url);
  const funcoes = psqlJson(url, `
    select n.nspname as schema, p.proname as nome, pg_get_function_identity_arguments(p.oid) as args, p.prosrc as src
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
     where l.lanname in ('plpgsql', 'sql') and p.prokind in ('f', 'p')
       and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg_toast%'
       and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')`);
  const conhecidas = psqlJson(url, `select distinct n.nspname as schema, p.proname as nome from pg_proc p join pg_namespace n on n.oid = p.pronamespace`);
  const porNome = new Map(); // nome -> schemas onde existe
  for (const f of conhecidas) { const k = f.nome.toLowerCase(); (porNome.get(k) || porNome.set(k, new Set()).get(k)).add(f.schema); }
  const objetos = new Set(psqlJson(url, `select lower(relname) as nome from pg_class union select lower(typname) from pg_type`).map((x) => x.nome));
  const schemas = new Set(psqlJson(url, `select nspname as nome from pg_namespace`).map((x) => x.nome));

  const achados = []; const vistos = new Set();
  for (const f of funcoes) {
    const limpo = limparCorpo(f.src || '');
    for (const c of chamadasDoCorpo(limpo)) {
      if (c.alias || c.cte) continue;
      if (c.depoisDePonto && !c.schema) continue;
      if (c.schema && !schemas.has(c.schema)) continue; // alias.coluna(...) ou outra coisa que não é schema
      if (!c.schema && (PALAVRAS.has(c.nome) || TIPOS.has(c.nome) || ANTES_OBJETO.has(c.antes))) continue;
      const donos = porNome.get(c.nome);
      if (c.schema ? donos?.has(c.schema) : donos) continue; // existe
      if (!c.schema && objetos.has(c.nome)) continue; // tabela, view ou tipo (insert into tabela(cols), tipo(n))
      if (c.schema && objetos.has(c.nome) && !donos) continue;
      const funcao = `${f.schema}.${f.nome}(${f.args})`;
      const chama = c.schema ? `${c.schema}.${c.nome}` : c.nome;
      const chave = `${funcao}|${chama}`;
      if (vistos.has(chave)) continue;
      vistos.add(chave); achados.push({ funcao, chama });
    }
  }
  return achados.sort((a, b) => (a.funcao + a.chama).localeCompare(b.funcao + b.chama));
}

const chaveAchado = (x) => `${x.funcao}|${x.chama}`;

// Mede antes, aplica a migration, mede depois e volta. Devolve {antes, depois, novos}; o banco termina como começou (se há plano de volta).
export function funcoesNovasDaMigration(url, migration, volta) {
  exigirBancoLocal(url);
  const antes = acharFuncoesSumidas(url);
  psqlArquivo(url, migration);
  let depois;
  try { depois = acharFuncoesSumidas(url); }
  finally { if (volta) psqlArquivo(url, volta); }
  const conhecidos = new Set(antes.map(chaveAchado));
  return { antes, depois, novos: depois.filter((x) => !conhecidos.has(chaveAchado(x))) };
}

// ---------- (b) plano de volta ----------

const SQL_FUNCOES = `
  select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as id, pg_get_functiondef(p.oid) as def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where p.prokind in ('f', 'p') and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg_toast%'
     and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')`;
// proacl nulo = permissão padrão (PUBLIC executa): acldefault deixa a comparação honesta.
const SQL_GRANTS = `
  select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as id,
         case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end || ' ' || a.privilege_type || case when a.is_grantable then ' (com grant option)' else '' end as concedido
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
         lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
   where p.prokind in ('f', 'p') and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg_toast%'
     and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')`;

export function fotografar(url) {
  // quebra de linha CRLF x LF não muda o comportamento (corpos vindos do Windows ou do dump) e não conta como diferença
  const funcoes = new Map(psqlJson(url, SQL_FUNCOES).map((x) => [x.id, x.def.replace(/\r\n/g, '\n')]));
  const grants = new Map();
  for (const g of psqlJson(url, SQL_GRANTS)) (grants.get(g.id) || grants.set(g.id, new Set()).get(g.id)).add(g.concedido);
  return { funcoes, grants };
}

export function compararFotos(antes, depois) {
  const problemas = [];
  for (const id of depois.funcoes.keys()) if (!antes.funcoes.has(id)) problemas.push(`sobrou função que não existia antes: ${id}`);
  for (const id of antes.funcoes.keys()) if (!depois.funcoes.has(id)) problemas.push(`função sumiu e não voltou: ${id}`);
  for (const [id, def] of antes.funcoes) if (depois.funcoes.has(id) && depois.funcoes.get(id) !== def) problemas.push(`definição diferente da de antes: ${id}`);
  const ids = new Set([...antes.grants.keys(), ...depois.grants.keys()]);
  for (const id of [...ids].sort()) {
    const a = antes.grants.get(id) || new Set(); const d = depois.grants.get(id) || new Set();
    const faltam = [...a].filter((x) => !d.has(x)); const sobram = [...d].filter((x) => !a.has(x));
    if (faltam.length || sobram.length) problemas.push(`permissões diferentes das de antes em ${id}${faltam.length ? `; faltam: ${faltam.join(', ')}` : ''}${sobram.length ? `; sobram: ${sobram.join(', ')}` : ''}`);
  }
  return problemas;
}

function achar(dir, prefixo, sufixo) {
  if (!existsSync(dir)) return null;
  const f = readdirSync(dir).filter((x) => x.startsWith(`${prefixo}_`) && x.endsWith(sufixo)).sort();
  return f.length ? join(dir, f[0]) : null;
}

// Prova uma migration (opts.numero) ou uma faixa (opts.de a opts.ate). Devolve {passou, problemas, provadas}.
export function provarVolta(url, opts) {
  exigirBancoLocal(url);
  const migrations = opts.migrations || resolve('supabase/migrations');
  const rollbacks = opts.rollbacks || resolve('supabase/rollbacks');
  const faixa = opts.numero != null ? [Number(opts.numero), Number(opts.numero)] : [Number(opts.de), Number(opts.ate)];
  const problemas = []; const provadas = [];
  for (let n = faixa[0]; n <= faixa[1]; n++) {
    const prefixo = String(n).padStart(3, '0');
    const mig = achar(migrations, prefixo, '.sql');
    if (!mig) { if (opts.numero != null) problemas.push(`${prefixo}: migration não encontrada em ${migrations}`); continue; }
    const volta = achar(rollbacks, prefixo, '_voltar.sql');
    const avancar = opts.numero == null; // em faixa o banco termina com tudo aplicado
    try {
      const antes = fotografar(url);
      psqlArquivo(url, mig);
      if (!volta) {
        problemas.push(`${prefixo}: sem plano de volta (esperado ${join(rollbacks, `${prefixo}_voltar.sql`)})`);
        if (opts.numero != null) { provadas.push(n); break; }
        continue; // aplicada fica; segue a faixa
      }
      psqlArquivo(url, volta);
      const depois = fotografar(url);
      for (const p of compararFotos(antes, depois)) problemas.push(`${prefixo}: ${p}`);
      provadas.push(n);
      if (avancar) psqlArquivo(url, mig);
    } catch (e) {
      problemas.push(`${prefixo}: erro ao aplicar ou voltar: ${e.message}`);
      break;
    }
  }
  return { passou: problemas.length === 0, problemas, provadas };
}

// ---------- CLI ----------

function argumentos(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) { if (argv[i].startsWith('--')) a[argv[i].slice(2)] = argv[++i]; else a._.push(argv[i]); }
  return a;
}

function principal() {
  const a = argumentos(process.argv.slice(2));
  const cmd = a._[0];
  const usar = () => { console.error('Uso: funcoes-sumidas.mjs funcoes --db <url> | novas --db <url> --migration <arq> [--volta <arq>] | volta --db <url> (--numero N | --de N --ate M) [--migrations dir] [--rollbacks dir]'); process.exit(2); };
  if (!a.db || !['funcoes', 'volta', 'novas'].includes(cmd)) usar();
  try { exigirBancoLocal(a.db); } catch (e) { console.error(e.message); process.exit(2); }
  if (cmd === 'funcoes') {
    const achados = acharFuncoesSumidas(a.db);
    if (!achados.length) { console.log('PASSOU: nenhuma função chama função que não existe.'); return; }
    console.log('REPROVOU: função chamando função que não existe:');
    for (const x of achados) console.log(`  ${x.funcao} chama ${x.chama}, que não existe no banco`);
    process.exit(1);
  }
  if (cmd === 'novas') {
    if (!a.migration || !existsSync(a.migration) || (a.volta && !existsSync(a.volta))) usar();
    const r = funcoesNovasDaMigration(a.db, a.migration, a.volta);
    for (const x of r.antes) console.log(`  AVISO (já existia antes da migration, fora do veredito): ${x.funcao} chama ${x.chama}, que não existe no banco`);
    if (!r.novos.length) { console.log(`PASSOU: a migration não criou nenhuma função chamando função que não existe (${r.antes.length} defeito(s) já existiam antes).`); return; }
    console.log('REPROVOU: a migration criou função chamando função que não existe:');
    for (const x of r.novos) console.log(`  ${x.funcao} chama ${x.chama}, que não existe no banco`);
    process.exit(1);
  }
  if (a.numero == null && !(a.de != null && a.ate != null)) usar();
  const r = provarVolta(a.db, { numero: a.numero, de: a.de, ate: a.ate, migrations: a.migrations, rollbacks: a.rollbacks });
  if (r.passou) { console.log(`PASSOU: aplicar e voltar deixou funções e permissões idênticas (${r.provadas.map((n) => String(n).padStart(3, '0')).join(', ')}).`); return; }
  console.log('REPROVOU: plano de volta:');
  for (const p of r.problemas) console.log(`  ${p}`);
  process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { principal(); } catch (e) { console.error(e.message); process.exit(2); }
}
