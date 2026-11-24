// Revisão do Vendas, C2 (migration 204): o histórico de vendas exige sessão e não entrega PIN da mesa nem custo a quem não é gestor.
// Rodar com: npx tsx --test scripts/testes/historicoComSessao.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ler = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const mig = ler('supabase/migrations/204_historico_de_vendas_com_sessao.sql');
const api = ler('lib/api.ts');

test('204: a função antiga (3 argumentos, aberta à anon) sai e a nova exige sessão', () => {
  assert.match(mig, /drop function if exists public\.fetch_sales_history_secure\(uuid, timestamptz, timestamptz\)/);
  assert.match(mig, /_sessao_da_loja\(p_token, p_store_id\)/);
  assert.match(mig, /raise exception 'sessao'/);
});

test('204: a mesa sai com colunas listadas, sem o PIN; o custo só sai para gestor', () => {
  const corpo = mig.split('create or replace function public.fetch_sales_history_secure')[1];
  assert.doesNotMatch(corpo, /to_jsonb\(tb\)/);
  assert.doesNotMatch(corpo, /'pin'/);
  assert.match(corpo, /to_jsonb\(p\) - 'cost_price'/);
  assert.match(corpo, /_sessao_estrita\(p_token, p_store_id, array\['owner', 'manager'\]\)/);
});

test('204 tem a volta atrás que recria a função de 3 argumentos', () => {
  const volta = ler('supabase/rollbacks/204_voltar.sql');
  assert.match(volta, /create or replace function public\.fetch_sales_history_secure\(p_store_id uuid, p_start_date timestamptz default null, p_end_date timestamptz default null\)/);
  assert.match(volta, /grant execute on function public\.fetch_sales_history_secure\(uuid, timestamptz, timestamptz\) to anon/);
});

test('o app lê o histórico mandando o token da sessão', () => {
  assert.match(api, /rpcComSessao\('fetch_sales_history_secure'/);
  assert.equal(api.includes("supabase.rpc('fetch_sales_history_secure'"), false);
});

test('210 (M15): o pré-filtro de datas entra no histórico, com folga, e a volta atrás devolve o corpo da 204', () => {
  const m209 = ler('supabase/migrations/210_historico_com_pre_filtro_de_datas.sql');
  assert.match(m209, /o\.created_at >= p_start_date - interval '31 days'/);
  assert.match(m209, /o\.created_at <= p_end_date \+ interval '31 days'/);
  assert.match(m209, /_sessao_da_loja\(p_token, p_store_id\)/, 'a sessão da 204 continua');
  const v209 = ler('supabase/rollbacks/210_voltar.sql');
  assert.doesNotMatch(v209, /interval '31 days'/);
  assert.match(v209, /_sessao_da_loja\(p_token, p_store_id\)/);
});
