// rodar com: npx tsx scripts/testes/contagensRelatorios.test.ts
// Ticket 36 (F-26, F-27, F-28): as contagens do Excel/PDF, do Resumo e do filtro "Com nota" seguem a mesma regra da tela.
import assert from 'node:assert/strict';
import { montarPainelDeVendas, montarPainel } from '../../lib/reports/painelDia';
import { analisarVendas } from '../../lib/reports/analiseVendas';
import { estatisticasDoPeriodo } from '../../lib/reports/resumoVendas';
import { applySalesFilters, EMPTY_FILTERS } from '../../lib/reports/salesFilters';
import { agruparPorConta } from '../../lib/faturamento';

const it = (n: string, q: number, p: number) => ({ id: `${n}-${q}-${p}`, quantity: q, price_at_time: p, status: 'delivered', product: { name: n, category_id: 'c1' } });
const venda = (id: string, tipo: 'table' | 'counter', pd: any, itens: any[], extra: any = {}): any => ({ id, table_id: tipo === 'table' ? `M-${id}` : null, status: 'delivered', created_at: '2026-11-21T20:00:00Z', order_type: tipo, total: 0, payment_details: pd, order_items: itens, ...extra });
const paga = (valor: number, extra: any = {}) => ({ methods: [{ method: 'PIX', amount: valor }], ...extra });
const cortesia = { methods: [{ method: 'COURTESY', amount: 30 }] };

// Excel/PDF (F-26): item de conta zerada (cortesia 100% ou fechada em zero) não entra em "Itens vendidos", como na tela.
const vendas = [
  venda('1', 'table', paga(100), [it('Prato', 2, 50)]),
  venda('2', 'table', cortesia, [it('Suco', 3, 10)]),                 // 100% cortesia: conta zerada
  venda('3', 'counter', { methods: [{ method: 'PIX', amount: 0 }] }, [it('Agua', 4, 5)]), // fechada em zero
  venda('4', 'counter', paga(20), [it('Cafe', 1, 20)]),
];
const doHistorico = montarPainelDeVendas(vendas);
const daTela = analisarVendas(vendas, [{ id: 'c1', name: 'Cat' } as never]);
assert.equal(doHistorico.kpis.itens, 3, 'F-26: 2 pratos + 1 cafe; as contas zeradas não somam');
assert.equal(doHistorico.kpis.itens, daTela.kpis.itens, 'F-26: o arquivo conta itens como a tela de Relatórios');
assert.deepEqual(doHistorico.topProdutos.map((p) => p.nome).sort(), ['Cafe', 'Prato'], 'produto só de conta zerada não aparece nos mais vendidos');
const doFechamento = montarPainel({ loja: 'L', periodoLabel: 'x', geradoEm: new Date(), geradoPor: 'QA', excecoes: [], turnos: [], vendas } as never);
assert.equal(doFechamento.kpis.itens, 3, 'F-26: o fechamento do dia usa a mesma regra');

// Resumo (F-27): "Pedidos de mesa" conta só conta com valor, como "Pedidos".
const r = estatisticasDoPeriodo(vendas as never);
assert.equal(r.count, 2, 'pedidos com valor: 1 de mesa e 1 de balcão');
assert.equal(r.tableOrders, 1, 'F-27: a mesa em cortesia 100% não conta como pedido de mesa');
assert.ok(r.tableOrders <= r.count, 'pedidos de mesa nunca passam dos pedidos');
assert.equal(r.total, 120);
assert.equal(r.ticket, 60);

// "Com nota" (F-28): vale a nota autorizada, não o marcador emitir_nota do pagamento.
const v = [
  venda('a', 'table', paga(10, { emitir_nota: true }), [it('X', 1, 10)], { nota_autorizada: true }),
  venda('b', 'table', paga(10, { emitir_nota: true }), [it('X', 1, 10)], { nota_autorizada: false }),   // marcada, sem nota
  venda('c', 'table', paga(10, { emitir_nota: false }), [it('X', 1, 10)], { nota_autorizada: false }),
  venda('d', 'counter', paga(10), [it('X', 1, 10)], { nota_autorizada: true }),                          // nota sem o marcador
];
const ids = (inv: 'with' | 'without' | 'all') => applySalesFilters(v as never, { ...EMPTY_FILTERS, invoice: inv }).map((o) => o.id).join('');
assert.equal(ids('with'), 'ad', 'F-28: só as vendas com nota autorizada');
assert.equal(ids('without'), 'bc', 'Sem nota é o resto: com + sem = todas');
assert.equal(ids('all'), 'abcd');
// servidor antigo (sem o campo): cai no marcador de antes, nada some
const antigo = [venda('e', 'table', paga(10, { emitir_nota: true }), [it('X', 1, 10)]), venda('f', 'table', paga(10, { emitir_nota: false }), [it('X', 1, 10)])];
assert.equal(applySalesFilters(antigo as never, { ...EMPTY_FILTERS, invoice: 'with' }).map((o) => o.id).join(''), 'e', 'sem o campo do servidor vale o marcador antigo');
// conta com 2 pedidos: basta um com nota autorizada
const conta = agruparPorConta([
  venda('g1', 'table', paga(20, { payment_id: 'P1' }), [it('X', 1, 10)], { table_id: 'MG', nota_autorizada: false }),
  venda('g2', 'table', paga(20, { payment_id: 'P1' }), [it('X', 1, 10)], { table_id: 'MG', nota_autorizada: true }),
] as never[]);
assert.equal(conta.length, 1);
assert.equal((conta[0] as any).nota_autorizada, true, 'a conta agrupada tem nota se algum pedido dela tem');
console.log('contagensRelatorios: ok');
