// rodar com: npx tsx --test scripts/testes/descontoConta.test.ts
// Ticket 02 do desconto-gerente (15/12/2026): conta do desconto (% e R$, arredondamento, teto, taxa de serviço), "quanto falta pagar" misturando formas,
// 99% deixando centavos como venda normal, quem libera sozinho, shape gravado/validado e comprovante.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calcularDesconto, faltaPagar, podeFinalizarConta, lerValorDigitado, limiteDoDesconto, montarDescontoGravado, rotuloDoDesconto, descontoDoPedido, validarDescontoDigitado } from '../../lib/descontoConta';
import { ehGerente, formaPedeLiberacao } from '../../lib/liberacaoGerente';
import { calculateChangeForMethods, calculateOrderTotal, getPaymentMethodsForRecord, vendaTemCobranca } from '../../lib/calc';
import { conferirValorPago, valorDevidoComDesconto } from '../../lib/pagamentoValor';
import { isValidPaymentDetails } from '../../lib/server/detalhesPagamento';
import { buildBillReceiptText } from '../../lib/print';
import { nomesDeSocios } from '../../lib/sociosSugestoes';
import { valorFaturado, cortesiaDaVenda } from '../../lib/faturamento';

const lib = { autorizado_por: 'Gerente Teste', autorizado_por_id: 'u1', autorizacao_id: 'a1' };

test('percentual e valor em reais, em centavos', () => {
  assert.deepEqual(calcularDesconto({ bruto: 100, tipo: 'PERCENT', valor: 10 }), { desconto: 10, liquido: 90, limitado: false });
  assert.deepEqual(calcularDesconto({ bruto: 100, tipo: 'VALUE', valor: 15 }), { desconto: 15, liquido: 85, limitado: false });
  // arredondamento: 12,5% de 33,33 = 4,16625 -> 4,17 (meio centavo para cima)
  assert.equal(calcularDesconto({ bruto: 33.33, tipo: 'PERCENT', valor: 12.5 }).desconto, 4.17);
  assert.equal(calcularDesconto({ bruto: 33.33, tipo: 'PERCENT', valor: 12.5 }).liquido, 29.16);
  // 5% de 10,10 = 0,505 -> 0,51 (sem ruído de ponto flutuante)
  assert.equal(calcularDesconto({ bruto: 10.1, tipo: 'PERCENT', valor: 5 }).desconto, 0.51);
  assert.equal(calcularDesconto({ bruto: 50, tipo: 'VALUE', valor: 7.555 }).desconto, 7.56);
});

test('com taxa de serviço: o desconto é sobre o total que a tela mostra (itens + taxa)', () => {
  const total = calculateOrderTotal(100, true, 0.1); // 110
  assert.equal(total, 110);
  assert.deepEqual(calcularDesconto({ bruto: total, tipo: 'PERCENT', valor: 10 }), { desconto: 11, liquido: 99, limitado: false });
});

test('teto: nunca passa do total e sempre sobra R$ 0,01 (conta sem cobrança é Cortesia)', () => {
  assert.equal(limiteDoDesconto(30), 29.99);
  assert.deepEqual(calcularDesconto({ bruto: 30, tipo: 'VALUE', valor: 50 }), { desconto: 29.99, liquido: 0.01, limitado: true });
  assert.deepEqual(calcularDesconto({ bruto: 30, tipo: 'PERCENT', valor: 100 }), { desconto: 29.99, liquido: 0.01, limitado: true });
  assert.equal(calcularDesconto({ bruto: 30, tipo: 'PERCENT', valor: 250 }).desconto, 29.99);
  assert.equal(calcularDesconto({ bruto: 0, tipo: 'PERCENT', valor: 10 }).desconto, 0);
  assert.equal(calcularDesconto({ bruto: 0.01, tipo: 'VALUE', valor: 1 }).desconto, 0);
  // não desce abaixo do que já foi lançado em formas de pagamento
  assert.equal(limiteDoDesconto(30, 20), 10);
  assert.deepEqual(calcularDesconto({ bruto: 30, tipo: 'VALUE', valor: 15, jaLancado: 20 }), { desconto: 10, liquido: 20, limitado: true });
  // valor inválido ou negativo não dá desconto
  for (const v of [NaN, -5, 0, Infinity]) assert.equal(calcularDesconto({ bruto: 30, tipo: 'VALUE', valor: v }).desconto, 0);
});

test('99% deixando centavos: a venda é normal (resto com qualquer forma, registra, total cobrado > 0)', () => {
  const r = calcularDesconto({ bruto: 10, tipo: 'PERCENT', valor: 99 });
  assert.deepEqual(r, { desconto: 9.9, liquido: 0.1, limitado: false });
  const r2 = calcularDesconto({ bruto: 33.33, tipo: 'PERCENT', valor: 99 }); // 32,9967 -> 33,00
  assert.deepEqual(r2, { desconto: 33, liquido: 0.33, limitado: false });
  // o resto se paga com qualquer forma, sem arredondar sozinho
  for (const forma of ['PIX', 'CASH', 'DEBIT', 'CREDIT', 'VOUCHER']) {
    const methods = [{ method: forma, amount: r.liquido }];
    assert.equal(faltaPagar(r.liquido, r.liquido), 0);
    const gravado = getPaymentMethodsForRecord(methods, r.liquido);
    assert.equal(gravado.reduce((a, m) => a + m.amount, 0), 0.1);
  }
  // 1 centavo a menos ainda falta
  assert.equal(faltaPagar(0.1, 0.09), 0.01);
  // a venda continua tendo cobrança: gera nota, dá baixa de estoque, entra no fechamento
  assert.equal(vendaTemCobranca({ total: r.liquido }), true);
  const venda = { id: 'o1', payment_details: { total: 0.1, methods: [{ method: 'PIX', amount: 0.1 }], discount: { total_desconto: 9.9 } } };
  assert.equal(valorFaturado(venda), 0.1);
  assert.equal(cortesiaDaVenda(venda), 0);
  // o resto pago em dinheiro com troco: troco sobre o valor já com desconto
  assert.equal(calculateChangeForMethods([{ method: 'CASH', amount: 5 }], r.liquido), 4.9);
});

test('quanto falta pagar mistura formas (voucher + cortesia + cartão) até zerar', () => {
  const liquido = 90;
  const lancado = [{ method: 'VOUCHER', amount: 30 }, { method: 'COURTESY', amount: 10 }, { method: 'PIX', amount: 20 }];
  const soma = lancado.reduce((a, m) => a + m.amount, 0);
  assert.equal(faltaPagar(liquido, soma), 30);
  assert.equal(faltaPagar(liquido, soma + 30), 0);
  assert.equal(faltaPagar(liquido, 500), 0);
  assert.equal(faltaPagar(0.3, 0.1 + 0.1), 0.1); // sem ruído de ponto flutuante
});

test('valor digitado: vírgula, ponto, R$ e %', () => {
  assert.equal(lerValorDigitado('12,5'), 12.5);
  assert.equal(lerValorDigitado(' R$ 1.234,56 '), 1234.56);
  assert.equal(lerValorDigitado('10%'), 10);
  assert.equal(lerValorDigitado('3.5'), 3.5);
  assert.ok(Number.isNaN(lerValorDigitado('abc')));
  assert.ok(Number.isNaN(lerValorDigitado('')));
  assert.ok(Number.isNaN(lerValorDigitado('1,2,3')));
});

test('preenchimento: motivo obrigatório, Outro com texto, Sócio com nome', () => {
  const base = { tipo: 'PERCENT' as const, valor: 10, motivo: 'CLIENTE' as const, motivoTexto: '', socio: '', bruto: 100 };
  assert.equal(validarDescontoDigitado(base), null);
  assert.match(validarDescontoDigitado({ ...base, valor: 0 }) ?? '', /valor/);
  assert.match(validarDescontoDigitado({ ...base, tipo: 'PERCENT', valor: 120 }) ?? '', /0 a 100/);
  assert.match(validarDescontoDigitado({ ...base, motivo: '' }) ?? '', /motivo/);
  assert.match(validarDescontoDigitado({ ...base, motivo: 'OUTRO', motivoTexto: 'a' }) ?? '', /motivo/);
  assert.equal(validarDescontoDigitado({ ...base, motivo: 'OUTRO', motivoTexto: 'aniversário' }), null);
  assert.match(validarDescontoDigitado({ ...base, motivo: 'SOCIO', socio: '  ' }) ?? '', /sócio/);
  assert.equal(validarDescontoDigitado({ ...base, motivo: 'SOCIO', socio: 'Maria' }), null);
  assert.match(validarDescontoDigitado({ ...base, bruto: 0.01 }) ?? '', /Cortesia/);
});

test('o que fica gravado em payment_details.discount (e leitura de pedido antigo)', () => {
  const d = montarDescontoGravado({ bruto: 110, tipo: 'PERCENT', valor: 10, motivo: 'SOCIO', socio: ' Maria  Silva ', liberacao: lib });
  assert.deepEqual(d, {
    tipo: 'PERCENT', valor: 10, total_desconto: 11, total_bruto: 110, motivo: 'SOCIO', partner_name: 'Maria Silva',
    autorizacao_id: 'a1', autorizado_por: 'Gerente Teste', autorizado_por_id: 'u1',
  });
  const o = montarDescontoGravado({ bruto: 50, tipo: 'VALUE', valor: 5, motivo: 'OUTRO', motivoTexto: '  aniversário ', liberacao: { autorizado_por: 'Ana', autorizacao_id: null, sem_internet: true } });
  assert.equal(o.motivo_texto, 'aniversário');
  assert.equal(o.autorizacao_id, null);
  assert.equal(o.liberacao_sem_internet, true);
  assert.equal('partner_name' in o, false);
  assert.equal(rotuloDoDesconto(d), 'Sócio · Maria Silva');
  assert.equal(rotuloDoDesconto(o), 'Outro · aniversário');
  assert.equal(rotuloDoDesconto({ motivo: 'CLIENTE' }), 'Cliente');
  // pedido sem desconto (ou antigo) não quebra
  assert.equal(descontoDoPedido(null), null);
  assert.equal(descontoDoPedido({}), null);
  assert.equal(descontoDoPedido({ discount: { total_desconto: 0 } }), null);
  assert.equal(descontoDoPedido({ methods: [] }), null);
  assert.equal(descontoDoPedido({ discount: d })?.total_desconto, 11);
});

test('quem libera sozinho: dono, gerente, Master e admin; nunca o modo Aberto; Voucher não pede liberação', () => {
  assert.equal(ehGerente({ role: 'owner' }), true);
  assert.equal(ehGerente({ role: 'manager' }), true);
  assert.equal(ehGerente({ role: 'universal' }), true);
  assert.equal(ehGerente({ role: 'cashier', permissions: { admin: true } }), true);
  assert.equal(ehGerente({ role: 'cashier', permissions: { admin: false } }), false);
  assert.equal(ehGerente({ role: 'cashier' }), false);
  assert.equal(ehGerente({ role: 'waiter' }), false);
  assert.equal(ehGerente({ role: 'open', permissions: { admin: true } }), false);
  assert.equal(ehGerente(null), false);
  assert.equal(formaPedeLiberacao('COURTESY'), true);
  assert.equal(formaPedeLiberacao('COURTESY_SOCIOS'), true);
  for (const f of ['VOUCHER', 'CASH', 'PIX', 'CREDIT', 'DEBIT']) assert.equal(formaPedeLiberacao(f), false);
});

test('servidor do balcão: valor conferido menos o desconto; sem desconto, igual a antes', () => {
  const pix = (n: number) => [{ method: 'PIX', amount: n }];
  // antes: conta de 100, pagou 90 -> recusa
  assert.match(conferirValorPago({ total: 90, methods: pix(90) }, 100) ?? '', /menor/);
  // com desconto de 10 liberado: aceita 90
  assert.equal(conferirValorPago({ total: 90, methods: pix(90), discount: { total_desconto: 10 } }, 100), null);
  // com desconto de 10, 89 ainda é menos
  assert.match(conferirValorPago({ total: 89, methods: pix(89), discount: { total_desconto: 10 } }, 100) ?? '', /menor/);
  // 99%: sobra R$ 0,10 e passa; zero não passa
  assert.equal(conferirValorPago({ total: 0.1, methods: pix(0.1), discount: { total_desconto: 9.9 } }, 10), null);
  assert.match(conferirValorPago({ total: 0, methods: pix(0), discount: { total_desconto: 9.9 } }, 10) ?? '', /menor/);
  assert.equal(valorDevidoComDesconto(100, null), 100);
  assert.equal(valorDevidoComDesconto(100, { total_desconto: 150 }), 0.01);
  assert.equal(valorDevidoComDesconto(100, { total_desconto: 'x' }), 100);
});

test('validação do payment_details com desconto e cortesia liberada', () => {
  const d = montarDescontoGravado({ bruto: 100, tipo: 'PERCENT', valor: 10, motivo: 'CLIENTE', liberacao: lib });
  const ok = { total: 90, methods: [{ method: 'PIX', amount: 90 }], discount: d };
  assert.equal(isValidPaymentDetails(ok), true);
  assert.equal(isValidPaymentDetails({ total: 90, methods: [{ method: 'PIX', amount: 90 }] }), true); // pedido sem desconto, como antes
  assert.equal(isValidPaymentDetails({ ...ok, discount: { ...d, motivo: 'QUALQUER' } }), false);
  assert.equal(isValidPaymentDetails({ ...ok, discount: { ...d, tipo: 'X' } }), false);
  assert.equal(isValidPaymentDetails({ ...ok, discount: { ...d, total_desconto: 'dez' } }), false);
  assert.equal(isValidPaymentDetails({ ...ok, discount: { ...d, total_desconto: -1 } }), false);
  assert.equal(isValidPaymentDetails({ ...ok, discount: { ...d, autorizado_por: 5 } }), false);
  assert.equal(isValidPaymentDetails({ ...ok, discount: 'x' }), false);
  assert.equal(isValidPaymentDetails({ ...ok, discount: { ...d, motivo_texto: 'x'.repeat(61) } }), false);
  assert.equal(isValidPaymentDetails({ total: 5, methods: [{ method: 'COURTESY', amount: 5, courtesy_reason: 'CORTESIA', authorized_by: 'Ana', authorization_id: null }] }), true);
  assert.equal(isValidPaymentDetails({ total: 5, methods: [{ method: 'COURTESY', amount: 5, authorized_by: 12 as unknown as string }] }), false);
});

test('comprovante mostra o desconto e o total já líquido; sem desconto é igual ao de antes', () => {
  const base = { storeName: 'Loja', label: 'MESA 1 - PAGO', items: [{ quantity: 1, name: 'Prato', total: 100 }], subtotal: 100, serviceFee: { charged: true, rate: 0.1, amount: 10, removedForTable: false } };
  const sem = buildBillReceiptText({ ...base, total: 110, payment: { methods: [{ method: 'PIX', amount: 110 }], changeDue: 0 } });
  const com = buildBillReceiptText({ ...base, total: 99, discount: { amount: 11, label: 'Sócio · Maria' }, payment: { methods: [{ method: 'PIX', amount: 99 }], changeDue: 0 } });
  assert.doesNotMatch(sem, /Desconto/);
  assert.match(com, /Desconto \(Socio . Maria\)\s+- R\$ 11,00/);
  assert.match(com, /TOTAL\s+R\$ 99,00/);
  assert.ok(com.indexOf('Desconto') < com.indexOf('TOTAL'));
});

test('sugestão de nomes de sócio inclui quem recebeu desconto com motivo Sócio', () => {
  const pedidos = [
    { payment_details: { methods: [{ method: 'COURTESY', partner_name: 'João' }] } },
    { payment_details: { methods: [{ method: 'PIX' }], discount: { partner_name: 'Maria' } } },
    { payment_details: { methods: [{ method: 'PIX' }], discount: { partner_name: 'maria' } } },
    { payment_details: null },
  ];
  assert.deepEqual(nomesDeSocios(pedidos), ['Maria', 'João']);
});

test('finalizar: conta com valor precisa de ao menos uma forma; com desconto não há tolerância de 1 centavo', () => {
  // 99% de R$ 10,00 sobra R$ 0,10: sem lançar nada não finaliza
  assert.equal(podeFinalizarConta({ liquido: 0.1, lancado: 0, formas: 0, comDesconto: true }), false);
  assert.equal(podeFinalizarConta({ liquido: 0.1, lancado: 0.1, formas: 1, comDesconto: true }), true);
  // sobrou R$ 0,01 e ninguém lançou: continua sem poder (antes a tolerância de 1 centavo deixava fechar sem pagamento)
  assert.equal(podeFinalizarConta({ liquido: 0.01, lancado: 0, formas: 0, comDesconto: true }), false);
  assert.equal(podeFinalizarConta({ liquido: 0.01, lancado: 0.01, formas: 1, comDesconto: true }), true);
  // com desconto falta 1 centavo = não finaliza; sem desconto vale a tolerância de sempre
  assert.equal(podeFinalizarConta({ liquido: 0.33, lancado: 0.32, formas: 1, comDesconto: true }), false);
  assert.equal(podeFinalizarConta({ liquido: 100, lancado: 99.99, formas: 1, comDesconto: false }), true);
  assert.equal(podeFinalizarConta({ liquido: 100, lancado: 99.98, formas: 1, comDesconto: false }), false);
  // troco: pagou a mais em dinheiro
  assert.equal(podeFinalizarConta({ liquido: 40, lancado: 50, formas: 1, comDesconto: true }), true);
  // mesa sem itens (total 0) fecha sem forma, como sempre
  assert.equal(podeFinalizarConta({ liquido: 0, lancado: 0, formas: 0, comDesconto: false }), true);
  // ruído de ponto flutuante não trava
  assert.equal(podeFinalizarConta({ liquido: 99.99000000000001, lancado: 99.99, formas: 1, comDesconto: true }), true);
});
