import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AREAS } from '../../lib/adminNav'
import { TITULO_DA_TELA, OPERACAO, operacaoEsperada, adminEsperado, planejar, contarVisitas, TAMANHOS, type EntradaLogin } from './visitas.ts'

const TUDO = { menu: true, admin: true, caixa: true, tables: true, counter: true, kitchen: true, bar: true, trocas: true }
const SO_MESAS = { menu: false, admin: false, caixa: false, tables: true, counter: false, kitchen: false, bar: false }
const LOJA_TUDO = { config: { modules: { caixa: true, kitchen_kds: true, bar_kds: true } } }
const totalAbas = AREAS.reduce((s, a) => s + a.abas.length, 0)

test('dono numa loja com tudo ligado: 6 telas de operação abrem e as abas de administração vêm do AREAS', () => {
  const op = operacaoEsperada({ role: 'owner', permissions: TUDO }, LOJA_TUDO)
  assert.deepEqual(op.map((o) => o.chave), ['caixa', 'tables', 'counter', 'kds', 'menu', 'admin'])
  assert.ok(op.every((o) => o.esperado === 'abre'))
  const adm = adminEsperado({ role: 'owner', permissions: TUDO }, LOJA_TUDO)
  assert.equal(adm.length, totalAbas)
  assert.ok(adm.every((a) => a.esperado === 'abre'))
})

test('módulo desligado na loja = tela ausente (não existe no menu), sem permissão com módulo ligado = trancada', () => {
  const semCaixa = operacaoEsperada({ role: 'owner', permissions: TUDO }, { config: {} }) // caixa vem desligado por padrão
  assert.equal(semCaixa.find((o) => o.chave === 'caixa')!.esperado, 'ausente')
  const garcom = operacaoEsperada({ role: 'waiter', permissions: SO_MESAS }, LOJA_TUDO)
  const por = Object.fromEntries(garcom.map((o) => [o.chave, o.esperado]))
  assert.deepEqual(por, { caixa: 'trancada', tables: 'abre', counter: 'trancada', kds: 'trancada', menu: 'trancada', admin: 'trancada' })
})

test('quem não tem Administração não tem abas a visitar; gerente vê Permissões e Exceções, garçom nem chega lá', () => {
  assert.deepEqual(adminEsperado({ role: 'waiter', permissions: SO_MESAS }, LOJA_TUDO), [])
  const ger = adminEsperado({ role: 'manager', permissions: TUDO }, LOJA_TUDO)
  assert.equal(ger.find((a) => a.aba === 'permissoes')!.esperado, 'abre')
  assert.equal(ger.find((a) => a.aba === 'excecoes')!.esperado, 'abre')
})

test('caixa com a matriz padrão: Exceções e Saúde do cardápio trancadas na Administração (quando tem a aba admin)', () => {
  const adm = adminEsperado({ role: 'cashier', permissions: { ...SO_MESAS, admin: true } }, LOJA_TUDO)
  const por = Object.fromEntries(adm.map((a) => [a.aba, a.esperado]))
  assert.equal(por.excecoes, 'trancada')
  assert.equal(por.permissoes, 'trancada')
  assert.equal(por.dashboard, 'abre')
})

test('o número esperado de visitas é calculado: cargos x lojas x tamanhos x telas, mais master e cardápio do cliente', () => {
  const logins: EntradaLogin[] = [
    { cargo: 'dono', loja: 'L1', user: { role: 'owner', permissions: TUDO }, store: LOJA_TUDO },
    { cargo: 'garcom', loja: 'L1', user: { role: 'waiter', permissions: SO_MESAS }, store: LOJA_TUDO },
  ]
  const v = planejar({ logins, lojasCardapio: ['L1', 'L2'], master: true })
  const c = contarVisitas(v)
  const porTamanho = Object.keys(TAMANHOS).length
  const dono = (6 + totalAbas) * porTamanho
  const garcom = 6 * porTamanho
  assert.equal(c.porArea.operacao + c.porArea.administracao, dono + garcom)
  assert.equal(c.porArea.master, porTamanho)
  assert.equal(c.porArea.cardapio, 2 * porTamanho)
  assert.equal(c.total, dono + garcom + porTamanho + 2 * porTamanho)
  assert.equal(new Set(v.map((x) => x.id)).size, v.length, 'ids únicos')
})

test('garçom entra como "tela livre de Mesas" (papel open): só Mesas abre, o resto fica trancado e a Administração não tem abas', () => {
  const por = Object.fromEntries(operacaoEsperada({ role: 'open', permissions: {} }, LOJA_TUDO).map((o) => [o.chave, o.esperado]))
  assert.deepEqual(por, { caixa: 'trancada', tables: 'abre', counter: 'trancada', kds: 'trancada', menu: 'trancada', admin: 'trancada' })
  assert.deepEqual(adminEsperado({ role: 'open', permissions: {} }, LOJA_TUDO), [])
})

test('toda tela de operação tem o título com que a área abre (para provar que a trancada não abriu)', () => {
  for (const o of OPERACAO) assert.ok(TITULO_DA_TELA[o.chave], o.chave)
  assert.ok(TITULO_DA_TELA.kds.test('Produção'))
  assert.ok(TITULO_DA_TELA.kds.test('Monitor do Bar (KDS)'))
  assert.equal(TITULO_DA_TELA.admin.test('Mesas & Comandas'), false)
})
