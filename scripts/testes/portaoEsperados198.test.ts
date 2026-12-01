// rodar com: npx tsx scripts/testes/portaoEsperados198.test.ts
// Portão: o 404 da 1ª tentativa nas funções novas da 198 só é esperado com a 198 FORA do banco; qualquer outro erro reprova.
import assert from 'node:assert/strict';
import { esperadosPela198 } from '../e2e/lib/esperados198.mjs';

const R = 'https://testvendase.norteparanegocios.com.br/rest/v1/rpc/';
const http = (nome: string, fn: string, comToken = false, status = 404) => ({ nome, tipo: 'http', status, comToken, texto: `${status} POST ${R}${fn}` });
const c404 = (nome: string) => ({ nome, tipo: 'console', texto: 'Failed to load resource: the server responded with a status of 404 ()' });

const erros = [
  http('garcom', 'create_order_v3'), c404('garcom'),
  http('caixa', 'move_table_v2'), c404('caixa'),
  http('caixa', 'open_cash_shift_secure', true), c404('caixa'),
  http('caixa', 'close_cash_shift_v2'), c404('caixa'),
  http('caixa', 'close_cash_shift_secure', true), c404('caixa'),
];
const esp = esperadosPela198(erros, true);
assert.equal(esp.size, erros.length, 'sem a 198: os 5 pares (http + console) são esperados');
assert.equal(esperadosPela198(erros, false).size, 0, 'com a 198 no banco: tudo reprova');

// Continuam reprovando
const ruins = [
  http('caixa', 'open_cash_shift_secure', false), // sem token: a antiga existe, 404 aqui é problema
  http('caixa', 'close_cash_shift_secure', false),
  http('caixa', 'fetch_kitchen_orders_secure'), // função fora da lista
  http('caixa', 'create_order_v3', false, 500), // outro status
  { nome: 'caixa', tipo: 'http', status: 404, comToken: false, texto: `404 GET ${R}create_order_v3` },
  c404('gerente'), // console 404 sem http correspondente no mesmo aparelho
  { nome: 'garcom', tipo: 'pageerror', texto: 'TypeError: x is undefined' },
];
const misturado = [...erros, ...ruins];
const e2 = esperadosPela198(misturado, true);
for (const r of ruins) assert.ok(!e2.has(r), `deveria reprovar: ${JSON.stringify(r)}`);
assert.equal(e2.size, erros.length);
// Um console 404 a mais no mesmo aparelho (sem http da 198 para casar) reprova
const extra = [...erros, c404('caixa')];
assert.equal(extra.filter((e) => !esperadosPela198(extra, true).has(e)).length, 1);
console.log('portaoEsperados198: ok');
