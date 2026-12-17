// rodar com: npx tsx scripts/testes/voucherFormaPropria.test.ts
// Voucher é forma de pagamento PRÓPRIA (15/12/2026, anotação 3 do spec desconto-gerente), não cortesia: method 'VOUCHER' em
// payment_details.methods[], entra no faturamento, aparece como linha própria no fechamento e na nota sai como tPag 99 + xPag.
import assert from 'node:assert/strict';
import { getPaymentMethodLabel, getPaymentEntryLabel, metodoDoBotaoDePagamento, PAYMENT_METHOD_LABELS } from '../../lib/labels';
import { completarFormas, formasSemCortesia } from '../../lib/caixaResumo';
import { resumoSemServidor } from '../../lib/offline/resumoTurno';
import { cortesiaDaVenda, valorFaturado } from '../../lib/faturamento';
import { isValidPaymentDetails } from '../../lib/server/detalhesPagamento';
import { montarXmlNota, pagamentosDoXml, TPAG_VOUCHER, XPAG_VOUCHER, type MontarXmlParams } from '../../lib/fiscal/xml';
import { montarPayloadIncluirNfce } from '../../lib/omie/nota-fiscal';
import { completarPagamentosComVenda } from '../../lib/fiscal/payloadOmieDoXml';
import type { CashShiftSummary } from '../../lib/api';

// Botão e rótulos
assert.deepEqual(metodoDoBotaoDePagamento('VOUCHER'), { method: 'VOUCHER' }); // sem courtesy_reason
assert.equal(getPaymentMethodLabel('VOUCHER'), 'Voucher');
assert.equal(getPaymentEntryLabel({ method: 'VOUCHER' }), 'Voucher');
assert.ok('VOUCHER' in PAYMENT_METHOD_LABELS);
assert.equal(getPaymentMethodLabel('METODO_DO_FUTURO'), 'METODO_DO_FUTURO'); // desconhecido cai no código, sem quebrar

// Servidor aceita a forma nova
assert.equal(isValidPaymentDetails({ total: 30, methods: [{ method: 'VOUCHER', amount: 30 }] }), true);
assert.equal(isValidPaymentDetails({ total: 30, methods: [{ method: 'COURTESY', amount: 30, courtesy_reason: 'SOCIOS', partner_name: 'Ana' }] }), true);
assert.equal(isValidPaymentDetails({ total: 30, methods: [{ method: 'COURTESY', amount: 30, partner_name: 7 }] }), false);

// Faturamento: voucher é faturado, cortesia não
const venda = { id: 'o1', payment_details: { total: 50, methods: [{ method: 'VOUCHER', amount: 30 }, { method: 'CASH', amount: 20 }, { method: 'COURTESY', amount: 10 }] } };
assert.equal(valorFaturado(venda), 50);
assert.equal(cortesiaDaVenda(venda), 10);

// Fechamento: linha própria "Voucher", fora da cortesia
const base = {
  shift: { id: 't1', opening_float: 100 }, totals_by_method: { CASH: 50, VOUCHER: 30 }, totals_by_brand: {}, totals_by_card: {},
  payments_count: 1, payments_total: 80, total_sangria: 0, total_suprimento: 0, expected_cash: 150, closing_counted_cash: null, difference: null,
} as unknown as CashShiftSummary;
const formas = formasSemCortesia(base.totals_by_method);
assert.deepEqual(formas.map((f) => [f.key, f.label, f.total]), [['CASH', 'Dinheiro', 50], ['PIX', 'PIX', 0], ['DEBIT', 'Débito', 0], ['CREDIT', 'Crédito', 0], ['VOUCHER', 'Voucher', 30]]);
assert.deepEqual(completarFormas({ CASH: 1 }).map((f) => f.key), ['CASH', 'PIX', 'DEBIT', 'CREDIT']); // sem voucher, nada novo aparece

// Fechamento sem internet: voucher soma no faturado e NÃO no dinheiro esperado
const r = resumoSemServidor(base.shift, base, [
  { type: 'close_table_session', payload: { paymentData: { cash_shift_id: 't1', methods: [{ method: 'VOUCHER', amount: 25 }, { method: 'CASH', amount: 5 }] } } },
]);
assert.equal(r.totals_by_method.VOUCHER, 55);
assert.equal(r.payments_total, 110);
assert.equal(r.expected_cash, 155);
assert.equal(r.courtesy_total ?? 0, 0);

// Nota: tPag 99 + xPag, mesma lista no XML e no Omie
assert.equal(TPAG_VOUCHER, '99');
const itens = [{ cProd: '1', xProd: 'Cerveja', ncm: '22030000', qCom: 2, vUnCom: 20 }]; // 40,00
const pagamentos = [{ method: 'VOUCHER', amount: 15 }, { method: 'PIX', amount: 25 }];
const params: MontarXmlParams = {
  modelo: '65', ambiente: 'producao', serie: 2, numero: 1334, itens, pagamentos,
  emitente: { cnpj: '39912717000145', ie: '123', razaoSocial: 'X', logradouro: 'R', numero: '1', bairro: 'B', municipio: 'M', cMun: '2921005', uf: 'BA', cep: '48280000', cUF: 29, cstCsosnPadrao: '102', cstPisPadrao: '07', cstCofinsPadrao: '07' },
};
const xml = montarXmlNota(params).xml;
assert.ok(xml.includes(`<detPag><indPag>0</indPag><tPag>99</tPag><xPag>${XPAG_VOUCHER}</xPag><vPag>15.00</vPag></detPag>`), 'xPag logo depois do tPag 99');
assert.ok(xml.includes('<tPag>17</tPag><vPag>25.00</vPag>')); // PIX não ganha xPag
assert.equal((xml.match(/<xPag>/g) ?? []).length, 1);
assert.equal(pagamentosDoXml(pagamentos, 40).lista.length, 2); // voucher não é descartado como cortesia
const payload = montarPayloadIncluirNfce({
  chave: '29261039912717000145650020000013340000940916', numero: 1334, serie: 2, dataEmissao: new Date('2026-12-15T20:00:00-03:00'),
  ambiente: 'producao', itens, pagamentos, nfeProcXml: '<x/>', nfceMd5: 'md5', protocolo: 'prot', valorTotal: 40,
});
assert.deepEqual(payload.pagamentos, [{ tPag: '99', vPag: 15 }, { tPag: '17', vPag: 25 }]);
// completarPagamentosComVenda reconhece o voucher na mesma posição (não derruba a conferência)
assert.deepEqual(completarPagamentosComVenda(payload, [{ method: 'VOUCHER', amount: 15 }, { method: 'PIX', amount: 25 }]).pagamentos, payload.pagamentos);

console.log('voucherFormaPropria: ok');
