import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { verificarTravaLocal, protegerNavegador } from './trava.ts'
import type { Rota } from './trava-url.ts'

function raizCom(env: string | null): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'trava-vendas-'))
  if (env !== null) fs.writeFileSync(path.join(d, '.env.local'), env)
  return d
}
const BOM = 'NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54431\nNTB_FISCAL_BLOQUEADO=1\nNTB_OMIE_BLOQUEADO=1\n'

test('trava aprova só com URL local + .env.local local com as duas travas', () => {
  assert.equal(verificarTravaLocal(raizCom(BOM), { urlBase: 'http://127.0.0.1:3108', env: {} }).ok, true)
})
test('trava recusa URL de produção, .env.local ausente, sem trava fiscal e com variável de shell divergente', () => {
  assert.equal(verificarTravaLocal(raizCom(BOM), { urlBase: 'https://nortevendas.norteparanegocios.com.br', env: {} }).ok, false)
  assert.equal(verificarTravaLocal(raizCom(null), { urlBase: 'http://127.0.0.1:3108', env: {} }).ok, false)
  assert.equal(verificarTravaLocal(raizCom(BOM.replace('NTB_FISCAL_BLOQUEADO=1\n', '')), { urlBase: 'http://127.0.0.1:3108', env: {} }).ok, false)
  assert.equal(verificarTravaLocal(raizCom(BOM), { urlBase: 'http://127.0.0.1:3108', env: { NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co' } }).ok, false)
})
test('lista de bloqueadas é salva por rodada em .local-data/robo/<rodada>/', async () => {
  const raiz = raizCom(BOM)
  let h: ((r: Rota) => unknown) | undefined
  const p = await protegerNavegador({ route: (_x, f) => { h = f } }, raiz, 'rodada-teste', 'http://127.0.0.1:3108')
  h!({ request: () => ({ url: () => 'https://app.omie.com.br/api/x/' }), continue: () => 0, abort: () => 0 })
  p.salvar('dono.sertao')
  assert.equal(fs.readFileSync(path.join(raiz, '.local-data', 'robo', 'rodada-teste', 'externos-bloqueados.txt'), 'utf8'), 'dono.sertao: https://app.omie.com.br x1\n')
})

test('exigirCopiaLimpa: recusa sem a marca, aceita com ela, recusa se a consulta falha', async () => {
  const { exigirCopiaLimpa, MSG_SEM_MARCA_LIMPA } = await import('./base.ts')
  await assert.rejects(() => exigirCopiaLimpa(async () => ({ rows: [] })), { message: MSG_SEM_MARCA_LIMPA })
  await assert.rejects(() => exigirCopiaLimpa(async () => { throw new Error('relation "ntb_local.copia_limpa" does not exist') }), { message: MSG_SEM_MARCA_LIMPA })
  await exigirCopiaLimpa(async (sql) => { assert.match(sql, /ntb_local\.copia_limpa/); return { rows: [{ ok: 1 }] } })
})

test('limpar-segredos.sql é uma transação única e grava a marca antes do commit', async () => {
  const fs = await import('node:fs')
  const sql = fs.readFileSync(new URL('../../scripts/local/limpar-segredos.sql', import.meta.url), 'utf8')
  const linhas = sql.split('\n').filter((l) => !l.trim().startsWith('--') && l.trim())
  assert.equal(linhas[0].trim(), 'begin;')
  assert.equal(linhas[linhas.length - 1].trim(), 'commit;')
  assert.ok(sql.indexOf('create table if not exists ntb_local.copia_limpa') > sql.indexOf('update public.universal_users'), 'a marca vem depois de todas as limpezas')
})
