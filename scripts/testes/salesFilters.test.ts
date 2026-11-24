// rodar com: npx tsx scripts/testes/salesFilters.test.ts
import assert from 'node:assert/strict';
import { applySalesFilters, describeFilters, activeFilterCount, filtrarPorPeriodoDoPagamento, EMPTY_FILTERS } from '../../lib/reports/salesFilters';

const o = (id: string, extra: any = {}) => ({ id, status: 'delivered', order_type: 'table', total: 10, created_at: '2026-10-03T22:00:00Z', tables: { number: 8 }, order_items: [], ...extra });
const pago = (operador: string, methods: any[], emitir = true) => ({ operador_nome: operador, emitir_nota: emitir, methods });

const orders: any[] = [
  o('a', { payment_details: pago('Claudia', [{ method: 'CREDIT', brand: 'visa', amount: 10 }]) }),
  o('b', { payment_details: pago('Renato', [{ method: 'PIX', amount: 10 }], false), tables: { number: 11 } }),
  o('c', { status: 'canceled' }), // sem payment_details
  o('d', { payment_details: pago('Claudia', [{ method: 'DEBIT', brand: 'mastercard', amount: 10 }]), created_at: '2026-10-04T02:30:00Z' }), // 23:30 BRT do dia 03
];

assert.equal(applySalesFilters(orders, EMPTY_FILTERS).length, 4, 'sem filtro devolve tudo');
assert.deepEqual(applySalesFilters(orders, { ...EMPTY_FILTERS, operator: 'Claudia' }).map((x) => x.id), ['a', 'd']);
assert.deepEqual(applySalesFilters(orders, { ...EMPTY_FILTERS, method: 'PIX' }).map((x) => x.id), ['b']);
assert.deepEqual(applySalesFilters(orders, { ...EMPTY_FILTERS, brand: 'visa' }).map((x) => x.id), ['a']);
assert.deepEqual(applySalesFilters(orders, { ...EMPTY_FILTERS, table: '11' }).map((x) => x.id), ['b']);
assert.deepEqual(applySalesFilters(orders, { ...EMPTY_FILTERS, status: 'canceled' }).map((x) => x.id), ['c']);
assert.deepEqual(applySalesFilters(orders, { ...EMPTY_FILTERS, invoice: 'without' }).map((x) => x.id), ['b']);
// Review Focus 2: pedido sem payment_details não vira "Dinheiro" nem quebra
assert.equal(applySalesFilters(orders, { ...EMPTY_FILTERS, method: 'CASH' }).length, 0);
// Review Focus 5: 02:30Z = 23:30 em Bahia (UTC-3); faixa 23:00-23:59 pega só o 'd'
assert.deepEqual(applySalesFilters(orders, { ...EMPTY_FILTERS, hourFrom: '23:00', hourTo: '23:59' }).map((x) => x.id), ['d']);
assert.deepEqual(applySalesFilters(orders, { ...EMPTY_FILTERS, hourFrom: '19:00', hourTo: '19:30' }).map((x) => x.id), ['a', 'b', 'c']); // 22:00Z = 19:00 BRT
// combinação (AND)
assert.deepEqual(applySalesFilters(orders, { ...EMPTY_FILTERS, operator: 'Claudia', method: 'DEBIT' }).map((x) => x.id), ['d']);
// chips
assert.equal(activeFilterCount(EMPTY_FILTERS), 0);
assert.deepEqual(describeFilters({ ...EMPTY_FILTERS, operator: 'Claudia', method: 'CREDIT' }).map((c) => c.label), ['Operador: Claudia', 'Forma: Crédito']);
// M12 (revisão do Vendas): faixa de horário e período valem pelo instante do PAGAMENTO, como o servidor (não pela hora em que o pedido abriu)
// pedido aberto às 09:00 BRT (12:00Z), pago às 19:00 BRT (22:00Z) de 03/10; pedido aberto às 21:30 BRT de 03/10 (00:30Z de 04/10), pago às 00:10 BRT de 04/10
const tarde: any[] = [
  o('p1', { created_at: '2026-10-03T12:00:00Z', payment_details: { ...pago('Claudia', [{ method: 'PIX', amount: 10 }]), pago_em: '2026-10-03T22:00:00Z' } }),
  o('p2', { created_at: '2026-10-04T00:30:00Z', pago_em_conta: '2026-10-04T03:10:00Z', payment_details: pago('Renato', [{ method: 'PIX', amount: 10 }]) }),
  o('p3', { created_at: '2026-10-03T13:00:00Z' }), // conta antiga sem pagamento gravado: vale a hora do pedido
];
assert.deepEqual(applySalesFilters(tarde, { ...EMPTY_FILTERS, hourFrom: '19:00', hourTo: '19:30' }).map((x) => x.id), ['p1'], 'faixa das 19h pega o pago às 19h, não o aberto às 9h');
assert.deepEqual(applySalesFilters(tarde, { ...EMPTY_FILTERS, hourFrom: '09:00', hourTo: '09:30' }).map((x) => x.id), [], 'faixa das 9h não pega o pedido que só foi pago às 19h');
assert.deepEqual(applySalesFilters(tarde, { ...EMPTY_FILTERS, hourFrom: '10:00', hourTo: '10:30' }).map((x) => x.id), ['p3'], 'sem pagamento gravado vale a hora do pedido (10:00 BRT)');
assert.deepEqual(filtrarPorPeriodoDoPagamento(tarde, { start: '2026-10-04', end: '2026-10-04' }).map((x) => x.id), ['p2'], 'dia 04 (São Paulo): só o pago às 00:10 de 04/10');
assert.deepEqual(filtrarPorPeriodoDoPagamento(tarde, { start: '2026-10-03', end: '2026-10-03' }).map((x) => x.id), ['p1', 'p3'], 'dia 03: p2 foi aberto no dia 03 mas pago no 04');
assert.deepEqual(filtrarPorPeriodoDoPagamento(tarde, { month: '2026-10' }).length, 3);
assert.deepEqual(filtrarPorPeriodoDoPagamento(tarde, {}).length, 3, 'sem período devolve tudo');
console.log('salesFilters: ok');
