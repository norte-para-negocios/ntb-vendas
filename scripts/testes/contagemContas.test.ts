// rodar com: npx tsx scripts/testes/contagemContas.test.ts
// Regra única de contagem (ticket 32, F-05 e F-06): a conta paga conta igual na tela, no Excel e no PDF, tenha ou não forma de pagamento
// registrada e tenha ou não turno de caixa. Conta sem forma vale o total gravado ou os itens (valorFaturado); conta sem turno entra no Painel do fechamento.
import assert from 'node:assert/strict';
import { montarPainel, montarPainelDeVendas } from '../../lib/reports/painelDia';
import { contaComoPaga } from '../../lib/faturamento';

const it = (n: string, q: number, p: number) => ({ id: n, quantity: q, price_at_time: p, status: 'delivered', product: { name: n, category_id: 'c1' } });
const venda = (id: string, mesa: string, pd: any, itens: any[] = [], status = 'delivered'): any => ({ id, table_id: mesa, status, created_at: '2026-11-21T20:00:00Z', order_type: 'table', total: 0, payment_details: pd, order_items: itens });
const com = (extra: any = {}) => ({ methods: [{ method: 'PIX', amount: 100 }], ...extra });

// regra única
assert.deepEqual(contaComoPaga(venda('a', 'M1', com())), { conta: true, recebido: 100 });
assert.deepEqual(contaComoPaga(venda('b', 'M2', null, [it('Prato', 1, 84)])), { conta: true, recebido: 84 }, 'sem forma e sem pagamento gravado: valor dos itens');
assert.deepEqual(contaComoPaga(venda('c', 'M3', { total: 24 }, [])), { conta: true, recebido: 24 }, 'sem forma: total gravado');
assert.deepEqual(contaComoPaga(venda('d', 'M4', { methods: [{ method: 'COURTESY', amount: 50 }] })), { conta: false, recebido: 0 }, 'cortesia não é conta paga');

// F-05: o painel do Histórico/Relatório conta a conta sem forma como a tela
const vendas = [
  venda('1', 'M1', com()),
  venda('2', 'M2', null, [it('Prato', 1, 84)]),            // sem forma de pagamento
  venda('3', 'M3', { total: 24 }),                          // sem forma, total gravado
  venda('4', 'M4', com(), [], 'canceled'),
];
const p = montarPainelDeVendas(vendas);
assert.equal(p.kpis.contas, 3, 'F-05: 3 contas (1 com forma + 2 sem forma)');
assert.equal(p.kpis.recebido, 208, 'F-05: 100 + 84 + 24');
assert.equal(p.formas.find((f) => f.key === 'PIX')!.total, 100, 'a conta sem forma não inventa forma');

// F-06: o Painel do fechamento inclui as contas sem turno (mesmo conjunto da aba Vendas)
const resumo: any = { totals_by_method: { PIX: 100 }, totals_by_card: {}, payments_count: 1, payments_total: 100, total_sangria: 0, total_suprimento: 0, service_fee_total: 0 };
const base = { loja: 'L', periodoLabel: '21/11/2026', geradoEm: new Date(), geradoPor: 'QA', excecoes: [] as any[] };
const doTurno = venda('t1', 'M1', com({ cash_shift_id: 'S1' }));
const semTurno = venda('t2', 'M2', { methods: [{ method: 'CASH', amount: 84 }] });   // paga sem turno
const semTurnoSemForma = venda('t3', 'M3', null, [it('Suco', 1, 24)]);
const f = montarPainel({ ...base, turnos: [{ id: 'S1', operador: 'X', abertoEm: '2026-11-21T10:00:00Z', fechadoEm: '2026-11-21T23:00:00Z', fundo: 0, contado: 0, resumo }], vendas: [doTurno, semTurno, semTurnoSemForma] } as any);
assert.equal(f.kpis.contas, 3, 'F-06: 1 do turno + 2 sem turno');
assert.equal(f.kpis.recebido, 208, 'F-06: 100 do turno + 84 + 24 fora de turno');
assert.equal(f.formas.find((x) => x.key === 'CASH')!.total, 84, 'forma da conta sem turno entra nas formas');

// sem nenhuma venda sem turno, nada muda; venda cancelada sem turno não entra; conta de outro turno não entra
const so = montarPainel({ ...base, turnos: [{ id: 'S1', operador: 'X', abertoEm: '2026-11-21T10:00:00Z', fechadoEm: '2026-11-21T23:00:00Z', fundo: 0, contado: 0, resumo }], vendas: [doTurno, venda('c', 'M9', com(), [], 'canceled')] } as any);
assert.equal(so.kpis.contas, 1);
assert.equal(so.kpis.recebido, 100);
const outro = montarPainel({ ...base, turnos: [], vendas: [venda('o', 'M8', com({ cash_shift_id: 'SX' }))] } as any);
assert.equal(outro.kpis.contas, 0, 'conta de outro turno (fora da lista) não é "sem turno": segue só no resumo do turno dela');
console.log('contagemContas: ok');
