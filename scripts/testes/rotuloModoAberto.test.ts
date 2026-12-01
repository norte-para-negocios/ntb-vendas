// Revisão do Vendas, B19 (migration 211): o rótulo "Pedido pelo modo Aberto" só vale quando a chamada vem do modo Aberto de verdade.
// Rodar com: npx tsx --test scripts/testes/rotuloModoAberto.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ler = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const mig = ler('supabase/migrations/211_rotulo_modo_aberto_explicito.sql');
const api = ler('lib/api.ts');
const store = ler('components/modules/StoreModule.tsx');

test('211: as duas funções só gravam o rótulo com p_modo_aberto = true e tiram a assinatura de 5 argumentos', () => {
  assert.match(mig, /drop function if exists public\.cancelar_itens_v3\(jsonb, text, text, text, text\)/);
  assert.match(mig, /drop function if exists public\.cancel_order_items_autorizado_secure\(uuid\[\], text, text, text, text\)/);
  assert.equal((mig.match(/p_modo_aberto boolean DEFAULT false/g) ?? []).length, 2);
  assert.equal((mig.match(/case when coalesce\(p_modo_aberto, false\) then jsonb_build_object\('solicitado_por', 'Pedido pelo modo Aberto'\) else '\{\}'::jsonb end/g) ?? []).length, 2);
  assert.doesNotMatch(mig, /is null then jsonb_build_object\('solicitado_por', 'Pedido pelo modo Aberto'\)/);
});

test('211 mantém as recusas pago/faturado da 208 e o grant fechado da função antiga', () => {
  assert.match(mig, /'faturado'/);
  assert.match(mig, /revoke all on function public\.cancel_order_items_autorizado_secure\(uuid\[\], text, text, text, text, boolean\) from public, anon, authenticated/);
});

test('o app manda p_modo_aberto só no modo Aberto e repete sem ele se o servidor ainda não tem a 211', () => {
  assert.match(api, /modoAberto \? \{ \.\.\.corpo, p_modo_aberto: true \} : corpo/);
  assert.match(api, /if \(modoAberto && error\?\.code === 'PGRST202'\)/);
});

test('as 4 telas que cancelam com senha dizem se é o modo Aberto', () => {
  const chamadas = store.match(/await cancelarItensComSenha\([^\n]*\);/g) ?? [];
  assert.equal(chamadas.length, 4);
  for (const c of chamadas) assert.match(c, /(isAberto|loggedUser\??\.role === 'open')\);$/, c);
});
