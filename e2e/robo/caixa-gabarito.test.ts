// Testes do gabarito do caixa (ticket 19). Valores esperados montados À MÃO, da regra em palavras (ver cabeçalho de caixa-gabarito.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resumoDoTurno, liquidoDaConta, diferencaDoCaixa, type ContaPaga, type MovimentoCaixa } from './caixa-gabarito.ts'

const T1 = { id: 't1', operador: 'Ana', fundoCent: 10000 }
const conta = (o: Partial<ContaPaga> & Pick<ContaPaga, 'formas' | 'totalCent'>): ContaPaga => ({ id: Math.random().toString(36), turno: 't1', operador: 'Ana', ...o })

test('troco: conta de R$ 46,20 paga com R$ 50,00 em dinheiro entra no caixa como R$ 46,20 (o troco de R$ 3,80 volta ao cliente)', () => {
  const c = conta({ totalCent: 4620, formas: [{ forma: 'dinheiro', valorCent: 5000 }] })
  assert.deepEqual(liquidoDaConta(c), [{ forma: 'dinheiro', valorCent: 4620 }])
  const r = resumoDoTurno(T1, [c], [])
  assert.equal(r.porForma.dinheiro, 4620)
  assert.equal(r.vendidoCent, 4620)
  assert.equal(r.dinheiroEsperadoCent, 10000 + 4620) // fundo 100,00 + 46,20
})

test('troco só sai do dinheiro: R$ 80,00 = crédito 30,00 + PIX 20,00 + dinheiro 50,00 -> dinheiro líquido 30,00; crédito e PIX intactos', () => {
  const c = conta({ totalCent: 8000, formas: [{ forma: 'credito', bandeira: 'visa', valorCent: 3000 }, { forma: 'pix', valorCent: 2000 }, { forma: 'dinheiro', valorCent: 5000 }] })
  const r = resumoDoTurno(T1, [c], [])
  assert.deepEqual(r.porForma, { credito: 3000, pix: 2000, dinheiro: 3000 })
  assert.deepEqual(r.porCartao, { 'credito|visa': 3000 })
  assert.equal(r.vendidoCent, 8000)
})

test('sangria e suprimento mexem só no dinheiro esperado: fundo 100,00 + vendas em dinheiro 60,00 - sangria 40,00 + suprimento 25,00 = 145,00', () => {
  const c = conta({ totalCent: 6000, formas: [{ forma: 'dinheiro', valorCent: 6000 }] })
  const mov: MovimentoCaixa[] = [{ turno: 't1', tipo: 'sangria', valorCent: 4000 }, { turno: 't1', tipo: 'suprimento', valorCent: 2500 }]
  const r = resumoDoTurno(T1, [c], mov)
  assert.equal(r.sangriaCent, 4000)
  assert.equal(r.suprimentoCent, 2500)
  assert.equal(r.dinheiroEsperadoCent, 14500)
  assert.equal(r.vendidoCent, 6000) // sangria/suprimento não são venda
  assert.equal(diferencaDoCaixa(14000, r.dinheiroEsperadoCent), -500) // contou R$ 140,00: falta R$ 5,00
  assert.equal(diferencaDoCaixa(15000, r.dinheiroEsperadoCent), 500) // contou R$ 150,00: sobra R$ 5,00
})

test('pagamento cancelado (estornado) sai de tudo: formas, bandeira, total, contas e dinheiro esperado', () => {
  const ok = conta({ totalCent: 3000, formas: [{ forma: 'dinheiro', valorCent: 3000 }] })
  const cancelada = conta({ totalCent: 9000, formas: [{ forma: 'debito', bandeira: 'elo', valorCent: 4000 }, { forma: 'dinheiro', valorCent: 5000 }], estornada: true })
  const r = resumoDoTurno(T1, [ok, cancelada], [])
  assert.deepEqual(r.porForma, { dinheiro: 3000 })
  assert.deepEqual(r.porCartao, {})
  assert.equal(r.contas, 1)
  assert.equal(r.vendidoCent, 3000)
  assert.equal(r.dinheiroEsperadoCent, 13000)
})

test('dois operadores: cada turno só enxerga o próprio pagamento; o resumo por operador soma contas e valor de quem recebeu', () => {
  const T2 = { id: 't2', operador: 'Bia', fundoCent: 5000 }
  const a1 = conta({ totalCent: 2000, formas: [{ forma: 'pix', valorCent: 2000 }] })
  const a2 = conta({ totalCent: 3000, formas: [{ forma: 'dinheiro', valorCent: 3000 }] })
  const b1 = conta({ turno: 't2', operador: 'Bia', totalCent: 7000, formas: [{ forma: 'dinheiro', valorCent: 10000 }] })
  const movB: MovimentoCaixa[] = [{ turno: 't2', tipo: 'sangria', valorCent: 1000 }]
  const rA = resumoDoTurno(T1, [a1, a2, b1], movB)
  const rB = resumoDoTurno(T2, [a1, a2, b1], movB)
  assert.equal(rA.contas, 2); assert.equal(rA.vendidoCent, 5000); assert.equal(rA.sangriaCent, 0); assert.equal(rA.dinheiroEsperadoCent, 13000)
  assert.deepEqual(rA.porOperador, { Ana: { contas: 2, vendidoCent: 5000 } })
  assert.equal(rB.contas, 1); assert.equal(rB.vendidoCent, 7000); assert.equal(rB.sangriaCent, 1000); assert.equal(rB.dinheiroEsperadoCent, 5000 + 7000 - 1000)
  assert.deepEqual(rB.porOperador, { Bia: { contas: 1, vendidoCent: 7000 } })
})

test('turno do mesmo operador em outro dia não se mistura', () => {
  const ontem = conta({ turno: 't0', totalCent: 9999, formas: [{ forma: 'pix', valorCent: 9999 }] })
  const hoje = conta({ totalCent: 1000, formas: [{ forma: 'pix', valorCent: 1000 }] })
  assert.equal(resumoDoTurno(T1, [ontem, hoje], []).vendidoCent, 1000)
})

test('cortesia sai do faturamento e do ticket médio, mas aparece à parte; conta toda de cortesia não é conta paga', () => {
  const normal = conta({ totalCent: 5000, formas: [{ forma: 'pix', valorCent: 5000 }] })
  const parcial = conta({ totalCent: 4000, formas: [{ forma: 'cortesia', valorCent: 1500 }, { forma: 'dinheiro', valorCent: 2500 }] })
  const toda = conta({ totalCent: 2000, formas: [{ forma: 'cortesia', valorCent: 2000 }] })
  const r = resumoDoTurno(T1, [normal, parcial, toda], [])
  assert.equal(r.cortesiaCent, 3500)
  assert.equal(r.porForma.cortesia, 3500)
  assert.equal(r.vendidoCent, 7500)
  assert.equal(r.contas, 2)
  assert.equal(r.ticketMedioCent, 3750)
  assert.equal(r.dinheiroEsperadoCent, 10000 + 2500)
})

test('ticket médio arredonda meio centavo para cima: R$ 0,05 em 2 contas = 0,025 -> 0,03; sem conta = sem ticket', () => {
  const a = conta({ totalCent: 3, formas: [{ forma: 'pix', valorCent: 3 }] })
  const b = conta({ totalCent: 2, formas: [{ forma: 'pix', valorCent: 2 }] })
  assert.equal(resumoDoTurno(T1, [a, b], []).ticketMedioCent, 3)
  assert.equal(resumoDoTurno(T1, [], []).ticketMedioCent, null)
})

test('bandeiras: crédito e débito da mesma bandeira ficam separados; PIX e dinheiro não têm bandeira', () => {
  const c = conta({ totalCent: 10000, formas: [{ forma: 'credito', bandeira: 'visa', valorCent: 3000 }, { forma: 'debito', bandeira: 'visa', valorCent: 2000 }, { forma: 'pix', bandeira: 'x', valorCent: 5000 }] })
  assert.deepEqual(resumoDoTurno(T1, [c], []).porCartao, { 'credito|visa': 3000, 'debito|visa': 2000 })
})

test('turno sem nada: só o fundo na gaveta', () => {
  const r = resumoDoTurno(T1, [], [])
  assert.equal(r.dinheiroEsperadoCent, 10000)
  assert.equal(r.vendidoCent, 0)
})

import { faturamentoDoTurno, lerSecoesDoPapel } from './caixa-gabarito.ts'

test('fechamento destrinchado: itens + taxa = faturado; item cancelado antes de pagar aparece à parte e fora do faturado', () => {
  const a = conta({ totalCent: 4620, formas: [{ forma: 'dinheiro', valorCent: 5000 }], itensCent: 4200, qtdItens: 3, taxaCent: 420 })
  const b = conta({ totalCent: 1100, formas: [{ forma: 'pix', valorCent: 1100 }], itensCent: 1000, qtdItens: 1, taxaCent: 100, canceladoCent: 800, canceladoQtd: 2 })
  const outroTurno = conta({ turno: 't9', totalCent: 999, formas: [{ forma: 'pix', valorCent: 999 }], itensCent: 999, qtdItens: 1 })
  const est = conta({ totalCent: 700, formas: [{ forma: 'pix', valorCent: 700 }], itensCent: 700, qtdItens: 1, estornada: true })
  assert.deepEqual(faturamentoDoTurno(T1, [a, b, outroTurno, est]), { itensCent: 5200, qtdItens: 4, taxaCent: 520, taxaContas: 2, canceladoCent: 800, canceladoQtd: 2, faturadoCent: 5720 })
})

test('papel do fechamento: lê seções, rótulos e valores (negativos, contagens e traço)', () => {
  const papel = ['================================', '        POSICAO DO CAIXA', '================================', '*** Vendas do Dia ***', 'Dinheiro                   46,20', 'PIX                         0,00', '--------------------------------',
    '*** Resumo de Vendas ***', 'Contas pagas                   2', 'Total vendido               56,20', 'Ticket medio                  -', '*** Movimentos de Caixa ***', 'Sangria                   -30,00', '*** Conferencia ***', 'Dinheiro no caixa          116,20'].join('\n')
  const s = lerSecoesDoPapel(papel)
  assert.deepEqual(s['Vendas do Dia'].map((l) => [l.rotulo, l.valorCent]), [['Dinheiro', 4620], ['PIX', 0]])
  assert.equal(s['Resumo de Vendas'].find((l) => l.rotulo === 'Contas pagas')?.valorCent, 2)
  assert.equal(s['Resumo de Vendas'].find((l) => l.rotulo === 'Ticket medio')?.valorCent, null)
  assert.equal(s['Movimentos de Caixa'][0].valorCent, -3000)
  assert.equal(s['Conferencia'][0].valorCent, 11620)
})
