import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classificarPapel, resumirFila, compararPapeis, normalizarEsperado, lerPedido, lerConta, conferirConta, conferirPedido, lerFechamento, imprimeSozinhoPorIdade, PAPEIS_POR_ACAO } from './impressao-gabarito.ts'

test('classificarPapel: pelo título da fila e pelo texto do cancelamento', () => {
  assert.equal(classificarPapel('Conferência - Mesa 3'), 'comanda')
  assert.equal(classificarPapel('Comprovante - Mesa 3'), 'comprovante')
  assert.equal(classificarPapel('Fechamento de caixa - Ana'), 'fechamento')
  assert.equal(classificarPapel('Cupom Fiscal - NFC-e 12'), 'cupom_fiscal')
  assert.equal(classificarPapel('2 itens — Mesa 3', '*** PEDIDO CANCELADO ***'), 'cancelamento')
  assert.equal(classificarPapel('2 itens — Mesa 3', 'COZINHA'), 'pedido')
})

test('resumirFila e compararPapeis: papel a mais ou a menos aparece na frase', () => {
  const fila = resumirFila([{ tipo: 'pedido', local: 'Cozinha' }, { tipo: 'pedido', local: 'Bar' }, { tipo: 'comanda', local: 'Caixa' }])
  assert.equal(compararPapeis({ pedido: { Cozinha: 1, Bar: 1 }, comanda: 1 }, fila), null)
  assert.match(compararPapeis({ pedido: { Cozinha: 1, Bar: 1 } }, fila)!, /saiu 1 comanda; 2 pedido/)
  assert.match(compararPapeis({ pedido: { Cozinha: 2, Bar: 1 }, comanda: 1 }, fila)!, /3 pedido \(Bar 1, Cozinha 2\)/)
  assert.equal(compararPapeis({}, {}), null)
  assert.deepEqual(normalizarEsperado({ pedido: { Cozinha: 0 }, comanda: 0 }), {})
})

const PEDIDO = ['================================', '        SEMENTE CASA', '           COZINHA', '================================', 'MESA 3                   14/11 10:05', 'Teste garcom', '--------------------------------', '2x [SEMENTE] Prato do dia', '--------------------------------', '1x [SEMENTE] Pizza (tamanho e', '    adicionais)', '    + Média, Bacon', '--------------------------------', 'Pedido #ab12cd34', '================================'].join('\n')
test('lerPedido: local, mesa, itens com quantidade, continuação de nome e opções', () => {
  const p = lerPedido(PEDIDO)
  assert.equal(p.identificador, 'MESA 3')
  assert.equal(p.itens.length, 2)
  assert.deepEqual(p.itens[0], { quantidade: 2, nome: '[SEMENTE] Prato do dia', opcoes: '' })
  assert.equal(p.itens[1].nome, '[SEMENTE] Pizza (tamanho e adicionais)')
  assert.equal(p.itens[1].opcoes, 'Média, Bacon')
  assert.deepEqual(conferirPedido(p, [{ nome: '[SEMENTE] Prato do dia', quantidade: 2 }, { nome: '[SEMENTE] Pizza (tamanho e adicionais)', quantidade: 1 }], 3), [])
  assert.equal(conferirPedido(p, [{ nome: '[SEMENTE] Prato do dia', quantidade: 3 }], 3).length, 2) // quantidade errada + item a mais
  assert.match(conferirPedido(p, [], 4)[0], /MESA 4/)
})

const COMPROVANTE = ['================================================', '                  CASA TESTE', '================================================', '            COMPROVANTE DE PAGAMENTO', 'Mesa 3', '14/11/2026 10:30:00', '------------------------------------------------', 'QTD ITEM                                   VALOR', '------------------------------------------------', '2x  [SEMENTE] Prato do dia                  84,00', '1x  [SEMENTE] Suco (promoção)                7,50', '1x  [SEMENTE] Pizza (tamanho e              62,00', '    adicionais)', 'Atendente: Teste garcom', '------------------------------------------------', 'Subtotal                              R$ 153,50', 'Taxa de Serviço (10%)                  R$ 15,35', '================================================', 'TOTAL                                 R$ 168,85', '================================================', 'FORMA DE PAGAMENTO', 'Crédito (Visa)                        R$ 108,85', 'Débito (Mastercard)                    R$ 20,00', 'Dinheiro                               R$ 50,00', 'Troco                                  R$ 10,00', '------------------------------------------------', '          *** SEM VALOR FISCAL ***'].join('\n')
test('lerConta: itens (com nome quebrado), subtotal, taxa, total, formas e troco', () => {
  const c = lerConta(COMPROVANTE)
  assert.equal(c.tipo, 'comprovante')
  assert.equal(c.itens.length, 3)
  assert.equal(c.itens[2].nome, '[SEMENTE] Pizza (tamanho e adicionais)')
  assert.equal(c.itens[2].totalCent, 6200)
  assert.equal(c.subtotalCent, 15350); assert.equal(c.taxaCent, 1535); assert.equal(c.totalCent, 16885)
  assert.deepEqual(c.formas.map((f) => f.valorCent), [10885, 2000, 5000]); assert.equal(c.trocoCent, 1000)
  const gab = { itens: [{ nome: '[SEMENTE] Prato do dia', quantidade: 2, totalCent: 8400 }, { nome: '[SEMENTE] Suco (promoção)', quantidade: 1, totalCent: 750 }, { nome: '[SEMENTE] Pizza (tamanho e adicionais)', quantidade: 1, totalCent: 6200 }], subtotalCent: 15350, taxaCent: 1535, totalCent: 16885, cobraTaxa: true }
  assert.deepEqual(conferirConta(c, gab), [])
})
test('conferirConta: acusa total, item a mais e quantidade diferentes', () => {
  const c = lerConta(COMPROVANTE)
  const gab = { itens: [{ nome: '[SEMENTE] Prato do dia', quantidade: 3, totalCent: 12600 }, { nome: '[SEMENTE] Suco (promoção)', quantidade: 1, totalCent: 750 }], subtotalCent: 15350, taxaCent: 1535, totalCent: 17000, cobraTaxa: true }
  const d = conferirConta(c, gab).join(' | ')
  assert.match(d, /"\[SEMENTE\] Prato do dia": papel 2x, gabarito 3x/)
  assert.match(d, /item a mais no papel: 1x "\[SEMENTE\] Pizza/)
  assert.match(d, /TOTAL: papel R\$ 168,85, gabarito R\$ 170,00/)
})
test('lerConta: comanda (conferência) sem formas de pagamento', () => {
  const c = lerConta(COMPROVANTE.replace('COMPROVANTE DE PAGAMENTO', 'CONFERÊNCIA DE CONSUMO').split('FORMA DE PAGAMENTO')[0])
  assert.equal(c.tipo, 'comanda'); assert.equal(c.formas.length, 0); assert.equal(c.totalCent, 16885)
})

test('lerFechamento', () => {
  const t = ['*** Resumo de Vendas ***', 'Contas pagas                       1', 'Total vendido                 168,85', '*** Conferencia ***', 'Dinheiro no caixa             140,00', 'Dinheiro contado              140,00'].join('\n')
  assert.deepEqual(lerFechamento(t), { contasPagas: 1, totalVendidoCent: 16885, dinheiroContadoCent: 14000 })
})

test('teto de idade: 60 min exatos imprimem, 61 não, inválido não, futuro sim', () => {
  assert.equal(imprimeSozinhoPorIdade(60), true); assert.equal(imprimeSozinhoPorIdade(61), false)
  assert.equal(imprimeSozinhoPorIdade(30), true); assert.equal(imprimeSozinhoPorIdade(180), false)
  assert.equal(imprimeSozinhoPorIdade(null), false); assert.equal(imprimeSozinhoPorIdade(-5), true)
})

test('tabela de ações cobre o ticket (3 locais = 3 pedidos, conta = 1 comanda, pagar = 1 comprovante, caixa = 1 fechamento, resto = 0)', () => {
  const por = (a: RegExp) => PAPEIS_POR_ACAO.find((x) => a.test(x.acao))!.esperado
  assert.deepEqual(normalizarEsperado(por(/3 itens de 3 locais/)), { pedido: { Bar: 1, Chapa: 1, Cozinha: 1 } })
  assert.deepEqual(por(/pedir conta \(/), { comanda: 1 }); assert.deepEqual(por(/pagar/), { comprovante: 1 }); assert.deepEqual(por(/fechar o caixa/), { fechamento: 1 })
  assert.deepEqual(normalizarEsperado(por(/F5/)), {}); assert.deepEqual(normalizarEsperado(por(/mover item/)), {})
})
