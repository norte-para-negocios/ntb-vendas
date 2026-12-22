// Utilitários compartilhados do portão de deploy (scripts/e2e). Sem dependência além de node, supabase-js e playwright-core.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const ZZ = 'f33b4310-ff0a-487c-a3b1-62acd0a58850';
export const DONANA = '88cbe990-1542-4f6f-b2a8-c0d3db22e10a';
export const LOJAS_PERMITIDAS = new Set([ZZ, DONANA]);
export const SERTAO_ID = '4f8a9e1a-6c3d-4b2e-9f7a-8e5c1d2b3a90';
export const PLAYWRIGHT_CORE = [process.env.PLAYWRIGHT_CORE, path.join(RAIZ, 'node_modules/playwright-core'), `${process.env.HOME}/Projects/CRM - CASA FIAES/node_modules/playwright-core`]
  .find((p) => p && fs.existsSync(p)) ?? 'playwright-core';

export function carregarEnv() {
  const env = {};
  for (const arq of ['.env.local']) {
    const p = path.join(RAIZ, arq);
    if (!fs.existsSync(p)) continue;
    for (const linha of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = linha.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
      if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
    }
  }
  return env;
}

export async function carregarPlaywright() {
  const require = createRequire(import.meta.url);
  try { return require(PLAYWRIGHT_CORE); } catch { /* tenta o import ESM */ }
  const mod = await import(pathToFileURL(path.join(PLAYWRIGHT_CORE, 'index.js')).href);
  return mod.default ?? mod;
}

// Senha aleatória (nunca impressa). Letras+dígitos, 14 caracteres, única o bastante para a regra de senha única da loja.
export const senhaAleatoria = () => 'Q' + crypto.randomBytes(9).toString('base64url').replace(/[-_]/g, 'x') + '7';

// O portão roda SÓ na cópia local. Até 21/12/2026 o psql daqui ia sempre para a PRODUÇÃO por ssh, enquanto o app testado usava o
// banco do .env.local: os usuários do teste nasciam na produção (e sobraram lá) e o login do teste falhava na cópia.
export function exigirBancoLocal(env = carregarEnv()) {
  let host = '';
  try { host = new URL(env.NEXT_PUBLIC_SUPABASE_URL ?? '').hostname; } catch { /* sem endereço: recusa abaixo */ }
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error(`RECUSADO: o portão só roda na cópia local (127.0.0.1) e o .env.local aponta para "${host || 'nada'}". Gere com scripts/local/gerar-env.mjs.`);
  }
}

const CONTEINER = `${process.env.NTB_PILHA || 'ntb-vendas-local'}-db`;
const PORTA_PG = process.env.NTB_PORTA_PG || '54430';
let conteinerConferido = false;

// psql no Postgres da CÓPIA LOCAL. O SQL vai por stdin (nunca aparece em ps nem em log).
export function psql(sql) {
  exigirBancoLocal();
  if (!conteinerConferido) {
    const porta = spawnSync('docker', ['port', CONTEINER, '5432/tcp'], { encoding: 'utf8' });
    if (!(porta.stdout ?? '').split('\n').includes(`127.0.0.1:${PORTA_PG}`)) throw new Error(`RECUSADO: o banco local ${CONTEINER} não está em 127.0.0.1:${PORTA_PG}. Ligue com "colima start" e scripts/local/local.sh.`);
    conteinerConferido = true;
  }
  const r = spawnSync('docker', ['exec', '-i', CONTEINER, 'sh', '-c', 'PGPASSWORD="$POSTGRES_PASSWORD" psql -h 127.0.0.1 -U supabase_admin -d ntb_vendas -v ON_ERROR_STOP=1 -At -F "|"'], { input: sql, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`psql local falhou: ${(r.stderr || '').trim().slice(0, 400)}`);
  return r.stdout;
}

// Devolve linhas como objetos (via jsonb_agg, uma linha só).
export function consulta(sql) {
  const out = psql(`select coalesce(jsonb_agg(t), '[]'::jsonb)::text from (${sql.replace(/;\s*$/, '')}) t;`).trim();
  const ultima = out.split('\n').filter(Boolean).pop() || '[]';
  return JSON.parse(ultima);
}
export const esc = (s) => String(s).replace(/'/g, "''");
