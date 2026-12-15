// rodar com: npx tsx scripts/testes/motivoCortesia.test.ts
// Motivo da cortesia (migration 214, pedido da Taise/grupo Donana, 11/12/2026): Consumo sócios é cortesia (method COURTESY)
// com courtesy_reason e o nome do sócio (partner_name, digitado na hora); pagamento sem motivo (app antigo) conta como Cortesia.
// Voucher NÃO é motivo de cortesia (15/12/2026): é a forma própria VOUCHER (ver voucherFormaPropria.test.ts).
import assert from 'node:assert/strict';
import { metodoDoBotaoDePagamento, getPaymentEntryLabel, getCourtesyReasonLabel, COURTESY_REASONS } from '../../lib/labels';
import { cortesiaPorMotivo, consumoPorSocio, formasSemCortesia, detalheDoResumo } from '../../lib/caixaResumo';
import { resumoSemServidor } from '../../lib/offline/resumoTurno';
import type { CashShiftSummary } from '../../lib/api';

// Botões da tela de pagamento
assert.deepEqual(metodoDoBotaoDePagamento('COURTESY_SOCIOS'), { method: 'COURTESY', courtesy_reason: 'SOCIOS' });
assert.deepEqual(metodoDoBotaoDePagamento('COURTESY'), { method: 'COURTESY', courtesy_reason: 'CORTESIA' });
assert.deepEqual(metodoDoBotaoDePagamento('PIX'), { method: 'PIX' });
assert.deepEqual(metodoDoBotaoDePagamento('CREDIT'), { method: 'CREDIT' });
assert.deepEqual([...COURTESY_REASONS], ['CORTESIA', 'SOCIOS']); // o voucher saiu dos motivos

// Rótulos
assert.equal(getPaymentEntryLabel({ method: 'COURTESY', courtesy_reason: 'SOCIOS' }), 'Consumo sócios');
assert.equal(getPaymentEntryLabel({ method: 'COURTESY', courtesy_reason: 'SOCIOS', partner_name: 'Ana Souza' }), 'Consumo sócios: Ana Souza');
assert.equal(getPaymentEntryLabel({ method: 'COURTESY', courtesy_reason: 'CORTESIA', partner_name: 'Ana' }), 'Cortesia'); // nome só vale no sócio
assert.equal(getPaymentEntryLabel({ method: 'COURTESY' }), 'Cortesia'); // app antigo
assert.equal(getPaymentEntryLabel({ method: 'CASH' }), 'Dinheiro');
assert.equal(getCourtesyReasonLabel(null), 'Cortesia');

// Resumo do servidor separado por motivo (Cortesia, Consumo sócios) e por sócio
const base = {
  shift: { id: 't1', opening_float: 100 }, totals_by_method: { CASH: 50, COURTESY: 60 }, totals_by_brand: {}, totals_by_card: {},
  payments_count: 1, payments_total: 50, total_sangria: 0, total_suprimento: 0, expected_cash: 150, closing_counted_cash: null, difference: null,
  items_total: 110, courtesy_total: 60, courtesy_count: 3,
  courtesy_by_reason: { SOCIOS: { total: 40, contas: 2 }, CORTESIA: { total: 20, contas: 1 } },
  courtesy_by_partner: { Bia: { total: 10, contas: 1 }, Ana: { total: 30, contas: 1 } },
} as unknown as CashShiftSummary;
assert.deepEqual(cortesiaPorMotivo(base).map((m) => m.motivo), ['CORTESIA', 'SOCIOS']);
assert.deepEqual(cortesiaPorMotivo({ ...base, courtesy_by_reason: undefined }), []); // banco sem a 214
assert.deepEqual(consumoPorSocio(base), [{ socio: 'Ana', total: 30, contas: 1 }, { socio: 'Bia', total: 10, contas: 1 }]);
assert.deepEqual(consumoPorSocio({ ...base, courtesy_by_partner: undefined }), []); // banco sem a 214 revisada
assert.deepEqual(detalheDoResumo(base)?.cortesia.porSocio?.map((s) => s.socio), ['Ana', 'Bia']);
// Sócios continuam fora das formas de pagamento faturadas
assert.ok(!formasSemCortesia(base.totals_by_method).some((f) => f.key === 'COURTESY'));

// Fechamento sem internet soma o motivo e o sócio dos pagamentos da fila
const r = resumoSemServidor(base.shift, base, [
  { type: 'close_table_session', payload: { paymentData: { cash_shift_id: 't1', methods: [{ method: 'COURTESY', amount: 15, courtesy_reason: 'SOCIOS', partner_name: ' ana ' }] } } },
  { type: 'close_table_session', payload: { paymentData: { cash_shift_id: 't1', methods: [{ method: 'COURTESY', amount: 5 }] } } },
]);
assert.equal(r.courtesy_total, 80);
assert.deepEqual(r.courtesy_by_reason?.SOCIOS, { total: 55, contas: 3 });
assert.deepEqual(r.courtesy_by_reason?.CORTESIA, { total: 25, contas: 2 });
assert.deepEqual(r.courtesy_by_partner?.Ana, { total: 45, contas: 2 }); // "ana" soma no mesmo sócio, mantendo a grafia da base
assert.equal(r.payments_total, 50); // cortesia não é faturamento
assert.equal(r.expected_cash, 150); // nem dinheiro esperado

console.log('motivoCortesia: ok');
