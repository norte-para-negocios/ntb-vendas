// Testes da conferência de venda perdida (ticket 22). Casos montados À MÃO a partir da regra em palavras (cabeçalho de perdidas-gabarito.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { conferirVenda, totaisPorLoja, ehFalha, compararMeses, dataDoDump, conferirMesmaNoite, micro, mesSaoPaulo, pagoSemCortesiaCent, chaveDaConta, type VendaVendas, type EncontradoErp, type Contexto } from './perdidas-gabarito.ts'

const MARCO = '2026-10-04T14:51:36Z'
const CTX: Contexto = { modo: 'omie', marco: MARCO, codigosTaxa: new Set(['90875']), custoCent: { A: 500, B: 200 } }
const CTX_PROPRIO: Contexto = { ...CTX, modo: 'proprio' }
let n = 0
const venda = (extra: Partial<VendaVendas> = {}): VendaVendas => ({
  id: `v${++n}`, loja: 'Sertão', criadoEm: '2026-11-10T20:00:00Z', status: 'delivered', totalCent: 10000,
  esperado: [{ codigo: 'A', qtd: 2 }, { codigo: 'B', qtd: 1 }], semCodigo: [], baixa: { status: 'ok', tentativas: 1 }, nota: null, ...extra,
})
const erp = (saida: Record<string, number>, extra: Partial<EncontradoErp> = {}): EncontradoErp => ({ saida, recebimentos: 1, faturamento: null, nota: null, ...extra })

test('venda inteira chegou: ok', () => {
  const r = conferirVenda(venda(), erp({ A: 2, B: 1 }), CTX)
  assert.equal(r.categoria, 'ok')
  assert.equal(ehFalha(r), false)
})

test('venda sem baixa nenhuma: perdida, com motivo pelo registro do Vendas e CMV subestimado', () => {
  const r = conferirVenda(venda({ baixa: null }), erp({}), CTX)
  assert.equal(r.categoria, 'perdida')
  assert.match(r.motivo, /nunca tentou enviar/)
  assert.deepEqual(r.faltou.map((d) => [d.codigo, d.esperado, d.encontrado]), [['A', 2, 0], ['B', 1, 0]])
  assert.equal(r.cmvCent, -(2 * 500 + 1 * 200)) // -R$ 12,00
  assert.equal(ehFalha(r), true)
})

test('perdida com outbox erro e incerto: o motivo cita o status', () => {
  assert.match(conferirVenda(venda({ baixa: { status: 'erro', tentativas: 6, erro: 'timeout no Omie' } }), erp({}), CTX).motivo, /erro no Vendas: timeout no Omie/)
  assert.match(conferirVenda(venda({ baixa: { status: 'incerto', tentativas: 1 } }), erp({}), CTX).motivo, /incerta/)
})

test('Vendas diz ok mas o ERP não tem: motivo próprio', () => {
  assert.match(conferirVenda(venda(), erp({}), CTX).motivo, /diz que a baixa deu certo, mas o ERP/)
})

test('chegou só um dos itens: parcial; quantidade menor também é parcial', () => {
  const a = conferirVenda(venda(), erp({ A: 2 }), CTX)
  assert.equal(a.categoria, 'parcial')
  assert.deepEqual(a.faltou, [{ codigo: 'B', esperado: 1, encontrado: 0 }])
  const b = conferirVenda(venda(), erp({ A: 1, B: 1 }), CTX)
  assert.equal(b.categoria, 'parcial')
  assert.equal(b.cmvCent, -500)
})

test('baixa em dobro: dobro, CMV inflado e motivo de reenvio', () => {
  const r = conferirVenda(venda({ baixa: { status: 'ok', tentativas: 2 } }), erp({ A: 4, B: 2 }, { recebimentos: 2 }), CTX)
  assert.equal(r.categoria, 'dobro')
  assert.equal(r.cmvCent, 2 * 500 + 200)
  assert.match(r.motivo, /mais de uma vez/)
})

test('falta um código e sobra outro: mista', () => {
  const r = conferirVenda(venda(), erp({ A: 3 }), CTX)
  assert.equal(r.categoria, 'mista')
  assert.equal(r.faltou[0].codigo, 'B')
  assert.equal(r.sobrou[0].codigo, 'A')
  assert.equal(r.cmvCent, 500 - 200)
})

test('saída de um código que o pedido não tem conta como sobra', () => {
  const r = conferirVenda(venda(), erp({ A: 2, B: 1, Z: 1 }), CTX)
  assert.equal(r.categoria, 'dobro')
  assert.deepEqual(r.sobrou, [{ codigo: 'Z', esperado: 0, encontrado: 1 }])
  assert.deepEqual(r.semCustoCodigos, ['Z']) // custo desconhecido não vira valor inventado
  assert.equal(r.cmvCent, 0)
})

test('item sem código não dá baixa: fica à parte; pedido só com itens sem código é sem_itens_baixaveis', () => {
  const sem = { nome: 'Pizza sem código', qtd: 1, valorCent: 5000 }
  const a = conferirVenda(venda({ semCodigo: [sem] }), erp({ A: 2, B: 1 }), CTX)
  assert.equal(a.categoria, 'ok')
  assert.deepEqual(a.semCodigo, [sem])
  const b = conferirVenda(venda({ esperado: [], semCodigo: [sem] }), erp({}), CTX)
  assert.equal(b.categoria, 'sem_itens_baixaveis')
  assert.match(b.motivo, /sem omie_codigo/)
  assert.equal(ehFalha(b), false)
})

test('produto de taxa é ignorado dos dois lados', () => {
  const r = conferirVenda(venda({ esperado: [{ codigo: 'A', qtd: 2 }, { codigo: '90875', qtd: 1 }] }), erp({ A: 2, '90875': 1 }), CTX)
  assert.equal(r.categoria, 'ok')
  const r2 = conferirVenda(venda({ esperado: [{ codigo: 'A', qtd: 2 }, { codigo: '90875', qtd: 1 }] }), erp({ A: 2 }), CTX)
  assert.equal(r2.categoria, 'ok')
})

test('mesmo código em dois itens soma antes de comparar (adicional + produto)', () => {
  const v = venda({ esperado: [{ codigo: 'A', qtd: 1 }, { codigo: 'A', qtd: 1 }] })
  assert.equal(conferirVenda(v, erp({ A: 2 }), CTX).categoria, 'ok')
  assert.equal(conferirVenda(v, erp({ A: 1 }), CTX).categoria, 'parcial')
})

test('quantidade fracionada compara em micro-unidades, sem erro de ponto flutuante', () => {
  const v = venda({ esperado: [{ codigo: 'A', qtd: 0.1 }, { codigo: 'A', qtd: 0.2 }] })
  assert.equal(conferirVenda(v, erp({ A: 0.3 }), CTX).categoria, 'ok')
  assert.equal(micro(0.1 + 0.2), 300000)
})

test('venda cancelada: sem saída líquida = ok; com saída sobrando = cancelada_com_baixa (CMV inflado)', () => {
  const ok = conferirVenda(venda({ status: 'canceled' }), erp({ A: 0 }), CTX)
  assert.equal(ok.categoria, 'cancelada_ok')
  const ruim = conferirVenda(venda({ status: 'canceled' }), erp({ A: 2, B: 1 }), CTX)
  assert.equal(ruim.categoria, 'cancelada_com_baixa')
  assert.equal(ruim.cmvCent, 2 * 500 + 200)
  assert.equal(ehFalha(ruim), true)
})

test('venda antes do marco não é falha; loja sem ERP não conta', () => {
  const antes = conferirVenda(venda({ criadoEm: '2026-09-20T12:00:00Z', baixa: null }), erp({}), CTX)
  assert.equal(antes.categoria, 'fora_do_marco')
  assert.equal(ehFalha(antes), false)
  const sem = conferirVenda(venda({ baixa: null }), erp({}), { ...CTX, semErp: true })
  assert.equal(sem.categoria, 'sem_erp')
})

test('faturamento (ODARA): uma linha com o mesmo valor ok; zero = faltou; duas = dobro; valor diferente', () => {
  const v = venda({ loja: 'ODARA' })
  const ok = conferirVenda(v, erp({ A: 2, B: 1 }, { faturamento: { linhas: 1, valorCent: 10000 } }), CTX_PROPRIO)
  assert.equal(ok.faturamento, 'ok')
  assert.equal(conferirVenda(v, erp({ A: 2, B: 1 }), CTX_PROPRIO).faturamento, 'faltou')
  assert.equal(conferirVenda(v, erp({ A: 2, B: 1 }, { faturamento: { linhas: 2, valorCent: 10000 } }), CTX_PROPRIO).faturamento, 'dobro')
  const dif = conferirVenda(v, erp({ A: 2, B: 1 }, { faturamento: { linhas: 1, valorCent: 9000 } }), CTX_PROPRIO)
  assert.equal(dif.faturamento, 'valor_diferente')
  assert.match(dif.faturamentoMotivo, /R\$ 90,00 x Vendas R\$ 100,00/)
  assert.equal(ehFalha(dif), true) // estoque ok, mas o faturamento difere
  assert.equal(conferirVenda(v, erp({ A: 2, B: 1 }), CTX).faturamento, 'nao_se_aplica') // Sertão
})

test('nota autorizada: ODARA precisa da mesma chave; Sertão precisa de omie_status ok', () => {
  const nota = { status: 'autorizada', chave: 'C1', omieStatus: null }
  const fat = { linhas: 1, valorCent: 10000 }
  assert.equal(conferirVenda(venda({ nota }), erp({ A: 2, B: 1 }, { faturamento: fat, nota: { chave: 'C1' } }), CTX_PROPRIO).nota, 'ok')
  assert.equal(conferirVenda(venda({ nota }), erp({ A: 2, B: 1 }, { faturamento: fat, nota: { chave: '' } }), CTX_PROPRIO).nota, 'nao_chegou')
  assert.equal(conferirVenda(venda({ nota: { ...nota, omieStatus: 'ok' } }), erp({ A: 2, B: 1 }), CTX).nota, 'ok')
  const r = conferirVenda(venda({ nota }), erp({ A: 2, B: 1 }), CTX)
  assert.equal(r.nota, 'nao_chegou')
  assert.match(r.notaMotivo, /vazio/)
  assert.equal(conferirVenda(venda({ nota: { ...nota, status: 'cancelada' } }), erp({ A: 2, B: 1 }), CTX).nota, 'sem_nota')
})

test('totais por loja somam por categoria, valor, CMV e itens sem código', () => {
  const rs = [
    conferirVenda(venda({ totalCent: 10000 }), erp({ A: 2, B: 1 }), CTX),
    conferirVenda(venda({ totalCent: 4000, baixa: null, semCodigo: [{ nome: 'x', qtd: 1, valorCent: 700 }] }), erp({}), CTX),
    conferirVenda(venda({ totalCent: 6000 }), erp({ A: 4, B: 2 }), CTX),
    conferirVenda(venda({ loja: 'ODARA', totalCent: 100 }), erp({ A: 2, B: 1 }), CTX_PROPRIO),
  ]
  const [s, o] = totaisPorLoja(rs)
  assert.equal(s.loja, 'ODARA'); assert.equal(o.loja, 'Sertão')
  assert.equal(o.vendas, 3)
  assert.equal(o.porCategoria.ok, 1); assert.equal(o.porCategoria.perdida, 1); assert.equal(o.porCategoria.dobro, 1)
  assert.equal(o.valorPorCategoria.perdida, 4000)
  assert.equal(o.cmvPerdidasCent, -1200)
  assert.equal(o.cmvInfladoCent, 1200)
  assert.equal(o.semCodigoItens, 1); assert.equal(o.semCodigoCent, 700)
})

test('meses: diferença = ERP menos Vendas; mês sem ERP fica nulo', () => {
  const l = compararMeses({ '2026-10': 10000, '2026-11': 5000 }, { '2026-10': 9000 })
  assert.deepEqual(l, [
    { mes: '2026-10', vendasCent: 10000, erpCent: 9000, diferencaCent: -1000 },
    { mes: '2026-11', vendasCent: 5000, erpCent: null, diferencaCent: null },
  ])
})

test('dumps da mesma noite: lê a data do nome e avisa quando diferem', () => {
  assert.equal(dataDoDump('/x/vendas-2026-11-21.dump'), '2026-11-21')
  assert.equal(dataDoDump('/x/ntb-estoque-20261121.sql.gz'), '2026-11-21')
  assert.equal(dataDoDump('sem-data.dump'), null)
  assert.equal(conferirMesmaNoite('vendas-2026-11-21.dump', 'ntb-estoque-20261121.sql.gz').ok, true)
  const d = conferirMesmaNoite('vendas-2026-11-21.dump', 'ntb-estoque-20261117.sql.gz')
  assert.equal(d.ok, false)
  assert.match(d.aviso, /noites diferentes \(Vendas 2026-11-21, ERP 2026-11-17\)/)
  assert.equal(conferirMesmaNoite('a.dump', 'b.dump').ok, false)
})

test('faturamento: diferença de até R$ 1,00 e 2% é arredondamento, não falha', () => {
  const v = venda({ loja: 'ODARA', totalCent: 50860, faturavelCent: 50860 })
  const r = conferirVenda(v, erp({ A: 2, B: 1 }, { faturamento: { linhas: 1, valorCent: 50818 } }), CTX_PROPRIO)
  assert.equal(r.faturamento, 'diferenca_pequena')
  assert.equal(ehFalha(r), false)
  assert.equal(conferirVenda(v, erp({ A: 2, B: 1 }, { faturamento: { linhas: 1, valorCent: 0 } }), CTX_PROPRIO).faturamento, 'valor_diferente')
})

test('faturamento compara com os itens não cancelados, não com o total gravado do pedido', () => {
  const v = venda({ loja: 'ODARA', totalCent: 48712, faturavelCent: 0, todosCancelados: true, esperado: [] })
  const r = conferirVenda(v, erp({}, { faturamento: { linhas: 1, valorCent: 0 } }), CTX_PROPRIO)
  assert.equal(r.categoria, 'sem_itens_baixaveis')
  assert.match(r.motivo, /cancelados/)
  assert.equal(r.faturamento, 'ok')
})

test('mesSaoPaulo: vira o mês pela hora de São Paulo, não por -3h fixo', () => {
  assert.equal(mesSaoPaulo('2026-12-01T02:59:59Z'), '2026-11') // 23:59:59 de 30/11 em Brasília
  assert.equal(mesSaoPaulo('2026-12-01T03:00:00Z'), '2026-12')
  assert.equal(mesSaoPaulo(new Date('2026-01-01T02:00:00Z')), '2025-12')
  assert.equal(mesSaoPaulo('2026-07-15T12:00:00Z'), '2026-07')
})

// ---------- ticket 35 (F-11): a cortesia e a taxa lançada não são "valor diferente" ----------
test('F-11: venda 100% cortesia fica com R$ 0,00 no ERP de propósito (regra do dono de 08/10), não é falha', () => {
  const v = venda({ loja: 'ODARA', totalCent: 138600, faturavelCent: 138600, cortesiaCent: 152460, pagoCent: 0 })
  const r = conferirVenda(v, erp({ A: 2, B: 1 }, { faturamento: { linhas: 1, valorCent: 0 } }), CTX_PROPRIO)
  assert.equal(r.faturamento, 'cortesia')
  assert.equal(ehFalha(r), false)
  // 100% cortesia com valor no ERP é falha de verdade
  assert.equal(conferirVenda(v, erp({ A: 2, B: 1 }, { faturamento: { linhas: 1, valorCent: 5000 } }), CTX_PROPRIO).faturamento, 'valor_diferente')
})

test('F-11: cortesia parcial tira do valor do ERP, até o tamanho da cortesia; fora dessa faixa é falha', () => {
  const v = venda({ loja: 'ODARA', totalCent: 16890, faturavelCent: 16890, cortesiaCent: 129, pagoCent: 18579 })
  assert.equal(conferirVenda(v, erp({ A: 2, B: 1 }, { faturamento: { linhas: 1, valorCent: 16773 } }), CTX_PROPRIO).faturamento, 'cortesia')
  assert.equal(conferirVenda(v, erp({ A: 2, B: 1 }, { faturamento: { linhas: 1, valorCent: 16890 } }), CTX_PROPRIO).faturamento, 'cortesia')
  assert.equal(conferirVenda(v, erp({ A: 2, B: 1 }, { faturamento: { linhas: 1, valorCent: 9000 } }), CTX_PROPRIO).faturamento, 'valor_diferente')
  assert.equal(conferirVenda(v, erp({ A: 2, B: 1 }, { faturamento: { linhas: 1, valorCent: 25000 } }), CTX_PROPRIO).faturamento, 'valor_diferente')
})

test('F-11: sem cortesia nada muda (o valor errado continua sendo falha)', () => {
  const v = venda({ loja: 'ODARA', totalCent: 50860, faturavelCent: 50860 })
  assert.equal(conferirVenda(v, erp({ A: 2, B: 1 }, { faturamento: { linhas: 1, valorCent: 0 } }), CTX_PROPRIO).faturamento, 'valor_diferente')
})

test('pagoSemCortesiaCent: soma das formas sem a cortesia; sem formas gravadas não dá para saber', () => {
  assert.deepEqual(pagoSemCortesiaCent({ methods: [{ method: 'CASH', amount: 120 }, { method: 'COURTESY', amount: 0.78 }] }), { pagoCent: 12000, cortesiaCent: 78 })
  assert.deepEqual(pagoSemCortesiaCent({ methods: [{ method: 'COURTESY', amount: '1524.6' }] }), { pagoCent: 0, cortesiaCent: 152460 })
  assert.deepEqual(pagoSemCortesiaCent({ methods: [] }), { pagoCent: 0, cortesiaCent: 0 }) // conta fechada em zero
  assert.deepEqual(pagoSemCortesiaCent({}), { pagoCent: null, cortesiaCent: 0 })
  assert.deepEqual(pagoSemCortesiaCent(null), { pagoCent: null, cortesiaCent: 0 })
})

test('chaveDaConta: pedidos da mesma conta (payment_id) viram uma venda só', () => {
  assert.equal(chaveDaConta({ payment_id: 'abc' }, 'p1'), chaveDaConta({ payment_id: 'abc' }, 'p2'))
  assert.notEqual(chaveDaConta({}, 'p1'), chaveDaConta({}, 'p2'))
})
