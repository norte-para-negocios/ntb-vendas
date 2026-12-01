// Migration 212: as maquininhas da loja só mudam com sessão de gestão (a 195 deixava qualquer sessão da equipe).
// Rodar com: npx tsx --test scripts/testes/maquininhasSoGestao.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ler = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const mig = ler('supabase/migrations/212_maquininhas_so_gestao.sql');
const volta = ler('supabase/rollbacks/212_voltar.sql');
const m195 = ler('supabase/migrations/195_maquininhas_da_loja.sql');

test('212 confere sessão de gestão (permissão settings) e não a da equipe', () => {
  assert.match(mig, /if not _sessao_gestao\(p_token, p_store_id, 'settings'\)/);
  assert.doesNotMatch(mig.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n'), /_sessao_equipe_ok/);
  assert.match(mig, /grant execute on function public\.update_store_maquininhas_secure\(uuid, text\[\], text\) to anon, authenticated/);
});

test('212 mantém o resto do corpo da 195 (catálogo fechado, resposta, atualização)', () => {
  const corpo = (s: string) => s.split('as $$')[1].split('end $$;')[0].replace(/_sessao_(gestao\(p_token, p_store_id, 'settings'\)|equipe_ok\(p_token, p_store_id, false\))/, 'X');
  assert.equal(corpo(mig), corpo(m195));
});

test('a volta da 212 devolve exatamente o corpo da 195', () => {
  const corpo = (s: string) => s.split('as $$')[1].split('end $$;')[0];
  assert.equal(corpo(volta), corpo(m195));
});
