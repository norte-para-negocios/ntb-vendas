// rodar com: npx tsx scripts/testes/dataDoPagamento.test.ts
// Ticket 31 (F-02, F-03, F-04, F-32): a venda vale o DIA DO PAGAMENTO (São Paulo), a conta com pedidos em dois dias entra uma vez só
// e a hora do Histórico é a do pedido principal (mais itens; empate, o mais antigo).
import assert from 'node:assert/strict';
import { agruparPorConta, instanteDoPagamento, instanteNoHistorico, diaDoPagamento, mesDoPagamento } from '../../lib/faturamento';
import { limitesDoMes } from '../../lib/reports/dia';

const item = (preco: number, qtd = 1) => ({ quantity: qtd, price_at_time: preco });
const pd = (extra: Record<string, unknown> = {}) => ({ payment_id: 'p1', total: 100, methods: [{ method: 'PIX', amount: 100 }], ...extra });
const pedido = (id: string, created_at: string, itens = [item(10)], pagamento: Record<string, unknown> | null = pd(), extra: Record<string, unknown> = {}) =>
  ({ id, table_id: 't1', status: 'delivered', created_at, payment_details: pagamento, order_items: itens, ...extra });

// ---- virada de mês: 21h de 31/10 em São Paulo é 00h de 01/11 em UTC ----
const as21h = pedido('a', '2026-11-01T00:00:00.000Z', [item(10)], null);
assert.equal(diaDoPagamento(as21h), '2026-10-31', 'venda das 21h de 31/10 (SP) é do dia 31/10');
assert.equal(mesDoPagamento(as21h), '2026-10', 'e do mês de outubro, não de novembro');
const as2059 = pedido('b', '2026-11-01T02:59:59.000Z', [item(10)], null);
assert.equal(mesDoPagamento(as2059), '2026-10', '23h59 de 31/10 ainda é outubro');
const meiaNoite = pedido('c', '2026-11-01T03:00:00.000Z', [item(10)], null);
assert.equal(mesDoPagamento(meiaNoite), '2026-11', '00h de 01/11 (SP) já é novembro');

// intervalo do mês em São Paulo (início inclusivo, fim exclusivo)
const [ini, fim] = limitesDoMes('2026-10');
assert.equal(ini.toISOString(), '2026-10-01T03:00:00.000Z');
assert.equal(fim.toISOString(), '2026-11-01T03:00:00.000Z');
const [iniDez, fimDez] = limitesDoMes('2026-12');
assert.equal(iniDez.toISOString(), '2026-12-01T03:00:00.000Z');
assert.equal(fimDez.toISOString(), '2027-01-01T03:00:00.000Z', 'dezembro termina em 1º de janeiro');
const dentro = (o: { created_at: string }) => { const t = new Date(instanteDoPagamento(o as never)).getTime(); return t >= ini.getTime() && t < fim.getTime(); };
assert.equal(dentro(as21h), true, 'a conta das 21h de 31/10 entra no filtro de outubro');
assert.equal(dentro(meiaNoite), false);

// ---- pedido aberto num dia e pago em outro: vale o pagamento (F-02) ----
const pagoDepois = pedido('d', '2026-11-18T15:00:00.000Z', [item(10)], pd({ pago_em: '2026-11-21T15:00:00.000Z' }));
assert.equal(diaDoPagamento(pagoDepois), '2026-11-21');
assert.equal(diaDoPagamento(pedido('e', '2026-11-18T15:00:00.000Z', [item(10)], pd())), '2026-11-18', 'sem pago_em (conta antiga) vale o dia em que foi aberta');

// ---- conta com pedidos em dois dias (F-04 e F-32) ----
const ped1 = pedido('p-01-10', '2026-10-01T22:00:00.000Z', [item(30)]);
const ped2 = pedido('p-02-10', '2026-10-02T15:00:00.000Z', [item(30)]);
const [conta] = agruparPorConta([ped2, ped1]); // a lista do servidor vem do mais novo para o mais antigo
assert.equal(agruparPorConta([ped2, ped1]).length, 1, 'os dois pedidos são UMA conta');
assert.equal(conta.id, 'p-01-10', 'empate de itens: o pedido principal é o mais antigo (F-32)');
assert.equal(conta.created_at, '2026-10-01T22:00:00.000Z', 'a hora mostrada no Histórico é a do pedido principal');
assert.equal(diaDoPagamento(conta), '2026-10-01', 'sem pago_em, a conta vale o dia do pedido mais antigo: não entra no dia 02/10');

// pago_em_conta (vem do servidor) manda, e a conta agrupada guarda o instante da conta inteira
const a = pedido('x1', '2026-10-19T19:44:00.000Z', [], pd({ payment_id: 'z' }), { pago_em_conta: '2026-10-19T20:00:00.000Z' });
const b = pedido('x2', '2026-11-14T19:58:00.000Z', [], pd({ payment_id: 'z' }), { pago_em_conta: '2026-10-19T20:00:00.000Z' });
const [mesa306] = agruparPorConta([b, a]);
assert.equal(mesa306.id, 'x1', 'mesa 306: sem itens nos dois, o principal é o pedido de 19/10, não o de 14/11');
assert.equal(diaDoPagamento(mesa306), '2026-10-19');
assert.equal(mesDoPagamento(mesa306), '2026-10', 'a linha extra de R$ 0,00 sai de novembro');

// quem tem mais itens continua principal
const grande = pedido('g', '2026-10-02T15:00:00.000Z', [item(10), item(10)]);
const pequeno = pedido('h', '2026-10-01T15:00:00.000Z', [item(10)]);
assert.equal(agruparPorConta([pequeno, grande])[0].id, 'g');

// Histórico: a linha mostra o pagamento quando ele foi gravado; conta antiga mostra a hora do pedido principal
assert.equal(instanteNoHistorico(pagoDepois), '2026-11-21T15:00:00.000Z');
assert.equal(instanteNoHistorico(pedido('i', '2026-10-19T19:44:00.000Z')), '2026-10-19T19:44:00.000Z');
assert.equal(instanteNoHistorico(mesa306), '2026-10-19T19:44:00.000Z', 'mesa 306: 19/10 16:44, não a hora do pedido de 14/11');

console.log('ok dataDoPagamento');
