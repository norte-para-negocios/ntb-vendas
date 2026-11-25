// Revisão do Vendas, A8: cada migration de 196 a 212 tem a volta atrás completa (SQL de verdade, não bloco comentado) e a ORDEM.md cita todas.
// Rodar com: npx tsx --test scripts/testes/rollbacksCompletos.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const raiz = process.cwd();
const numeros = Array.from({ length: 17 }, (_, i) => 196 + i);

test('toda migration de 196 a 212 existe e tem volta atrás com begin/commit e SQL executável (sem ser só comentário)', () => {
  for (const n of numeros) {
    assert.ok(readdirSync(join(raiz, 'supabase/migrations')).some((f) => f.startsWith(`${n}_`)), `migration ${n}`);
    const arq = join(raiz, `supabase/rollbacks/${n}_voltar.sql`);
    assert.ok(existsSync(arq), `rollback ${n}`);
    const sql = readFileSync(arq, 'utf8');
    const semComentarios = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    assert.match(semComentarios, /^\s*begin;/m, `${n}: begin`);
    assert.match(semComentarios, /^\s*commit;/m, `${n}: commit`);
    assert.ok(semComentarios.split(';').filter((c) => c.trim()).length >= 4, `${n}: SQL de verdade`);
  }
});

test('196, 197 e 198 devolvem os corpos de antes (create or replace de função), não só grants e drops', () => {
  for (const n of [196, 197, 198]) assert.match(readFileSync(join(raiz, `supabase/rollbacks/${n}_voltar.sql`), 'utf8'), /CREATE OR REPLACE FUNCTION public\./);
  assert.match(readFileSync(join(raiz, 'supabase/rollbacks/198_voltar.sql'), 'utf8'), /drop table if exists public\.provas_lancador/);
  assert.match(readFileSync(join(raiz, 'supabase/rollbacks/197_voltar.sql'), 'utf8'), /create policy "allow_all_anon" on public\.stores/);
});

test('ORDEM.md lista as 17 voltas de trás para frente', () => {
  const md = readFileSync(join(raiz, 'supabase/rollbacks/ORDEM.md'), 'utf8');
  const achados = [...md.matchAll(/^\| \d+ \| `(\d+)_voltar\.sql`/gm)].map((m) => Number(m[1]));
  assert.deepEqual(achados, [...numeros].reverse());
});
