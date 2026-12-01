// rodar com: npx tsx --test scripts/testes/fechamentoNotaTardia.test.ts
// F-11 (ticket 35): o fechamento da venda sai ao Estoque no mesmo instante em que a nota fiscal está sendo emitida; quando a nota é
// autorizada depois, o faturamento do Estoque ficava sem a chave para sempre. A regra pura: quando reenviar o fechamento por causa da nota.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assinaturaNota, precisaReenviarFechamentoPorNota, pedidosParaReenviarPorNota, montarFechamento, type NotaFechamento, type PedidoFechamento } from '../../lib/fechamentoFaturamento';

const CH = '35261012345678901234650010000000011000000019';
const nota = (extra: Partial<NotaFechamento> = {}): NotaFechamento => ({ chave_acesso: CH, numero: 1, serie: 1, status: 'autorizada', created_at: '2026-11-02T15:00:00Z', ...extra });

test('assinatura da nota: vazia sem nota, chave e status quando há nota; erro e cancelada não contam', () => {
  assert.equal(assinaturaNota([]), '');
  assert.equal(assinaturaNota([nota({ status: 'erro', chave_acesso: null }), nota({ status: 'cancelada' })]), '');
  assert.equal(assinaturaNota([nota()]), `${CH}|autorizada`);
  assert.equal(assinaturaNota([nota({ chave_acesso: null, status: 'processando' })]), '|processando');
});

test('assinatura usa a nota mais nova que vale (mesma regra do fechamento)', () => {
  const velha = nota({ status: 'contingencia', created_at: '2026-11-02T14:00:00Z' });
  const nova = nota({ created_at: '2026-11-02T15:00:00Z' });
  assert.equal(assinaturaNota([velha, nova]), `${CH}|autorizada`);
  assert.equal(assinaturaNota([nova, velha]), `${CH}|autorizada`);
});

test('fechamento enviado sem nota e a nota autorizou depois: reenvia', () => {
  assert.equal(precisaReenviarFechamentoPorNota({ faturamento_enviado_em: '2026-11-02T15:00:01Z' }, [nota()]), true);
});

test('fechamento já enviado com a mesma nota: não reenvia (converge)', () => {
  assert.equal(precisaReenviarFechamentoPorNota({ faturamento_enviado_em: 'x', faturamento_nota: `${CH}|autorizada` }, [nota()]), false);
});

test('nota mudou de estado depois do envio (contingência virou autorizada): reenvia', () => {
  assert.equal(precisaReenviarFechamentoPorNota({ faturamento_enviado_em: 'x', faturamento_nota: `${CH}|contingencia` }, [nota()]), true);
});

test('pedido sem nota válida, ou ainda sem o primeiro envio (o caminho normal cuida): não reenvia', () => {
  assert.equal(precisaReenviarFechamentoPorNota({ faturamento_enviado_em: 'x' }, []), false);
  assert.equal(precisaReenviarFechamentoPorNota({ faturamento_enviado_em: 'x' }, [nota({ status: 'erro' })]), false);
  assert.equal(precisaReenviarFechamentoPorNota({}, [nota()]), false);
  assert.equal(precisaReenviarFechamentoPorNota(null, [nota()]), false);
});

test('o payload do fechamento leva a mesma nota que a assinatura descreve', () => {
  const p: PedidoFechamento = { id: 'p', order_type: 'dine_in', customer_name: null, created_at: '2026-11-02T14:00:00Z', updated_at: '2026-11-02T14:00:00Z', payment_details: { methods: [{ method: 'PIX', amount: 10 }] }, mesa: 1 };
  const item = { quantity: 1, status: 'delivered', price_at_time: 10, product: { name: 'A', omie_codigo: '1', ncm: null, fee_type: null } };
  assert.equal(montarFechamento(p, [item], [nota()]).nota?.chave, CH);
  assert.equal(montarFechamento(p, [item], []).nota, null);
});

// B20 (revisão do Vendas): o envio grava a assinatura da nota mais nova de QUALQUER status que valha; a comparação do job precisa usar o mesmo conjunto
// de notas. Antes olhava só autorizada/contingência: com uma nota autorizada antiga e uma mais nova rejeitada, a assinatura gravada era a da rejeitada,
// a do job a da autorizada, e o fechamento era reenviado em TODO ciclo, para sempre.
test('B20: nota autorizada antiga + nota rejeitada mais nova, já enviado com a assinatura da mais nova: NÃO reenvia (não entra em loop)', () => {
  const autorizada = nota({ created_at: '2026-11-02T15:00:00Z' });
  const rejeitada = nota({ chave_acesso: null, status: 'rejeitada', created_at: '2026-11-02T16:00:00Z' });
  const todas = [autorizada, rejeitada];
  assert.equal(assinaturaNota(todas), '|rejeitada');
  assert.equal(precisaReenviarFechamentoPorNota({ faturamento_enviado_em: 'x', faturamento_nota: '|rejeitada' }, todas), false);
  // o job antigo comparava só com as notas autorizadas e reenviaria sempre
  const soAutorizadas = todas.filter((n) => n.status === 'autorizada' || n.status === 'contingencia');
  assert.equal(precisaReenviarFechamentoPorNota({ faturamento_enviado_em: 'x', faturamento_nota: '|rejeitada' }, soAutorizadas), true, 'prova do loop antigo');
});

test('B20: sem nota autorizada ou em contingência não há o que reenviar, mesmo com a assinatura diferente', () => {
  const emitindo = nota({ chave_acesso: null, status: 'processando' });
  assert.equal(precisaReenviarFechamentoPorNota({ faturamento_enviado_em: 'x', faturamento_nota: '' }, [emitindo]), false);
  assert.equal(precisaReenviarFechamentoPorNota({ faturamento_enviado_em: 'x', faturamento_nota: '' }, [emitindo, nota()]), true);
});

test('B20: pedidosParaReenviarPorNota escolhe só quem mudou, no máximo `limite`, e converge depois do envio', () => {
  const notasPorPedido = new Map<string, NotaFechamento[]>([
    ['a', [nota()]],                                                                                       // enviado sem nota: reenvia
    ['b', [nota(), nota({ chave_acesso: null, status: 'rejeitada', created_at: '2026-11-02T16:00:00Z' })]], // já enviado com a assinatura da rejeitada: não
    ['c', [nota({ status: 'contingencia' })]],                                                             // enviado com a autorizada: contingência é outra assinatura: reenvia
  ]);
  const pedidos = [
    { id: 'a', payment_details: { faturamento_enviado_em: 'x' } },
    { id: 'b', payment_details: { faturamento_enviado_em: 'x', faturamento_nota: '|rejeitada' } },
    { id: 'c', payment_details: { faturamento_enviado_em: 'x', faturamento_nota: `${CH}|autorizada` } },
  ];
  assert.deepEqual(pedidosParaReenviarPorNota(pedidos, notasPorPedido, 20), ['a', 'c']);
  assert.deepEqual(pedidosParaReenviarPorNota(pedidos, notasPorPedido, 1), ['a']);
  // depois do envio a assinatura gravada é a de agora: sai da lista
  const depois = pedidos.map((p) => ({ ...p, payment_details: { ...p.payment_details, faturamento_nota: assinaturaNota(notasPorPedido.get(p.id)!) } }));
  assert.deepEqual(pedidosParaReenviarPorNota(depois, notasPorPedido, 20), []);
});
