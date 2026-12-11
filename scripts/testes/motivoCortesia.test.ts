// rodar com: npx tsx scripts/testes/motivoCortesia.test.ts
// Motivo da cortesia (migration 214, pedido da Taise/grupo Donana, 11/12/2026): Voucher e Consumo sócios são
// cortesia (method COURTESY) com courtesy_reason; pagamento sem motivo (app antigo) conta como Cortesia.
import assert from 'node:assert/strict';
import { metodoDoBotaoDePagamento, getPaymentEntryLabel, getCourtesyReasonLabel } from '../../lib/labels';
import { cortesiaPorMotivo, formasSemCortesia } from '../../lib/caixaResumo';
import { resumoSemServidor } from '../../lib/offline/resumoTurno';
import type { CashShiftSummary } from '../../lib/api';

// Botões da tela de pagamento
assert.deepEqual(metodoDoBotaoDePagamento('COURTESY_VOUCHER'), { method: 'COURTESY', courtesy_reason: 'VOUCHER' });
assert.deepEqual(metodoDoBotaoDePagamento('COURTESY_SOCIOS'), { method: 'COURTESY', courtesy_reason: 'SOCIOS' });
assert.deepEqual(metodoDoBotaoDePagamento('COURTESY'), { method: 'COURTESY', courtesy_reason: 'CORTESIA' });
assert.deepEqual(metodoDoBotaoDePagamento('PIX'), { method: 'PIX' });
assert.deepEqual(metodoDoBotaoDePagamento('CREDIT'), { method: 'CREDIT' });

// Rótulos
assert.equal(getPaymentEntryLabel({ method: 'COURTESY', courtesy_reason: 'VOUCHER' }), 'Voucher');
assert.equal(getPaymentEntryLabel({ method: 'COURTESY', courtesy_reason: 'SOCIOS' }), 'Consumo sócios');
assert.equal(getPaymentEntryLabel({ method: 'COURTESY' }), 'Cortesia'); // app antigo
assert.equal(getPaymentEntryLabel({ method: 'CASH' }), 'Dinheiro');
assert.equal(getCourtesyReasonLabel(null), 'Cortesia');

// Resumo do servidor separado por motivo, na ordem Cortesia, Voucher, Sócios
const base = {
  shift: { id: 't1', opening_float: 100 }, totals_by_method: { CASH: 50, COURTESY: 90 }, totals_by_brand: {}, totals_by_card: {},
  payments_count: 1, payments_total: 50, total_sangria: 0, total_suprimento: 0, expected_cash: 150, closing_counted_cash: null, difference: null,
  courtesy_total: 90, courtesy_count: 3,
  courtesy_by_reason: { SOCIOS: { total: 40, contas: 1 }, CORTESIA: { total: 20, contas: 1 }, VOUCHER: { total: 30, contas: 1 } },
} as unknown as CashShiftSummary;
assert.deepEqual(cortesiaPorMotivo(base).map((m) => m.motivo), ['CORTESIA', 'VOUCHER', 'SOCIOS']);
assert.deepEqual(cortesiaPorMotivo({ ...base, courtesy_by_reason: undefined }), []); // banco sem a 214
// Voucher/Sócios continuam fora das formas de pagamento faturadas
assert.ok(!formasSemCortesia(base.totals_by_method).some((f) => f.key === 'COURTESY'));

// Fechamento sem internet soma o motivo dos pagamentos da fila
const r = resumoSemServidor(base.shift, base, [
  { type: 'close_table_session', payload: { paymentData: { cash_shift_id: 't1', methods: [{ method: 'COURTESY', amount: 15, courtesy_reason: 'VOUCHER' }] } } },
  { type: 'close_table_session', payload: { paymentData: { cash_shift_id: 't1', methods: [{ method: 'COURTESY', amount: 5 }] } } },
]);
assert.equal(r.courtesy_total, 110);
assert.deepEqual(r.courtesy_by_reason?.VOUCHER, { total: 45, contas: 2 });
assert.deepEqual(r.courtesy_by_reason?.CORTESIA, { total: 25, contas: 2 });
assert.equal(r.payments_total, 50); // cortesia não é faturamento
assert.equal(r.expected_cash, 150); // nem dinheiro esperado

console.log('motivoCortesia: ok');
