// Ticket 27 (migration 195): funções antigas revogadas da chave anônima e leituras com sessão.
// Rodar com: npx tsx --test scripts/testes/segurancaFuncoesAntigas.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ler = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const mig = ler('supabase/migrations/195_seguranca_revogar_funcoes_antigas_e_leituras.sql');
const api = ler('lib/api.ts');
// só o trecho aplicável (antes do plano de volta atrás, que é comentário)
const aplicavel = mig.split('PLANO DE VOLTA ATRÁS')[0];

test('195 revoga do anon as 4 funções antigas (F-14 e F-19)', () => {
  for (const f of ['move_table_secure', 'cancel_pending_table_items_secure', 'update_product_secure', 'set_product_sold_out_secure']) {
    assert.match(aplicavel, new RegExp(`revoke execute on function public\\.${f}\\([^)]*\\) from public, anon, authenticated`), f);
  }
});

test('195 exige sessão estrita nas 3 leituras (F-16), sem usar a conferência que depende de exigir_sessao', () => {
  for (const f of ['fetch_store_team_members_secure', 'fetch_cash_shifts_history_secure']) {
    const i = aplicavel.indexOf(`create or replace function public.${f}`);
    assert.ok(i > 0, f);
    assert.match(aplicavel.slice(i, i + 400), /_sessao_estrita\(p_token/, f);
  }
  assert.match(aplicavel, /_sessao_estrita\(p_token, p_store_id, array\[''owner'', ''manager''\]\)/);
  // cancelamentos: a conferência nova entra no lugar da antiga (a 193 usava _sessao_equipe_ok, que cede com a chave desligada)
  assert.match(aplicavel, /replace\(v_def, 'if not _sessao_equipe_ok\(p_token, p_store_id, false\)/);
});

test('195 tem plano de volta atrás que devolve os grants', () => {
  const volta = mig.split('PLANO DE VOLTA ATRÁS')[1] ?? '';
  for (const f of ['move_table_secure', 'cancel_pending_table_items_secure', 'update_product_secure', 'set_product_sold_out_secure']) {
    assert.match(volta, new RegExp(`grant execute on function public\\.${f}`), f);
  }
});

test('o app não chama mais as funções revogadas', () => {
  for (const f of ['move_table_secure', 'cancel_pending_table_items_secure']) {
    assert.equal(api.includes(`'${f}'`), false, f);
  }
  // as duas antigas de produto só ficam como caminho de compatibilidade (servidor ainda sem a 195, PGRST202)
  assert.equal(api.includes("supabase.rpc('update_product_secure'"), false);
  assert.match(api, /rpcComSessao\('update_product_v2'[\s\S]*?'update_product_secure'\)/);
});

test('as leituras e a edição de produto mandam o token da sessão', () => {
  for (const f of ['fetch_store_team_members_secure', 'fetch_cash_shifts_history_secure', 'fetch_cancelamentos_secure', 'update_product_v2', 'set_product_sold_out_v3']) {
    assert.match(api, new RegExp(`rpcComSessao\\('${f}'`), f);
  }
});
