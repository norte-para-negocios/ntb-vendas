// Testes do gabarito do faturamento (ticket 20). Valores esperados montados À MÃO a partir da regra em palavras (cabeçalho de fat-gabarito.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  montarContas, totais, faturamentoPorDia, faturamentoPorMes, porForma, porProduto, porGarcom, porOperador, contasNoDiaErrado,
  diaSP, dataHoraSP, nomeDoProduto, centavos, taxaSobre, janelaDoResumo, inicioDaSemana, brl,
  type PedidoGab, type ItemGab, type LojaGab,
} from './fat-gabarito.ts'

const LOJA: LojaGab = { cobraTaxa: true, taxa10000: 1000 }
const item = (nome: string, qtd: number, precoCent: number, extra: Partial<ItemGab> = {}): ItemGab => ({
  produtoId: nome, produto: nome, categoriaId: null, qtd, precoCent, cancelado: false, taxa: null, lancouNome: 'Ana', lancouPapel: 'garcom', opcoes: [], ...extra,
})
let n = 0
const pedido = (criadoEm: string, itens: ItemGab[], formas: [string, number][], extra: Partial<PedidoGab> = {}): PedidoGab => ({
  id: `p${++n}`, mesaId: 'm1', mesaNumero: '5', tipo: 'table', status: 'delivered', criadoEm, descontoCent: 0,
  pagamento: { paymentId: `pay${n}`, formas: formas.map(([metodo, centavos]) => ({ metodo, centavos })), operadorNome: 'Caixa Bia' }, itens, ...extra,
})

test('fuso: venda às 23h de 31/10 em São Paulo é outubro, mesmo sendo 1º/11 em UTC', () => {
  assert.equal(diaSP('2026-11-01T02:30:00Z'), '2026-10-31')
  assert.equal(dataHoraSP('2026-11-01T02:30:00Z'), '31/10/2026 23:30')
})

test('valor da conta = formas pagas sem cortesia; taxa de 10% fica separada', () => {
  // itens 100,00 + taxa 10,00 = pago 110,00 (R$ 70 crédito + R$ 40 dinheiro)
  const c = montarContas([pedido('2026-10-10T15:00:00Z', [item('Prato', 2, 5000)], [['CREDIT', 7000], ['CASH', 4000]])], LOJA)[0]
  assert.equal(c.valorCent, 11000)
  assert.equal(c.itensCent, 10000)
  assert.equal(c.taxaCent, 1000)
  assert.equal(c.excessoCent, 0)
  assert.deepEqual(c.formas, { CREDIT: 7000, CASH: 4000 })
})

test('gorjeta acima de 10% não é taxa: vira pago a mais', () => {
  // itens 100,00, pago 125,00: taxa até 10,01, excesso 14,99
  const c = montarContas([pedido('2026-10-10T15:00:00Z', [item('Prato', 1, 10000)], [['PIX', 12500]])], LOJA)[0]
  assert.equal(c.taxaCent, 1001)
  assert.equal(c.excessoCent, 1499)
})

test('item cancelado fica fora do total, da contagem e do produto; aparece só nos cancelados', () => {
  const o = pedido('2026-10-10T15:00:00Z', [item('Prato', 1, 4000), item('Suco', 1, 1000, { cancelado: true })], [['PIX', 4400]])
  const c = montarContas([o], LOJA)[0]
  assert.equal(c.itensCent, 4000)
  assert.equal(c.nItensAtivos, 1)
  assert.equal(c.cancelados.length, 1)
  const t = totais([c])
  assert.equal(t.canceladosQtd, 1)
  assert.equal(t.canceladosCent, 1000)
  assert.equal(t.itens, 1)
})

test('cortesia sai do faturamento e aparece à parte; conta 100% cortesia não é venda', () => {
  const parcial = montarContas([pedido('2026-10-10T15:00:00Z', [item('Prato', 1, 5000)], [['PIX', 3000], ['COURTESY', 2500]])], LOJA)[0]
  assert.equal(parcial.valorCent, 3000)
  assert.equal(parcial.cortesiaCent, 2500)
  assert.equal(parcial.taxaCent, 500) // a conta toda (itens 50,00 + taxa 5,00) foi quitada com 30,00 pagos + 25,00 de cortesia: a taxa da conta é 5,00
  const total = montarContas([pedido('2026-10-10T15:00:00Z', [item('Prato', 1, 5000)], [['COURTESY', 5000]])], LOJA)[0]
  assert.equal(total.vendida, false)
  assert.equal(totais([total]).contas, 0)
})

test('duas pedidos da mesma conta (mesmo payment_id) somam uma vez; o dia é o do pedido mais antigo', () => {
  const a = pedido('2026-10-10T15:00:00Z', [item('Prato', 1, 5000)], [['PIX', 5500]])
  const b = pedido('2026-10-10T16:00:00Z', [item('Taxa de Serviço', 1, 500, { taxa: 'percent' })], [['PIX', 5500]])
  b.pagamento!.paymentId = a.pagamento!.paymentId
  const cs = montarContas([a, b], LOJA)
  assert.equal(cs.length, 1)
  assert.equal(cs[0].valorCent, 5500)
  assert.equal(cs[0].taxaCent, 500) // a taxa lançada como item é a taxa da conta
  assert.equal(cs[0].excessoCent, 0)
  assert.equal(cs[0].pedidoIds.length, 2)
})

test('pagamento antigo sem formas: vale o total gravado; sem total, a soma dos itens', () => {
  const comTotal = pedido('2026-10-10T15:00:00Z', [item('Prato', 1, 5000)], [], { pagamento: { formas: null, totalCent: 5500 } })
  const semTotal = pedido('2026-10-11T15:00:00Z', [item('Prato', 2, 5000)], [], { pagamento: null })
  const [x, y] = montarContas([comTotal, semTotal], LOJA).sort((p, q) => p.abertoEm.localeCompare(q.abertoEm))
  assert.equal(x.valorCent, 5500)
  assert.equal(y.valorCent, 10000)
})

test('formas vazias (tudo cancelado) valem zero e não contam como venda', () => {
  const o = pedido('2026-10-10T15:00:00Z', [item('Prato', 1, 5000, { cancelado: true })], [])
  const c = montarContas([o], LOJA)[0]
  assert.equal(c.valorCent, 0)
  assert.equal(totais([c]).contas, 0)
})

test('pedido cancelado, pending e em preparo nunca são venda', () => {
  const cs = montarContas([
    pedido('2026-10-10T15:00:00Z', [item('A', 1, 1000)], [['PIX', 1000]], { status: 'canceled' }),
    pedido('2026-10-10T15:00:00Z', [item('B', 1, 1000)], [['PIX', 1000]], { status: 'pending' }),
    pedido('2026-10-10T15:00:00Z', [item('C', 1, 1000)], [['PIX', 1000]], { status: 'preparing' }),
  ], LOJA)
  assert.equal(cs.length, 0)
})

test('loja que não cobra taxa: nada de taxa, o resto é pago a mais', () => {
  const c = montarContas([pedido('2026-10-10T15:00:00Z', [item('Prato', 1, 10000)], [['PIX', 11000]])], { cobraTaxa: false, taxa10000: 1000 })[0]
  assert.equal(c.taxaCent, 0)
  assert.equal(c.excessoCent, 1000)
})

test('faturamento por dia e por mês no fuso de São Paulo', () => {
  const cs = montarContas([
    pedido('2026-10-31T23:30:00Z', [item('A', 1, 1000)], [['PIX', 1000]]), // 31/10 20h30 SP
    pedido('2026-11-01T02:30:00Z', [item('B', 1, 2000)], [['PIX', 2000]]), // 31/10 23h30 SP
    pedido('2026-11-01T03:30:00Z', [item('C', 1, 3000)], [['PIX', 3000]]), // 1/11 00h30 SP
  ], LOJA)
  const dias = faturamentoPorDia(cs)
  assert.equal(dias.get('2026-10-31')!.valorCent, 3000)
  assert.equal(dias.get('2026-11-01')!.valorCent, 3000)
  const meses = faturamentoPorMes(dias)
  assert.equal(meses.get('2026-10')!.valorCent, 3000)
  assert.equal(meses.get('2026-11')!.valorCent, 3000)
})

test('venda paga hoje num pedido aberto há 3 dias: o dia certo é o do pagamento; o app usa o da criação', () => {
  const o = pedido('2026-11-18T15:00:00Z', [item('Prato', 1, 5000)], [['PIX', 5500]], { pagoEmConhecido: '2026-11-21T15:00:00Z' })
  const c = montarContas([o], LOJA)[0]
  assert.equal(c.dia, '2026-11-21')
  assert.equal(c.diaCriacao, '2026-11-18')
  assert.equal(contasNoDiaErrado([c]).length, 1)
  assert.equal(faturamentoPorDia([c], undefined, 'criacao').get('2026-11-18')!.valorCent, 5500)
  assert.equal(faturamentoPorDia([c]).get('2026-11-21')!.valorCent, 5500)
})

test('por forma, por produto (com adicionais), por garçom e por operador', () => {
  const cs = montarContas([
    pedido('2026-10-10T15:00:00Z', [item('Pizza', 2, 3000, { opcoes: ['Catupiry'], lancouNome: 'Ana' }), item('Suco', 1, 1000, { lancouNome: 'Beto' })], [['CREDIT', 4000], ['PIX', 3100]]),
    pedido('2026-10-10T16:00:00Z', [item('Suco', 3, 1000, { lancouPapel: 'cliente', lancouNome: null })], [['CASH', 3300]], { pagamento: { paymentId: 'x', formas: [{ metodo: 'CASH', centavos: 3300 }], operadorNome: 'Caixa Bia' } }),
  ], LOJA)
  const f = porForma(cs)
  assert.equal(f.get('CREDIT')!.valorCent, 4000)
  assert.equal(f.get('PIX')!.contas, 1)
  const p = porProduto(cs)
  assert.deepEqual(p.get('Pizza (Catupiry)'), { nome: 'Pizza (Catupiry)', qtd: 2, valorCent: 6000 })
  assert.equal(p.get('Suco')!.qtd, 4)
  assert.equal(p.get('Suco')!.valorCent, 4000)
  const g = porGarcom(cs)
  assert.equal(g.get('ana')!.valorCent, 6000)
  assert.equal(g.get('cliente pelo qr')!.itens, 3)
  const o = porOperador(cs)
  assert.equal(o.get('Caixa Bia')!.valorCent, 7100 + 3300)
})

test('produto "A ou B" com a escolha feita vira a escolha', () => {
  assert.equal(nomeDoProduto('Moqueca ou Ensopado de Camarão', ['Moqueca']), 'Moqueca de Camarão')
  assert.equal(nomeDoProduto('Acarajé ou Abará', ['8 bolinhos de acarajé']), '8 bolinhos de acarajé')
  assert.equal(nomeDoProduto('Pizza', ['Catupiry', 'Bacon']), 'Pizza (Catupiry, Bacon)')
})

test('dinheiro e janelas do Resumo', () => {
  assert.equal(centavos('37.18'), 3718)
  assert.equal(centavos(5.9), 590)
  assert.equal(taxaSobre(4200, 1000), 420)
  assert.equal(taxaSobre(1005, 1000), 101) // meio centavo para cima
  assert.equal(brl(123456), '1.234,56')
  assert.equal(inicioDaSemana('2026-11-21'), '2026-11-15') // 21/11/2026 é sábado; a semana começa no domingo
  assert.deepEqual(janelaDoResumo('2026-11-21', 'semana'), { de: '2026-11-15', ate: '2026-11-21' })
  assert.deepEqual(janelaDoResumo('2026-11-21', 'mes'), { de: '2026-11-01', ate: '2026-11-31' })
})

test('ticket 31: a linha do Histórico mostra o pagamento quando ele é gravado; senão, a hora do pedido principal', () => {
  const comPagamento = montarContas([pedido('2026-10-17T19:02:00Z', [item('Prato', 1, 1990)], [['PIX', 1990]], { pagoEmConhecido: '2026-10-19T14:00:00Z' })], LOJA)[0]
  assert.equal(comPagamento.noHistoricoEm, '2026-10-19T14:00:00Z')
  assert.equal(comPagamento.dia, '2026-10-19')
  const antiga = montarContas([pedido('2026-10-17T19:02:00Z', [item('Prato', 1, 1990)], [['PIX', 1990]])], LOJA)[0]
  assert.equal(antiga.noHistoricoEm, '2026-10-17T19:02:00Z')
})

test('ticket 31: item cancelado entra no dia da conta (pagamento ou pedido mais antigo), não no dia do pedido dele', () => {
  const pag = { paymentId: 'z', formas: [{ metodo: 'PIX', centavos: 1000 }], operadorNome: 'Caixa Bia' }
  const a = pedido('2026-10-19T19:44:00Z', [item('Prato', 1, 1000)], [], { id: 'a', pagamento: pag })
  const b = pedido('2026-11-14T19:58:00Z', [item('Suco', 1, 700, { cancelado: true })], [], { id: 'b', pagamento: pag })
  const [c] = montarContas([b, a], LOJA)
  assert.equal(c.dia, '2026-10-19', 'sem pago_em, a conta vale o pedido mais antigo')
  assert.equal(c.cancelados[0].dia, '2026-10-19', 'o cancelado segue a conta')
})
