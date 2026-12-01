// Revisão do Vendas, A9 (migration 209): o job reenfileira o estorno que o gatilho engoliu. Rodar com: npx tsx --test scripts/testes/varreduraEstornos.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { varrerEstornosFaltando } from '../../lib/estornoEstoqueServidor';

const falso = (respostas: { data?: unknown; error?: { message: string } | null }[]) => {
  const chamadas: { nome: string; args: unknown }[] = [];
  const admin = { rpc: async (nome: string, args: unknown) => { chamadas.push({ nome, args }); return respostas.shift() ?? { data: 0, error: null }; } };
  return { admin: admin as unknown as SupabaseClient, chamadas };
};

test('sem filtro de loja: uma chamada geral', async () => {
  const { admin, chamadas } = falso([{ data: 3, error: null }]);
  assert.equal(await varrerEstornosFaltando(admin, null), 3);
  assert.deepEqual(chamadas, [{ nome: 'varrer_estornos_faltando_secure', args: { p_store_id: null } }]);
});

test('com lojas: uma chamada por loja, somando', async () => {
  const { admin, chamadas } = falso([{ data: 1 }, { data: 2 }]);
  assert.equal(await varrerEstornosFaltando(admin, ['a', 'b']), 3);
  assert.deepEqual(chamadas.map((c) => c.args), [{ p_store_id: 'a' }, { p_store_id: 'b' }]);
});

test('erro da varredura (função ainda não existe ou banco fora) não derruba o ciclo: devolve o que deu', async () => {
  const { admin } = falso([{ data: null, error: { message: 'function does not exist' } }, { data: 2 }]);
  assert.equal(await varrerEstornosFaltando(admin, ['a', 'b']), 2);
  const lanca = { rpc: async () => { throw new Error('rede'); } } as unknown as SupabaseClient;
  assert.equal(await varrerEstornosFaltando(lanca, null), 0);
});

test('o ciclo do job varre ANTES de listar a fila', () => {
  const src = readFileSync(join(process.cwd(), 'lib/estornoEstoqueServidor.ts'), 'utf8');
  const ciclo = src.split('export async function processarEstornosPendentes')[1];
  assert.ok(ciclo.indexOf('varrerEstornosFaltando(admin, soLojas)') > 0);
  assert.ok(ciclo.indexOf('varrerEstornosFaltando(admin, soLojas)') < ciclo.indexOf("from('integracao_estornos')"));
});
