// rodar com: npx tsx --test scripts/testes/estornoEstoque.test.ts
// Estorno no ERP de item/pedido cancelado (F-07, F-10, ticket 33): o que mandar e como ler a resposta. Estorno repetido no ERP é idempotente,
// então toda falha é repetível; aqui se garante que o corpo é estável (mesma chave por item) e que venda inteira não vira estorno parcial.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itensDoEstorno, montarCorpoEstorno, interpretarRespostaEstorno, proximaTentativaEstorno, decidirEsperaDaBaixa, ESPERA_MAXIMA_ESTORNO_MS, MAX_TENTATIVAS_ESTORNO } from '../../lib/estornoEstoque';
import { MAX_TENTATIVAS as MAX_TENTATIVAS_BAIXA } from '../../lib/baixaEstoque';

const P = '11111111-1111-4111-8111-111111111111';
const I = '22222222-2222-4222-8222-222222222222';

test('itens do estorno: produto e adicionais, taxa fora, mesma quantidade da linha cancelada', () => {
  assert.deepEqual(itensDoEstorno({ quantity: 2, selected_options: [{ omie_codigo: 'BORDA' }, { omie_codigo: null }], product: { omie_codigo: 'PIZZA' } }), [{ codigo: 'PIZZA', quantidade: 2 }, { codigo: 'BORDA', quantidade: 2 }]);
  assert.deepEqual(itensDoEstorno({ quantity: 1, selected_options: null, product: { omie_codigo: 'TAXA', fee_type: 'percent' } }), []);
  assert.deepEqual(itensDoEstorno({ quantity: 3, selected_options: [{ omie_codigo: 'A' }, { omie_codigo: 'A' }], product: { omie_codigo: 'A' } }), [{ codigo: 'A', quantidade: 9 }]);
});

test('item cancelado com o pedido ainda vivo vai como estorno do item, com a id da linha como chave', () => {
  const c = montarCorpoEstorno({ pedidoId: P, tipo: 'item', itemId: I, pedidoCancelado: false, itensVivos: 1, itens: [{ codigo: 'A', quantidade: 1 }] });
  assert.deepEqual(c, { pedidoRef: P, estornoRef: I, itens: [{ codigo: 'A', quantidade: 1 }] });
});

test('último item cancelado, pedido cancelado ou fila de pedido: estorno da venda inteira', () => {
  const base = { pedidoId: P, itemId: I, itens: [{ codigo: 'A', quantidade: 1 }] };
  assert.deepEqual(montarCorpoEstorno({ ...base, tipo: 'item', pedidoCancelado: false, itensVivos: 0 }), { pedidoRef: P });
  assert.deepEqual(montarCorpoEstorno({ ...base, tipo: 'item', pedidoCancelado: true, itensVivos: 2 }), { pedidoRef: P });
  assert.deepEqual(montarCorpoEstorno({ ...base, tipo: 'pedido', itemId: null, pedidoCancelado: true, itensVivos: 0 }), { pedidoRef: P });
});

test('item sem código do estoque não tem o que estornar', () => {
  assert.equal(montarCorpoEstorno({ pedidoId: P, tipo: 'item', itemId: I, pedidoCancelado: false, itensVivos: 1, itens: [] }), null);
});

test('o mesmo cancelamento monta sempre o mesmo corpo (repetir não muda a chave de idempotência)', () => {
  const a = montarCorpoEstorno({ pedidoId: P, tipo: 'item', itemId: I, pedidoCancelado: false, itensVivos: 1, itens: [{ codigo: 'A', quantidade: 1 }] });
  const b = montarCorpoEstorno({ pedidoId: P, tipo: 'item', itemId: I, pedidoCancelado: false, itensVivos: 1, itens: [{ codigo: 'A', quantidade: 1 }] });
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test('resposta do ERP: ok, ok sem estoque, falha repetível, HTTP de erro e estorno de item não suportado (Omie)', () => {
  assert.equal(interpretarRespostaEstorno(200, { ok: true, ajustesExcluidos: 2 }).status, 'ok');
  assert.equal(interpretarRespostaEstorno(200, { ok: true, skipped: true }).status, 'ok');
  assert.equal(interpretarRespostaEstorno(200, { parcial: true, ok: true, devolvidos: [], duplicados: 1 }).status, 'ok');
  assert.equal(interpretarRespostaEstorno(200, { ok: false, reason: 'falhou 1' }).status, 'erro');
  assert.match(interpretarRespostaEstorno(502, null).erro!, /502/);
  assert.equal(interpretarRespostaEstorno(401, { error: 'chave' }).status, 'erro');
  assert.equal(interpretarRespostaEstorno(200, { ok: false, parcial_nao_suportado: true, reason: 'Omie' }).status, 'manual');
});

test('estorno de item enviado a ERP antigo (devolve estorno da venda inteira, sem `parcial`) vira manual, nunca ok (C1)', () => {
  const p = { parcialEnviado: true };
  // ERP novo: prova da versão nova = parcial:true
  assert.equal(interpretarRespostaEstorno(200, { parcial: true, ok: true, devolvidos: [], duplicados: 0 }, p).status, 'ok');
  // ERP antigo só lê pedidoRef: estorna a venda inteira e responde sem `parcial`
  const antigo = interpretarRespostaEstorno(200, { ok: true, ajustesExcluidos: 2 }, p);
  assert.equal(antigo.status, 'manual');
  assert.match(antigo.erro!, /versão|antiga|conferir/i);
  // sem controle de estoque / sem Omie: nada foi feito, então ok
  assert.equal(interpretarRespostaEstorno(200, { ok: true, skipped: true }, p).status, 'ok');
  // venda inteira continua como antes
  assert.equal(interpretarRespostaEstorno(200, { ok: true, ajustesExcluidos: 2 }, { parcialEnviado: false }).status, 'ok');
});

test('espera da baixa (A10): ok segue; em andamento espera; terminal ou espera longa demais vira manual, nunca adiada para sempre', () => {
  const agora = Date.parse('2026-11-24T12:00:00Z');
  const recente = new Date(agora - 60 * 60000).toISOString();
  const velha = new Date(agora - ESPERA_MAXIMA_ESTORNO_MS - 60000).toISOString();
  assert.deepEqual(decidirEsperaDaBaixa({ status: 'ok', tentativas: 1 }, recente, agora), { acao: 'seguir' });
  // em andamento, dentro do prazo: espera 2 minutos
  for (const status of ['pending', 'incerto']) assert.deepEqual(decidirEsperaDaBaixa({ status, tentativas: 1 }, recente, agora), { acao: 'esperar', minutos: 2 }, status);
  assert.deepEqual(decidirEsperaDaBaixa({ status: 'erro', tentativas: MAX_TENTATIVAS_BAIXA - 1 }, recente, agora), { acao: 'esperar', minutos: 2 });
  // terminal: a baixa esgotou as tentativas e só o gerente reabre; o estorno não pode ficar esperando
  for (const status of ['erro', 'parcial']) {
    const d = decidirEsperaDaBaixa({ status, tentativas: MAX_TENTATIVAS_BAIXA }, recente, agora);
    assert.equal(d.acao, 'manual', status);
    assert.match((d as { motivo: string }).motivo, /baixa/i);
  }
  // esperou demais (qualquer estado que não seja ok)
  for (const status of ['pending', 'incerto', 'erro', 'parcial']) assert.equal(decidirEsperaDaBaixa({ status, tentativas: 1 }, velha, agora).acao, 'manual', status);
  // sem data da linha: nunca vira manual só por idade
  assert.equal(decidirEsperaDaBaixa({ status: 'pending', tentativas: 0 }, undefined, agora).acao, 'esperar');
});

test('o servidor usa a decisão da espera e nunca adia sem limite', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync('lib/estornoEstoqueServidor.ts', 'utf8');
  assert.match(src, /decidirEsperaDaBaixa\(/);
  assert.doesNotMatch(src, /baixa\.status !== 'ok'\) \{ await salvar/);
});

test('tentativas: espera crescente e para na última', () => {
  const t0 = 0;
  assert.equal(proximaTentativaEstorno(1, t0)!.getTime(), 2 * 60000);
  assert.equal(proximaTentativaEstorno(MAX_TENTATIVAS_ESTORNO, t0), null);
});

test('o gatilho e a fila existem na migration 200 e a volta atrás também', async () => {
  const fs = await import('node:fs');
  const m = fs.readFileSync('supabase/migrations/200_estorno_no_erp_outbox.sql', 'utf8');
  assert.match(m, /create table if not exists public\.integracao_estornos/);
  assert.match(m, /integracao_estornos_um_por_item/);
  assert.match(m, /trg_estorno_fila_item[\s\S]*order_items/);
  assert.match(m, /trg_estorno_fila_pedido[\s\S]*orders/);
  assert.match(m, /PLANO DE VOLTA ATRÁS/);
  assert.match(fs.readFileSync('supabase/rollbacks/200_voltar.sql', 'utf8'), /drop table if exists public\.integracao_estornos/);
});
