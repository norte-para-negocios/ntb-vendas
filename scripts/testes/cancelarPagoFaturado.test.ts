// Revisão do Vendas, A6 (migration 207): as duas funções de cancelar item ganham as recusas `pago` e `faturado` de cancelar_itens_v3.
// Rodar com: npx tsx --test scripts/testes/cancelarPagoFaturado.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ler = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const mig = ler('supabase/migrations/207_cancelar_item_pago_e_faturado.sql');
const volta = ler('supabase/rollbacks/207_voltar.sql');

test('207: as duas funções recusam item faturado e item de mesa paga', () => {
  for (const f of ['cancel_order_item_v2', 'cancel_order_items_autorizado_secure']) {
    const corpo = mig.split(`FUNCTION public.${f}(`)[1].split('$function$;')[0];
    assert.match(corpo, /fiscal_nota_id is not null and status <> 'canceled'/, f);
    assert.match(corpo, /po\.payment_details is not null and po\.order_type = 'table'/, f);
    assert.match(corpo, /'faturado'/, f);
    assert.match(corpo, /'pago'/, f);
  }
});

test('207 preserva o rótulo do modo Aberto da 202 e fecha a função antiga à anon', () => {
  assert.match(mig, /'solicitado_por', 'Pedido pelo modo Aberto'/);
  assert.match(mig, /revoke execute on function public\.cancel_order_items_autorizado_secure\(uuid\[\], text, text, text, text\) from public, anon, authenticated/);
});

test('207 tem volta atrás com os corpos de antes, sem as recusas', () => {
  assert.doesNotMatch(volta, /'faturado'/);
  assert.match(volta, /CREATE OR REPLACE FUNCTION public\.cancel_order_item_v2\(/);
  assert.match(volta, /CREATE OR REPLACE FUNCTION public\.cancel_order_items_autorizado_secure\(/);
  assert.match(volta, /grant execute on function public\.cancel_order_items_autorizado_secure/);
});
