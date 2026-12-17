/* eslint-disable @typescript-eslint/no-explicit-any -- teste: o JSON do banco e as vendas de exemplo são montados à mão */
// rodar com: npx tsx scripts/testes/fechamentoDescontoTela.test.ts
// Ticket 04 do desconto-gerente (15/12/2026): fechamento (tela, impressão, sem internet) e relatórios com o desconto liberado pelo
// gerente, a cortesia com quem liberou e o consumo por sócio. A SQL do resumo é testada em fechamentoComDesconto.test.ts.
import assert from 'node:assert/strict';
import type { CashShiftSummary } from '../../lib/api';
import { descontosDoTurno, cortesiaPorLiberador, detalheDoResumo, dadosDoFechamento, formasSemCortesia, rotuloMotivoDesconto } from '../../lib/caixaResumo';
import { buildCashClosingText } from '../../lib/print';
import { resumoSemServidor } from '../../lib/offline/resumoTurno';
import { decomporVenda, descontoDoGerente, valorFaturado } from '../../lib/faturamento';
import { analisarVendas, contasDoRecorte, rotuloDoDescontoDaConta, FILTROS_VAZIOS } from '../../lib/reports/analiseVendas';
import { buildRelatorioCompletoHtml, tabelaContas, TODAS_AS_SECOES } from '../../lib/reports/relatorioCompletoHtml';

const n2 = (v: number) => Math.round(v * 100) / 100;

// ---------------------------------------------------------------------------------------------------------------------------------
// Resumo do turno como o servidor devolve (migration 214 revisada): cenário do teste SQL.
const resumo = {
  shift: { id: 't1', opening_float: 100, opened_at: '2026-12-15T17:00:00Z', closed_at: null },
  totals_by_method: { PIX: 172, CASH: 45.01, VOUCHER: 20, COURTESY: 80 }, totals_by_brand: {}, totals_by_card: {},
  payments_count: 5, payments_total: 237.01, total_sangria: 0, total_suprimento: 0, expected_cash: 145.01, closing_counted_cash: null, difference: null,
  service_fee_total: 13, service_fee_count: 2, items_total: 340, items_count: 5, discount_total: 0, other_fees_total: 0, overpaid_total: 0,
  courtesy_total: 80, courtesy_partial_total: 0, courtesy_count: 3, zeroed_count: 0, canceled_items_total: 0, canceled_items_count: 0, refunded_count: 0, refunded_total: 0, staff_count: 0, staff_total: 0,
  courtesy_by_reason: { CORTESIA: { total: 65, contas: 2 }, SOCIOS: { total: 15, contas: 1 } },
  courtesy_by_partner: { 'João': { total: 15, contas: 1 } },
  courtesy_by_authorizer: { 'Gerente Teste': { total: 40, contas: 2 }, 'Sem registro': { total: 40, contas: 1 } },
  manager_discount_total: 115.99, manager_discount_count: 3,
  discount_by_reason: { SOCIO: { total: 11, contas: 1 }, CLIENTE: { total: 5, contas: 1 }, OUTRO: { total: 99.99, contas: 1 } },
  discount_breakdown: [
    { motivo: 'OUTRO', autorizado_por: 'Ana Gerente', total: 99.99, contas: 1 }, { motivo: 'SOCIO', autorizado_por: 'Ana Gerente', total: 11, contas: 1 }, { motivo: 'CLIENTE', autorizado_por: 'Beto Dono', total: 5, contas: 1 },
  ],
  discount_by_partner: { Maria: { total: 11, contas: 1 } },
  accounts: [{ quando: '2026-12-15T18:00:00Z', mesa: '3', tipo: 'mesa', operador: 'Caixa', itens: 100, desconto: 0, desconto_gerente: 11, taxa: 10, outras: 0, excesso: 0, cortesia: 0, recebido: 99, cancelado: 0, estornada: false, formas: [{ method: 'PIX', brand: null, amount: 99 }] }],
} as unknown as CashShiftSummary;

// Helpers do resumo
const d = descontosDoTurno(resumo);
assert.equal(d.total, 115.99); assert.equal(d.contas, 3);
assert.deepEqual(d.porMotivo.map((m) => m.motivo), ['SOCIO', 'CLIENTE', 'OUTRO']); // ordem fixa da tela
assert.deepEqual(d.liberacoes.map((l) => [l.motivo, l.autorizadoPor, l.total]), [['OUTRO', 'Ana Gerente', 99.99], ['SOCIO', 'Ana Gerente', 11], ['CLIENTE', 'Beto Dono', 5]]);
assert.deepEqual(d.porSocio, [{ socio: 'Maria', total: 11, contas: 1 }]);
assert.equal(rotuloMotivoDesconto('SOCIO'), 'Sócio');
assert.deepEqual(cortesiaPorLiberador(resumo).map((c) => [c.autorizadoPor, c.total]), [['Gerente Teste', 40], ['Sem registro', 40]]);
// Banco sem a 214 revisada, ou turno só de app antigo: nada novo aparece
const antigo = { ...resumo, manager_discount_total: undefined, manager_discount_count: undefined, discount_by_reason: undefined, discount_breakdown: undefined, discount_by_partner: undefined, courtesy_by_authorizer: undefined } as unknown as CashShiftSummary;
assert.deepEqual(descontosDoTurno(antigo), { total: 0, contas: 0, porMotivo: [], liberacoes: [], porSocio: [] });
assert.deepEqual(cortesiaPorLiberador(antigo), []);
assert.deepEqual(cortesiaPorLiberador({ ...resumo, courtesy_by_authorizer: { 'Sem registro': { total: 80, contas: 3 } } } as unknown as CashShiftSummary), [], 'só "Sem registro" = sem linha nova');

// detalhe da tela
const det = detalheDoResumo(resumo)!;
assert.equal(det.descontoGerente?.total, 115.99);
assert.equal(det.cortesia.porLiberador?.length, 2);
assert.equal(det.contas[0].descontoGerente, 11);
// a conta fecha com o desconto liberado: itens - cupom - gerente + taxa + outras + a mais - cortesia em conta paga = faturado
assert.equal(n2(det.itens - det.desconto - (det.descontoGerente?.total ?? 0) + det.taxa + det.outras + det.excesso - det.cortesiaParcial), det.faturado);

// ---------------------------------------------------------------------------------------------------------------------------------
// Impressão do fechamento
const baseImpressao = { storeName: 'Loja TESTE', operador: 'Caixa', abertoEm: new Date('2026-12-15T14:00:00-03:00'), fechadoEm: new Date('2026-12-15T22:00:00-03:00') };
const imprime = (r: CashShiftSummary, mm = 80) => buildCashClosingText({ ...baseImpressao, ...dadosDoFechamento(r, { storeName: 'Loja TESTE', operador: 'Caixa' }), paperWidthMm: mm });
for (const mm of [80, 58]) {
  const txt = imprime(resumo, mm);
  const l = txt.split('\n');
  assert.ok(l.filter((x) => x.length > 0).every((x) => x.length <= 32), `[${mm}] nenhuma linha passa de 32 colunas: ${l.find((x) => x.length > 32)}`);
  const i = l.indexOf('*** Descontos ***');
  assert.ok(i > 0, 'seção Descontos');
  const sec = l.slice(i, l.indexOf('*** Resumo de Vendas ***'));
  assert.ok(sec.some((x) => x.startsWith('Socio (1 conta)') && x.endsWith('11,00')));
  assert.ok(sec.some((x) => x.startsWith('Cliente (1 conta)') && x.endsWith('5,00')));
  assert.ok(sec.some((x) => x.startsWith('Outro (1 conta)') && x.endsWith('99,99')));
  assert.ok(sec.some((x) => x.includes('Maria') && x.endsWith('11,00')), 'por sócio');
  assert.ok(sec.some((x) => x.includes('Liberou: Ana Gerente') && x.endsWith('99,99')), 'quem liberou');
  assert.ok(sec.some((x) => x.includes('Liberou: Beto Dono') && x.endsWith('5,00')));
  assert.ok(sec.some((x) => x.startsWith('TOTAL (3 contas)') && x.endsWith('115,99')));
  assert.ok(l.some((x) => x.startsWith('Desconto NAO entra')) && l.some((x) => x === 'faturamento.'), 'aviso do desconto (quebrado em linhas curtas)');
  // cortesia com quem liberou
  assert.ok(txt.includes('Liberada por:') && l.some((x) => x.includes('Gerente Teste (2)') && x.endsWith('40,00')));
  // linha da conta que fecha
  assert.ok(l.some((x) => x.startsWith('(-) Descontos liberados') && x.endsWith('-115,99')), 'linha na conta do faturamento');
  assert.ok(l.some((x) => x.startsWith('= Total faturado') && x.endsWith('237,01')));
  // voucher como linha própria nas formas
  assert.ok(l.some((x) => x.startsWith('Voucher') && x.endsWith('20,00')), 'voucher como forma própria');
}
// Sem nada novo (app antigo), a impressão é igual à de antes: nenhuma seção nova
const semNovo = imprime(antigo);
assert.ok(!semNovo.includes('*** Descontos ***') && !semNovo.includes('Liberada por') && !semNovo.includes('Descontos liberados'));
// Desconto por motivo/liberação continua seguro com nome longo e acento (térmica sem acento)
const nomeLongo = imprime({ ...resumo, discount_breakdown: [{ motivo: 'SOCIO', autorizado_por: 'José da Conceição Albuquerque Neto', total: 11, contas: 1 }] } as unknown as CashShiftSummary);
assert.ok(nomeLongo.split('\n').every((x) => x.length <= 32 || x === ''), 'nome longo não estoura a coluna');
assert.ok(!/[ãçé]/.test(nomeLongo.split('*** Descontos ***')[1].split('*** Resumo de Vendas ***')[0]), 'sem acento na seção');

// ---------------------------------------------------------------------------------------------------------------------------------
// Fechamento sem internet: o desconto e a cortesia liberada entram na fila e saem iguais ao do servidor
const turno = { id: 't1', opening_float: 100, opened_at: '2026-12-15T17:00:00Z' } as CashShiftSummary['shift'];
const base0 = { shift: turno, totals_by_method: {}, totals_by_brand: {}, totals_by_card: {}, payments_count: 0, payments_total: 0, total_sangria: 0, total_suprimento: 0, expected_cash: 100, closing_counted_cash: null, difference: null } as unknown as CashShiftSummary;
const desc = (motivo: string, v: number, bruto: number, extra: object = {}) => ({ tipo: 'VALUE', valor: v, total_desconto: v, total_bruto: bruto, motivo, autorizacao_id: null, autorizado_por: 'Ana Gerente', ...extra });
const fila = [
  { type: 'close_table_session', payload: { paymentData: { cash_shift_id: 't1', payment_id: 'a', methods: [{ method: 'PIX', amount: 99 }], discount: desc('SOCIO', 11, 110, { partner_name: 'Maria' }) } } },
  { type: 'registrar_pagamento_balcao', payload: { paymentData: { cash_shift_id: 't1', payment_id: 'b', methods: [{ method: 'CASH', amount: 45 }], discount: desc('CLIENTE', 5, 50, { autorizado_por: 'Beto Dono' }) } } },
  { type: 'close_counter_order', payload: { paymentData: { cash_shift_id: 't1', payment_id: 'c', methods: [{ method: 'CASH', amount: 0.01 }], discount: desc('OUTRO', 99.99, 100, { motivo_texto: 'aniversário' }) } } },
  // a entrega do balcão repete o pagamento: conta uma vez só
  { type: 'close_counter_order', payload: { paymentData: { cash_shift_id: 't1', payment_id: 'c', methods: [{ method: 'CASH', amount: 0.01 }], discount: desc('OUTRO', 99.99, 100) } } },
  { type: 'close_table_session', payload: { paymentData: { cash_shift_id: 't1', payment_id: 'd', methods: [{ method: 'COURTESY', amount: 25, courtesy_reason: 'CORTESIA', authorized_by: 'Ana Gerente' }] } } },
  { type: 'close_table_session', payload: { paymentData: { cash_shift_id: 't1', payment_id: 'e', methods: [{ method: 'COURTESY', amount: 15, courtesy_reason: 'SOCIOS', partner_name: 'João', authorized_by: 'ana  gerente' }] } } },
  // outro turno e desconto sem valor: ignorados
  { type: 'close_table_session', payload: { paymentData: { cash_shift_id: 'outro', payment_id: 'f', methods: [{ method: 'PIX', amount: 50 }], discount: desc('SOCIO', 5, 55) } } },
];
const off = resumoSemServidor(turno, base0, fila);
assert.equal(off.payments_total, 144.01);
assert.equal(off.manager_discount_total, 115.99);
assert.equal(off.manager_discount_count, 3);
assert.deepEqual(off.discount_by_reason, { SOCIO: { total: 11, contas: 1 }, CLIENTE: { total: 5, contas: 1 }, OUTRO: { total: 99.99, contas: 1 } });
assert.deepEqual(off.discount_breakdown!.map((x) => [x.motivo, x.autorizado_por, x.total]), [['OUTRO', 'Ana Gerente', 99.99], ['SOCIO', 'Ana Gerente', 11], ['CLIENTE', 'Beto Dono', 5]]);
assert.deepEqual(off.discount_by_partner, { Maria: { total: 11, contas: 1 } });
assert.deepEqual(off.courtesy_by_authorizer, { 'Ana Gerente': { total: 40, contas: 2 } });
assert.equal(off.courtesy_total, 40);
assert.equal(off.expected_cash, 145.01);
// mesma leitura da tela que o resumo do servidor
assert.equal(descontosDoTurno(off).porMotivo.length, 3);
assert.deepEqual(formasSemCortesia(off.totals_by_method).find((f) => f.key === 'PIX')?.total, 99);
// fila sem nada novo: resumo sem chaves novas
const offAntigo = resumoSemServidor(turno, base0, [{ type: 'close_table_session', payload: { paymentData: { cash_shift_id: 't1', payment_id: 'z', methods: [{ method: 'PIX', amount: 10 }] } } }]);
assert.equal(offAntigo.manager_discount_total, undefined);
assert.equal(offAntigo.discount_breakdown, undefined);
assert.equal(offAntigo.courtesy_by_authorizer, undefined);

// ---------------------------------------------------------------------------------------------------------------------------------
// Faturamento: líquido do desconto e a taxa de serviço não some
const venda = (id: string, itens: ([number] | [number, string])[], metodos: object[], pd: object = {}, extra: object = {}) => ({
  id, created_at: '2026-12-15T20:00:00Z', status: 'delivered', order_type: 'table', tables: { number: 5 },
  order_items: itens.map(([preco, fee]: [number, string?]) => ({ product_id: 'p', product: { name: 'Prato', category_id: 'c', ...(fee ? { fee_type: fee } : {}) }, quantity: 1, price_at_time: preco, status: 'delivered', added_by_role: 'garcom', added_by_name: 'Talis' })),
  payment_details: { payment_id: `p-${id}`, operador_nome: 'Caixa', methods: metodos, ...pd }, ...extra,
}) as any;
const cfg = { cobraTaxa: true, percentual: 0.1 };
const dg = (motivo: string, v: number, bruto: number, extra: object = {}) => ({ discount: desc(motivo, v, bruto, extra) });
const comDesconto = venda('v1', [[100]], [{ method: 'PIX', amount: 99 }], { total: 99, ...dg('SOCIO', 11, 110, { partner_name: 'Maria' }) });
assert.equal(valorFaturado(comDesconto), 99, 'faturamento é o cobrado, líquido');
const dc = decomporVenda(comDesconto, cfg);
assert.equal(dc.descontoGerente, 11);
assert.equal(dc.taxa, 10, 'a taxa de serviço continua sendo 10, não some com o desconto');
assert.equal(n2(dc.itens - dc.desconto - dc.descontoGerente + dc.taxa + dc.outras + dc.excesso), dc.bruto, 'a conta fecha');
assert.equal(decomporVenda(venda('v0', [[100]], [{ method: 'PIX', amount: 110 }]), cfg).descontoGerente, 0);
assert.equal(descontoDoGerente(venda('v0', [[100]], [{ method: 'PIX', amount: 110 }])), null, 'pedido antigo sem desconto');
// 99%: venda normal, sobra 0,01, conta paga
const v99 = venda('v99', [[100]], [{ method: 'CASH', amount: 0.01 }], { total: 0.01, ...dg('OUTRO', 99.99, 100, { motivo_texto: 'aniversario' }) });
assert.equal(valorFaturado(v99), 0.01);
assert.equal(decomporVenda(v99, cfg).taxa, 0);

// ---------------------------------------------------------------------------------------------------------------------------------
// Relatórios (painel, lista, PDF)
const vendas = [
  comDesconto,
  venda('v2', [[50]], [{ method: 'CASH', amount: 45 }], { total: 45, ...dg('CLIENTE', 5, 50, { autorizado_por: 'Beto Dono' }) }, { order_type: 'counter' }),
  v99,
  venda('v3', [[40]], [{ method: 'PIX', amount: 40 }]),
  venda('v4', [[25]], [{ method: 'COURTESY', amount: 25, courtesy_reason: 'CORTESIA', authorized_by: 'Ana Gerente' }]),
];
const a = analisarVendas(vendas, [{ id: 'c', name: 'Pratos' }], FILTROS_VAZIOS, cfg);
assert.equal(a.kpis.faturamento, 184.01, 'faturamento líquido: 99 + 45 + 0,01 + 40');
assert.equal(a.kpis.contas, 4);
assert.deepEqual(a.kpis.descontos, { valor: 115.99, contas: 3 });
assert.equal(a.kpis.taxaServico, 10);
assert.equal(a.kpis.cortesia, 0); // como sempre: o KPI só soma cortesia de conta que também teve pagamento
assert.deepEqual(a.descontos.map((x) => [x.motivo, x.autorizadoPor, x.valor, x.contas]), [['OUTRO', 'Ana Gerente', 99.99, 1], ['SOCIO', 'Ana Gerente', 11, 1], ['CLIENTE', 'Beto Dono', 5, 1]]);
assert.deepEqual(a.descontosPorSocio, [{ socio: 'Maria', valor: 11, contas: 1 }]);
const contaDesc = a.contas.find((c) => c.id === 'v1')!;
assert.equal(contaDesc.total, 99);
assert.equal(contaDesc.desconto, 11);
assert.equal(contaDesc.descontoRotulo, 'Sócio · Maria · liberado por Ana Gerente');
assert.equal('desconto' in a.contas.find((c) => c.id === 'v3')!, false, 'conta sem desconto não ganha campo');
assert.equal(rotuloDoDescontoDaConta({ motivo: 'OUTRO', motivo_texto: 'aniversario', autorizado_por: 'Ana' }), 'Outro · aniversario · liberado por Ana');
// filtro "só com desconto" e recorte clicado
const fa = analisarVendas(vendas, [{ id: 'c', name: 'Pratos' }], { ...FILTROS_VAZIOS, desconto: true }, cfg);
assert.equal(fa.kpis.contas, 3);
assert.equal(fa.kpis.faturamento, 144.01);
assert.deepEqual(contasDoRecorte(vendas, [], FILTROS_VAZIOS, { desconto: true }).map((c) => c.id).sort(), ['v1', 'v2', 'v99']);
assert.deepEqual(contasDoRecorte(vendas, [], FILTROS_VAZIOS, { descontoMotivo: 'CLIENTE' }).map((c) => c.id), ['v2']);
// com filtro de item o desconto não entra (valores = itens filtrados, sem taxa)
const modoItens = analisarVendas(vendas, [{ id: 'c', name: 'Pratos' }], { ...FILTROS_VAZIOS, operador: 'Talis' }, cfg);
assert.deepEqual(modoItens.kpis.descontos, { valor: 0, contas: 0 });
assert.deepEqual(modoItens.descontos, []);
// sem desconto nenhum: nada novo
const sem = analisarVendas([vendas[3]], [{ id: 'c', name: 'Pratos' }], FILTROS_VAZIOS, cfg);
assert.deepEqual(sem.kpis.descontos, { valor: 0, contas: 0 });
assert.deepEqual(sem.descontos, []);

// PDF: seção própria, coluna Desconto só quando há
const meta = { loja: 'Loja TESTE', periodoLabel: 'Hoje', geradoEm: new Date(), geradoPor: 'Teste' };
assert.ok(TODAS_AS_SECOES.includes('descontos'));
const htmlDesc = buildRelatorioCompletoHtml(a, meta, ['descontos']);
assert.ok(htmlDesc.includes('Descontos liberados') && htmlDesc.includes('Ana Gerente') && htmlDesc.includes('Beto Dono') && htmlDesc.includes('99,99'));
assert.ok(buildRelatorioCompletoHtml(a, meta, ['resumo']).includes('Descontos liberados'));
assert.ok(!buildRelatorioCompletoHtml(sem, meta, ['resumo']).includes('Descontos liberados'), 'sem desconto, sem card novo');
const tabela = tabelaContas('Contas', a.contas);
assert.ok(tabela.includes('<th>Desconto</th>') && tabela.includes('Sócio · Maria · liberado por Ana Gerente') && tabela.includes('colspan="6"'));
const tabelaSem = tabelaContas('Contas', sem.contas);
assert.ok(!tabelaSem.includes('<th>Desconto</th>') && tabelaSem.includes('colspan="5"'), 'sem desconto, a tabela é a de antes');

console.log('fechamentoDescontoTela: ok');
