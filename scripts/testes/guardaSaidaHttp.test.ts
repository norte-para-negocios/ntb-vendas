// rodar com: npx tsx --test scripts/testes/guardaSaidaHttp.test.ts
// Guarda de saída da cópia local (ticket 14), parte http.request/http.get/https.get: módulos falsos, sem rede e sem mexer no processo.
import test from 'node:test'
import assert from 'node:assert/strict'
import { envolverHttp, destinoDeChamadaHttp } from '../../lib/bloqueioAmbiente'

const TRAVADO = { NTB_FISCAL_BLOQUEADO: '1', NTB_OMIE_BLOQUEADO: '1' }
function falsos() {
  const chamadas: string[] = []
  const mk = (nome: string) => (...a: unknown[]) => { chamadas.push(nome); return { args: a } }
  const http = { request: mk('http.request'), get: mk('http.get') }
  const https = { request: mk('https.request'), get: mk('https.get') }
  return { http, https, chamadas }
}

test('destinoDeChamadaHttp lê string, URL e opções (opções do 2º argumento sobrepõem)', () => {
  assert.equal(destinoDeChamadaHttp(['http://127.0.0.1:3107/x'], 'http:'), 'http://127.0.0.1:3107/')
  assert.equal(destinoDeChamadaHttp([new URL('http://localhost:54431/rest')], 'http:'), 'http://localhost:54431/')
  assert.equal(destinoDeChamadaHttp([{ hostname: '185.193.66.240', port: 80 }], 'http:'), 'http://185.193.66.240:80/')
  assert.equal(destinoDeChamadaHttp([{ host: 'erp.norteparanegocios.com.br' }], 'https:'), 'https://erp.norteparanegocios.com.br/')
  assert.equal(destinoDeChamadaHttp(['http://127.0.0.1:3107/x', { hostname: 'evil.com' }], 'http:'), 'http://evil.com:3107/')
  assert.equal(destinoDeChamadaHttp([{ socketPath: '/var/run/x.sock' }], 'http:'), null)
  assert.equal(destinoDeChamadaHttp(['não é url'], 'http:'), 'não é url')
})

test('com a trava ligada, http.request e http.get só passam para o Mac, e https.* é sempre recusado', () => {
  const { http, https, chamadas } = falsos()
  envolverHttp(http, https, TRAVADO)
  const r = http.request as (...a: unknown[]) => unknown, g = http.get as (...a: unknown[]) => unknown
  for (const fora of [['http://185.193.66.240/api'], [{ hostname: 'erp.norteparanegocios.com.br', port: 80 }], ['http://127.0.0.1:9999/x'], ['http://localhost.evil.com:3107/'], ['não é url']]) {
    assert.throws(() => r(...fora), /Saída bloqueada na cópia local|inválido/, JSON.stringify(fora))
    assert.throws(() => g(...fora), /Saída bloqueada na cópia local|inválido/, JSON.stringify(fora))
  }
  assert.deepEqual(chamadas, [], 'nada foi enviado nas recusas')
  r('http://127.0.0.1:3107/api/integracao/saldo'); g({ hostname: '127.0.0.1', port: 54431, path: '/rest/v1/x' }); r({ socketPath: '/tmp/x.sock' })
  assert.deepEqual(chamadas, ['http.request', 'http.get', 'http.request'], 'cada chamada local passa uma vez só (sem bloqueio nem chamada duplicada)')
  for (const nome of ['request', 'get'] as const) assert.throws(() => (https[nome] as (...a: unknown[]) => unknown)('https://nfce.svrs.rs.gov.br/ws'), /Saída https bloqueada/)
  assert.equal(chamadas.length, 3)
})

test('sem as travas (produção) o comportamento é o de antes: http.request e http.get passam intactos', () => {
  const { http, https, chamadas } = falsos()
  envolverHttp(http, https, {})
  ;(http.request as (...a: unknown[]) => unknown)('http://185.193.66.240/api')
  ;(http.get as (...a: unknown[]) => unknown)({ hostname: 'erp.norteparanegocios.com.br' })
  assert.deepEqual(chamadas, ['http.request', 'http.get'])
})
