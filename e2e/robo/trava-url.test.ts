import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validarUrlBase, validarAmbienteLocal, validarAmbienteShell, origemPermitida, instalarBloqueioRede, PORTA_VENDAS_LOCAL, type Rota } from './trava-url.ts'

test('aceita localhost e 127.0.0.1 na porta do Vendas local', () => {
  for (const u of ['http://127.0.0.1:3108', 'http://localhost:3108', 'http://127.0.0.1:3108/', 'http://localhost:3108/loja']) assert.equal(validarUrlBase(u).ok, true, u)
  assert.equal(PORTA_VENDAS_LOCAL, 3108)
})

test('recusa host não local, porta errada (inclui o ERP 3107), https e credenciais', () => {
  for (const u of ['https://nortevendas.norteparanegocios.com.br', 'https://testvendase.norteparanegocios.com.br', 'http://185.193.66.240:3108', 'http://127.0.0.1:3107', 'http://127.0.0.1', 'https://127.0.0.1:3108', 'http://u:p@127.0.0.1:3108', '', 'lixo ::: 3108', 'localhost']) {
    assert.equal(validarUrlBase(u).ok, false, u)
  }
})

const ENV_BOM = 'NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54431\nNTB_FISCAL_BLOQUEADO=1\nNTB_OMIE_BLOQUEADO=1\n'

test('.env.local: exige Supabase local E as duas travas ligadas', () => {
  assert.equal(validarAmbienteLocal(ENV_BOM).ok, true)
  assert.equal(validarAmbienteLocal(ENV_BOM.replace('54431', '8100')).ok, false)
  assert.equal(validarAmbienteLocal(ENV_BOM.replace('127.0.0.1', 'testvendase.norteparanegocios.com.br')).ok, false)
  assert.equal(validarAmbienteLocal(ENV_BOM.replace('NTB_FISCAL_BLOQUEADO=1\n', '')).ok, false)
  assert.equal(validarAmbienteLocal(ENV_BOM.replace('NTB_OMIE_BLOQUEADO=1', 'NTB_OMIE_BLOQUEADO=0')).ok, false)
  assert.equal(validarAmbienteLocal('').ok, false)
})

test('shell: variáveis que sobrepõem o .env.local ou desligam trava são recusadas', () => {
  assert.equal(validarAmbienteShell({}, ENV_BOM).ok, true)
  assert.equal(validarAmbienteShell({ NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co' }, ENV_BOM).ok, false)
  assert.equal(validarAmbienteShell({ NTB_FISCAL_BLOQUEADO: '0' }, ENV_BOM).ok, false)
  assert.equal(validarAmbienteShell({ NTB_OMIE_BLOQUEADO: '' }, ENV_BOM).ok, false)
  assert.equal(validarAmbienteShell({ ANTHROPIC_API_KEY: 'sk-x' }, ENV_BOM).ok, false)
})

test('navegador: só o Vendas local e a API local passam; qualquer outro host é abortado e listado', async () => {
  const APP = 'http://127.0.0.1:3108', API = 'http://127.0.0.1:54431'
  assert.equal(origemPermitida(`${APP}/loja`, APP, API), true)
  assert.equal(origemPermitida(`${API}/rest/v1/x`, APP, API), true)
  assert.equal(origemPermitida('data:image/png;base64,AA', APP, API), true)
  for (const u of ['https://fonts.googleapis.com/css', 'http://127.0.0.1:3107/api/x', 'https://nfce.svrs.rs.gov.br/ws', 'https://erp.norteparanegocios.com.br/x', 'nao-e-url']) assert.equal(origemPermitida(u, APP, API), false, u)
  let manipulador: ((r: Rota) => unknown) | undefined
  const bloqueio = await instalarBloqueioRede({ route: (_p, h) => { manipulador = h } }, APP, API)
  const ev: string[] = []
  const rota = (url: string): Rota => ({ request: () => ({ url: () => url }), continue: () => ev.push('continua ' + url), abort: (m) => ev.push(`aborta ${url} ${m}`) })
  manipulador!(rota(`${APP}/loja`))
  manipulador!(rota('https://app.omie.com.br/api/x/'))
  manipulador!(rota('https://app.omie.com.br/api/y/'))
  manipulador!(rota('https://nfce.svrs.rs.gov.br/ws'))
  assert.deepEqual(ev, [`continua ${APP}/loja`, 'aborta https://app.omie.com.br/api/x/ blockedbyclient', 'aborta https://app.omie.com.br/api/y/ blockedbyclient', 'aborta https://nfce.svrs.rs.gov.br/ws blockedbyclient'])
  assert.equal(bloqueio.total(), 3)
  assert.deepEqual(bloqueio.lista(), ['https://app.omie.com.br x2', 'https://nfce.svrs.rs.gov.br x1'])
})
