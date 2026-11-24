// Revisão do Vendas, C3 (migration 205): taxa, esgotar e fechar caixa deixam de confiar em uuid enviado; supervisor só por aprovação (senha).
// Rodar com: npx tsx --test scripts/testes/atorPorToken.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ler = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const mig = ler('supabase/migrations/205_ator_por_token_taxa_esgotar_e_fechar_caixa.sql');
const volta = ler('supabase/rollbacks/205_voltar.sql');
const api = ler('lib/api.ts');
const sync = ler('lib/offline/sync.ts');
const store = ler('components/modules/StoreModule.tsx');

test('205 revoga da anon as funções que aceitavam uuid enviado', () => {
  for (const f of ['set_product_sold_out_v2\\(uuid, uuid, boolean, uuid\\)', 'verify_cash_supervisor_secure\\(uuid, text, text\\)', 'close_cash_shift_secure\\(uuid, numeric, jsonb, numeric, uuid, text\\)']) {
    assert.match(mig, new RegExp(`revoke execute on function public\\.${f} from public, anon, authenticated`), f);
    assert.match(volta, new RegExp(`grant execute on function public\\.${f}`), f);
  }
  assert.match(mig, /rename to _add_fee_item_secure_base/);
  assert.match(volta, /rename to add_fee_item_secure/);
});

test('205: a taxa confere o dono do token e usa o uuid dele, nunca o enviado', () => {
  const t = mig.split('create or replace function public.add_fee_item_secure')[1].split('$$;')[0];
  assert.match(t, /_sessao_ator\(p_token, p_store_id\)/);
  assert.match(t, /_ator_caixa\(a\)/);
  assert.match(t, /_add_fee_item_secure_base\(p_store_id, p_table_id, p_product_id, p_quantity, \(a->>'user_id'\)::uuid/);
});

test('205: o supervisor entra por aprovação (código), não por uuid', () => {
  const v = mig.split('create or replace function public.close_cash_shift_v2')[1];
  assert.match(v, /p_aprovacao text/);
  assert.doesNotMatch(v.split('$$;')[0], /p_approved_by_user_id/);
  assert.match(v, /from aprovacoes_caixa where token = p_aprovacao and store_id = sh\.store_id and expira_em > now\(\)/);
  const verif = mig.split('create or replace function public.verify_cash_supervisor_v2')[1].split('$$;')[0];
  assert.match(verif, /r - 'user_id'/);
});

test('o app lança taxa, fecha caixa e confere supervisor por sessão, sem mandar uuid de supervisor', () => {
  assert.match(api, /rpcComSessao\('add_fee_item_secure'/);
  assert.match(api, /rpcComSessao\('close_cash_shift_v2'/);
  assert.match(api, /rpcComSessao\('verify_cash_supervisor_v2'/);
  assert.equal(api.includes("supabase.rpc('add_fee_item_secure'"), false);
  assert.equal(api.includes("supabase.rpc('verify_cash_supervisor_secure'"), false);
  // o fechamento da tela passa a aprovação, não o uuid
  assert.match(store, /handleConfirmCloseShift\(verify\.aprovacao\)/);
  assert.equal(/handleConfirmCloseShift\(verify\.user_id\)/.test(store), false);
});

test('o fechamento enfileirado sem internet usa a função nova e leva a aprovação', () => {
  assert.match(sync, /rpcComTokenGuardado\('close_cash_shift_v2'/);
  assert.match(api, /p_aprovacao: aprovacao \?\? null,\n    \}\);\n    return \{ success: true \};/);
});
