// rodar com: npx tsx --test scripts/testes/historicoErroServidor.test.ts
// Robô de faturamento v2/v3 (26/11/2026): com o banco engasgado, fetch_sales_history_secure estourou o tempo (57014) e o
// Histórico/Resumo do dono mostraram R$ 0,00 e 0 vendas SEM aviso nenhum (só erro de rede ganhava aviso). Erro do servidor
// tem que virar falha visível, nunca "zero vendas".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { carregarHistorico } from '../../lib/reports/carregarHistorico';

const pedido = (id: string) => ({ id, status: 'delivered', order_items: [] }) as any;
// Igual a fetchSalesHistory: em erro chama onError e devolve [].
const falhaCom = (erro: unknown) => async (onError: (e: unknown) => void) => { onError(erro); return []; };
const semEspera = async () => {};

test('tempo esgotado no banco (57014) não vira "zero vendas"', async () => {
  const r = await carregarHistorico(falhaCom({ code: '57014', message: 'canceling statement due to statement timeout' }), { dormir: semEspera });
  assert.deepEqual(r, { vendas: null, falha: 'servidor' });
});

test('API sem o schema (PGRST002, 503) e sessão recusada também são falha do servidor', async () => {
  for (const erro of [{ code: 'PGRST002', message: 'Could not query the database for the schema cache. Retrying.' }, { code: 'P0001', message: 'sessao' }]) {
    const r = await carregarHistorico(falhaCom(erro), { dormir: semEspera });
    assert.equal(r.falha, 'servidor', JSON.stringify(erro));
    assert.equal(r.vendas, null);
  }
});

test('sem internet continua sendo falha de rede', async () => {
  const r = await carregarHistorico(falhaCom(new TypeError('Failed to fetch')), { dormir: semEspera });
  assert.deepEqual(r, { vendas: null, falha: 'rede' });
});

test('erro do servidor passageiro: tenta de novo uma vez e usa a resposta boa', async () => {
  let chamadas = 0;
  const esperas: number[] = [];
  const r = await carregarHistorico(async (onError) => {
    chamadas++;
    if (chamadas === 1) { onError({ code: '57014', message: 'canceling statement due to statement timeout' }); return []; }
    return [pedido('a')];
  }, { dormir: async (ms) => { esperas.push(ms); } });
  assert.equal(chamadas, 2);
  assert.deepEqual(esperas, [1500]);
  assert.equal(r.falha, null);
  assert.equal(r.vendas?.length, 1);
});

test('loja sem venda nenhuma (resposta vazia sem erro) é zero de verdade', async () => {
  const r = await carregarHistorico(async () => [], { dormir: semEspera });
  assert.deepEqual(r, { vendas: [], falha: null });
});
