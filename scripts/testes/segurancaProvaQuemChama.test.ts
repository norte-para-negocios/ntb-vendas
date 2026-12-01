// Ticket 29 (migration 198, F-15, F-17, F-18, F-21): o servidor prova quem chama pelo token de sessão; o app manda o token.
// Rodar com: npx tsx --test scripts/testes/segurancaProvaQuemChama.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ler = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const mig = ler('supabase/migrations/198_seguranca_prova_de_quem_chama.sql');
const aplicavel = mig.split('PLANO DE VOLTA ATRÁS')[0];
const volta = mig.split('PLANO DE VOLTA ATRÁS')[1] ?? '';
const api = ler('lib/api.ts');
const sync = ler('lib/offline/sync.ts');
const criar = ler('lib/offline/criarPedido.ts');

test('198: as funções novas conferem a sessão com a conferência estrita (não a que depende de exigir_sessao)', () => {
  assert.doesNotMatch(aplicavel, /_sessao_ok\(|_sessao_equipe_ok\(/);
  for (const f of ['toggle_service_fee_secure', 'cancel_order_item_v2', 'move_table_v2', 'open_cash_shift_secure', 'close_cash_shift_secure', 'close_table_orders_v2', 'create_order_secure']) {
    const i = aplicavel.indexOf(`create or replace function public.${f}(`);
    assert.ok(i > 0, `${f} ausente`);
    assert.match(aplicavel.slice(i, i + 3500), /_sessao_ator\(/, f);
  }
});

test('198: as funções de antes saem da chave anônima (viram _base ou são revogadas)', () => {
  for (const b of ['_open_cash_shift_secure_base', '_close_cash_shift_secure_base', '_close_table_orders_v2_base', '_create_order_secure_base']) {
    assert.match(aplicavel, new RegExp(`revoke all on function public\\.${b}\\([^)]*\\) from public, anon, authenticated`), b);
  }
  assert.match(aplicavel, /revoke execute on function public\.close_table_orders_secure\(uuid, text, jsonb\) from public, anon, authenticated/);
});

test('198: a prova de senha não é sessão (tabela própria, sem acesso da anon)', () => {
  assert.match(aplicavel, /create table if not exists public\.provas_lancador/);
  assert.match(aplicavel, /revoke all on table public\.provas_lancador from public, anon, authenticated/);
  assert.doesNotMatch(aplicavel, /insert into sessoes_app/);
});

test('198: tem plano de volta atrás', () => {
  assert.match(volta, /rename to create_order_secure/);
  assert.match(volta, /grant execute on function public\.close_table_orders_secure/);
});

test('o app manda o token nas chamadas migradas (e cai na antiga por PGRST202)', () => {
  assert.match(api, /rpcComSessao\('toggle_service_fee_secure'/);
  assert.match(api, /rpcComSessao\('cancel_order_item_v2'/);
  assert.match(api, /rpcComSessao\('move_table_v2'/);
  assert.match(api, /rpcComSessao\('open_cash_shift_secure'/);
  assert.match(api, /rpcComSessao\('close_cash_shift_secure'/);
});

test('a fila sem internet guarda o token e a prova de quem lançou', () => {
  assert.match(api, /p_prova: provaDoLancador/);
  assert.match(api, /p_token: tokenDaLoja\(\)/);
  assert.match(criar, /p_token/);
  assert.match(sync, /rpcComTokenGuardado\('open_cash_shift_secure'/);
  assert.match(sync, /rpcComTokenGuardado\('close_cash_shift_secure'/);
});
