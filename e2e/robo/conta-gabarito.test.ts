// Testes do gabarito da conta do salão (ticket 16). Valores esperados montados À MÃO, da regra em palavras (ver cabeçalho de conta-gabarito.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  precoDoProduto, adicionaisCobrados, totalDaLinha, subtotal, taxaDaLoja, taxaDeServico, descontoDoCupom, contaDaMesa,
  dividirIgual, dividirPorPessoa, faltaPagar, troco, brl, centavosDeTexto, escolhaDeMaquininha, maquininhasDoPagamento, rotuloMaquininha, type Agora, type LinhaGab,
} from './conta-gabarito.ts'

const SEG_12H: Agora = { dia: 1, minutos: 12 * 60 }
const prato: LinhaGab = { produto: { precoCent: 4200 }, quantidade: 1 }

test('taxa de serviço: 10% de R$ 42,00 = R$ 4,20; total R$ 46,20', () => {
  const c = contaDaMesa([prato], { taxa10000: taxaDaLoja(0.1), cobraTaxa: true }, SEG_12H)
  assert.deepEqual(c, { subtotal: 4200, desconto: 0, taxa: 420, total: 4620 })
})

test('taxa arredonda em centavos, meio centavo para cima: 33,33 x 10% = 3,333 -> 3,33; 0,05 x 10% = 0,005 -> 0,01', () => {
  assert.equal(taxaDeServico(3333, 1000), 333)
  assert.equal(taxaDeServico(5, 1000), 1)
  assert.equal(taxaDeServico(800, taxaDaLoja(0.125)), 100) // 12,5% de 8,00
})

test('taxa da loja: 0% é válido; ausente, negativa, acima de 100% ou texto = 10% (a ZZ da cópia guarda 10, que cai no padrão)', () => {
  assert.equal(taxaDaLoja(0), 0)
  assert.equal(taxaDaLoja(undefined), 1000)
  assert.equal(taxaDaLoja(-0.1), 1000)
  assert.equal(taxaDaLoja(10), 1000)
  assert.equal(taxaDaLoja('12'), 1000)
  assert.equal(taxaDaLoja(1), 10000)
})

test('loja que não cobra, ou mesa com a taxa tirada: total = subtotal', () => {
  assert.equal(contaDaMesa([prato], { taxa10000: 1000, cobraTaxa: false }, SEG_12H).total, 4200)
  assert.equal(contaDaMesa([prato], { taxa10000: 1000, cobraTaxa: true, taxaRetirada: true }, SEG_12H).total, 4200)
})

test('desconto sai antes da taxa: R$ 100,00 com R$ 15,00 de desconto -> taxa de 10% sobre R$ 85,00 = 8,50; total R$ 93,50', () => {
  const l: LinhaGab = { produto: { precoCent: 10000 }, quantidade: 1 }
  const c = contaDaMesa([l], { taxa10000: 1000, cobraTaxa: true, descontoCent: 1500 }, SEG_12H)
  assert.deepEqual(c, { subtotal: 10000, desconto: 1500, taxa: 850, total: 9350 })
})

test('cupom: 10% de R$ 84,00 = R$ 8,40; 10% de R$ 33,33 = 3,333 -> 3,33; fixo de R$ 50 num total de R$ 30 desconta só R$ 30; total zero = 0', () => {
  assert.equal(descontoDoCupom({ tipo: 'percent', valor: 10 }, 8400), 840)
  assert.equal(descontoDoCupom({ tipo: 'percent', valor: 10 }, 3333), 333)
  assert.equal(descontoDoCupom({ tipo: 'fixed', valor: 50 }, 3000), 3000)
  assert.equal(descontoDoCupom({ tipo: 'fixed', valor: 5 }, 3000), 500)
  assert.equal(descontoDoCupom({ tipo: 'percent', valor: 10 }, 0), 0)
})

test('mesa 3 da semente (2 pratos de 42 e cupom de 10%): R$ 84,00 - 8,40 = 75,60; taxa 7,56; total R$ 83,16', () => {
  const c = contaDaMesa([{ produto: { precoCent: 4200 }, quantidade: 2 }], { taxa10000: 1000, cobraTaxa: true, cupom: { tipo: 'percent', valor: 10 } }, SEG_12H)
  assert.deepEqual(c, { subtotal: 8400, desconto: 840, taxa: 756, total: 8316 })
})

test('opcional pago: pizza R$ 40 + Grande R$ 20 + Bacon R$ 7 = R$ 67 a unidade; 2 pizzas = R$ 134,00', () => {
  const pizza: LinhaGab = { produto: { precoCent: 4000 }, quantidade: 2, opcoes: [{ grupo: 'Tamanho', acrescimoCent: 2000 }, { grupo: 'Adicionais', acrescimoCent: 700 }] }
  assert.equal(totalDaLinha(pizza, SEG_12H), 13400)
})

test('grupo "maior" (Sabor 1 +30, Sabor 2 +20): cobra só R$ 30; empate cobra um só; grupo soma ao lado', () => {
  assert.equal(adicionaisCobrados([{ grupo: 's1', acrescimoCent: 3000, regra: 'maior' }, { grupo: 's2', acrescimoCent: 2000, regra: 'maior' }]), 3000)
  assert.equal(adicionaisCobrados([{ grupo: 's1', acrescimoCent: 2000, regra: 'maior' }, { grupo: 's2', acrescimoCent: 2000, regra: 'maior' }]), 2000)
  assert.equal(adicionaisCobrados([{ grupo: 's1', acrescimoCent: 3000, regra: 'maior' }, { grupo: 't', acrescimoCent: 500 }]), 3500)
})

test('item cancelado fica fora: mesa 2 da semente (42 + 14, cerveja x3 cancelada) = R$ 56,00; com taxa R$ 61,60', () => {
  const linhas: LinhaGab[] = [prato, { produto: { precoCent: 1400 }, quantidade: 1 }, { produto: { precoCent: 1200 }, quantidade: 3, cancelado: true }]
  assert.equal(subtotal(linhas, SEG_12H), 5600)
  assert.equal(contaDaMesa(linhas, { taxa10000: 1000, cobraTaxa: true }, SEG_12H).total, 6160)
})

test('promoção: suco R$ 10,00 com promoção R$ 7,50 vale 7,50; promoção maior que o preço é ignorada', () => {
  assert.equal(precoDoProduto({ precoCent: 1000, promoCent: 750 }, SEG_12H), 750)
  assert.equal(precoDoProduto({ precoCent: 1000, promoCent: 1200 }, SEG_12H), 1000)
})

test('preço por horário: cerveja R$ 12 com -20% das 17h às 19h = R$ 9,60 às 17:30; 19:00 já é R$ 12 (fim exclusivo); 16:59 também', () => {
  const cerveja = { precoCent: 1200, horarios: [{ dias: [0, 1, 2, 3, 4, 5, 6], de: '17:00', ate: '19:00', descontoPct: 20 }] }
  assert.equal(precoDoProduto(cerveja, { dia: 3, minutos: 17 * 60 + 30 }), 960)
  assert.equal(precoDoProduto(cerveja, { dia: 3, minutos: 17 * 60 }), 960)
  assert.equal(precoDoProduto(cerveja, { dia: 3, minutos: 19 * 60 }), 1200)
  assert.equal(precoDoProduto(cerveja, { dia: 3, minutos: 16 * 60 + 59 }), 1200)
})

test('preço por horário fixo e por dia: pudim R$ 14 a R$ 10 de seg a sex 11-15h; sábado e domingo continuam R$ 14; vale o MENOR com a promoção', () => {
  const pudim = { precoCent: 1400, horarios: [{ dias: [1, 2, 3, 4, 5], de: '11:00', ate: '15:00', precoCent: 1000 }] }
  assert.equal(precoDoProduto(pudim, { dia: 2, minutos: 12 * 60 }), 1000)
  assert.equal(precoDoProduto(pudim, { dia: 6, minutos: 12 * 60 }), 1400)
  assert.equal(precoDoProduto(pudim, { dia: 0, minutos: 12 * 60 }), 1400)
  assert.equal(precoDoProduto({ ...pudim, promoCent: 900 }, { dia: 2, minutos: 12 * 60 }), 900)
  assert.equal(precoDoProduto({ ...pudim, promoCent: 1100 }, { dia: 2, minutos: 12 * 60 }), 1000)
})

test('janela que vira a meia-noite (22:00 a 02:00, só sexta): vale sexta 23h e sábado 01h; não vale sábado 23h', () => {
  const p = { precoCent: 1000, horarios: [{ dias: [5], de: '22:00', ate: '02:00', precoCent: 500 }] }
  assert.equal(precoDoProduto(p, { dia: 5, minutos: 23 * 60 }), 500)
  assert.equal(precoDoProduto(p, { dia: 6, minutos: 60 }), 500)
  assert.equal(precoDoProduto(p, { dia: 6, minutos: 23 * 60 }), 1000)
})

test('divisão igual com centavo sobrando: R$ 100,01 em 3 = 33,33 + 33,34 + 33,34; R$ 10,00 em 3 = 3,33 + 3,33 + 3,34; exata não sobra', () => {
  assert.deepEqual(dividirIgual(10001, 3), [3333, 3334, 3334])
  assert.deepEqual(dividirIgual(1000, 3), [333, 333, 334])
  assert.deepEqual(dividirIgual(9000, 3), [3000, 3000, 3000])
  assert.deepEqual(dividirIgual(4620, 1), [4620])
  assert.throws(() => dividirIgual(100, 0))
})

test('divisão por pessoa: 2 pessoas de R$ 21,00 pagam 23,10 cada (soma 46,20)', () => {
  assert.deepEqual(dividirPorPessoa([2100, 2100], { taxa10000: 1000, cobraTaxa: true }), [2310, 2310])
})

test('divisão por pessoa com centavo sobrando: 3 x R$ 3,35 (taxa 0,335 -> 0,34 cada = 3,69) mas a mesa de R$ 10,05 paga 11,06; a última fica com 3,68', () => {
  assert.deepEqual(dividirPorPessoa([335, 335, 335], { taxa10000: 1000, cobraTaxa: true }), [369, 369, 368])
})

test('divisão por pessoa sem taxa: cada um paga o que consumiu', () => {
  assert.deepEqual(dividirPorPessoa([1000, 250], { taxa10000: 1000, cobraTaxa: false }), [1000, 250])
})

test('troco em dinheiro: conta R$ 46,20 paga com R$ 50 = R$ 3,80; paga exata = 0; paga a menos = 0 e falta R$ 6,20', () => {
  assert.equal(troco(4620, [{ forma: 'dinheiro', valorCent: 5000 }]), 380)
  assert.equal(troco(4620, [{ forma: 'dinheiro', valorCent: 4620 }]), 0)
  assert.equal(troco(4620, [{ forma: 'dinheiro', valorCent: 4000 }]), 0)
  assert.equal(faltaPagar(4620, [{ forma: 'dinheiro', valorCent: 4000 }]), 620)
})

test('troco misto: cartão R$ 20 + dinheiro R$ 30 numa conta de R$ 46,20 -> dinheiro cobria 26,20, troco R$ 3,80; cartão que já cobre tudo + R$ 10 em dinheiro = troco R$ 10', () => {
  assert.equal(troco(4620, [{ forma: 'credito', valorCent: 2000 }, { forma: 'dinheiro', valorCent: 3000 }]), 380)
  assert.equal(troco(4620, [{ forma: 'pix', valorCent: 4620 }, { forma: 'dinheiro', valorCent: 1000 }]), 1000)
  assert.equal(faltaPagar(4620, [{ forma: 'credito', valorCent: 2000 }, { forma: 'dinheiro', valorCent: 3000 }]), 0)
})

test('formatação: 123456 -> 1.234,56; 5 -> 0,05; leitura de "R$ 1.234,56" e de texto sem número', () => {
  assert.equal(brl(123456), '1.234,56')
  assert.equal(brl(5), '0,05')
  assert.equal(centavosDeTexto('Total R$ 1.234,56 ok'), 123456)
  assert.equal(centavosDeTexto('R$ 46,20'), 4620)
  assert.equal(centavosDeTexto('sem valor'), null)
})

// ---- maquininha do cartão (migration 195): 0 = nada muda; 1 = já vem marcada; 2+ = o caixa precisa escolher ----
test('maquininha: loja sem nenhuma não exige escolha e não grava maquininha', () => {
  assert.deepEqual(escolhaDeMaquininha([], 0), { exigida: false, clicar: null, esperada: null })
  assert.deepEqual(escolhaDeMaquininha([], 5), { exigida: false, clicar: null, esperada: null })
})
test('maquininha: loja com uma só não exige clique e grava essa', () => {
  assert.deepEqual(escolhaDeMaquininha(['getnet'], 0), { exigida: false, clicar: null, esperada: 'getnet' })
  assert.deepEqual(escolhaDeMaquininha(['getnet'], 3), { exigida: false, clicar: null, esperada: 'getnet' })
})
test('maquininha: loja com duas ou mais exige o clique e alterna entre as da loja a cada pagamento de cartão', () => {
  assert.deepEqual(escolhaDeMaquininha(['getnet', 'rede'], 0), { exigida: true, clicar: 'getnet', esperada: 'getnet' })
  assert.deepEqual(escolhaDeMaquininha(['getnet', 'rede'], 1), { exigida: true, clicar: 'rede', esperada: 'rede' })
  assert.deepEqual(escolhaDeMaquininha(['getnet', 'rede'], 2), { exigida: true, clicar: 'getnet', esperada: 'getnet' })
  assert.equal(escolhaDeMaquininha(['getnet', 'rede', 'stone'], 5).clicar, 'stone')
})
test('maquininha: rótulo do botão (o que o caixa clica) e chave desconhecida cai na própria chave', () => {
  assert.equal(rotuloMaquininha('getnet'), 'GetNet'); assert.equal(rotuloMaquininha('mercadopago'), 'Mercado Pago'); assert.equal(rotuloMaquininha('xyz'), 'xyz')
})
test('maquininha gravada: só crédito e débito entram, na ordem; sem acquirer vira "sem"; PIX e dinheiro ficam de fora', () => {
  const pd = { methods: [{ method: 'CREDIT', brand: 'visa', acquirer: 'rede' }, { method: 'PIX' }, { method: 'DEBIT', brand: 'mastercard' }, { method: 'CASH', acquirer: 'getnet' }] }
  assert.deepEqual(maquininhasDoPagamento(pd), ['rede', 'sem'])
  assert.deepEqual(maquininhasDoPagamento({}), [])
  assert.deepEqual(maquininhasDoPagamento(null), [])
})
