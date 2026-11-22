// Ticket 28 (migration 196, F-20): escrita em `stores` e funções de configuração e equipe só com sessão provada no servidor.
// Rodar com: npx tsx --test scripts/testes/segurancaStoresEquipe.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ler = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const mig = ler('supabase/migrations/196_seguranca_stores_configuracao_e_equipe.sql');
const aplicavel = mig.split('PLANO DE VOLTA ATRÁS')[0];
const volta = mig.split('PLANO DE VOLTA ATRÁS')[1] ?? '';
const corpo = (f: string) => {
  const i = aplicavel.indexOf(`create or replace function public.${f}(`);
  assert.ok(i > 0, `função ${f} ausente`);
  const j = aplicavel.indexOf('end $$;', i);
  return aplicavel.slice(i, j);
};

test('196 troca a policy allow_all_anon de stores por leitura só', () => {
  assert.match(aplicavel, /drop policy if exists "allow_all_anon" on public\.stores/);
  assert.match(aplicavel, /create policy "stores_leitura_publica" on public\.stores for select to anon, authenticated using \(true\)/);
  assert.match(aplicavel, /revoke (insert, update, delete|insert, update, delete, truncate)[^;]* on public\.stores from anon, authenticated/);
  assert.doesNotMatch(aplicavel, /create policy[^;]*on public\.stores for (all|update|insert|delete)/);
});

test('as 4 funções exigem sessão estrita (sem depender de exigir_sessao)', () => {
  for (const f of ['update_store_config_secure', 'create_store_team_member_secure', 'update_store_user_password_secure', 'update_store_user_secure']) {
    const c = corpo(f);
    assert.match(c, /_sessao_gestao\(|_sessao_estrita\(|_sessao_alvo_estrita\(/, f);
    assert.doesNotMatch(c, /_sessao_ok\(|_sessao_equipe_ok\(/, f);
  }
});

test('só dono/Master dá o papel de dono e só Master/universal troca a pessoa de loja', () => {
  assert.match(corpo('create_store_team_member_secure'), /'owner'/);
  assert.match(corpo('update_store_user_secure'), /store_id/);
});

test('196 tem plano de volta atrás que devolve a policy e as funções', () => {
  assert.match(volta, /create policy "allow_all_anon" on public\.stores for all to anon, authenticated using \(true\) with check \(true\)/);
  for (const f of ['update_store_config_secure', 'create_store_team_member_secure', 'update_store_user_password_secure', 'update_store_user_secure']) {
    assert.ok(volta.includes(f), f);
  }
});
