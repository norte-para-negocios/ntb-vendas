// Robô erp-ao-vivo, ticket 33 (F-07): o estorno de item é provado numa venda de BALCÃO. Desde a 208 (A6) item de mesa paga é recusado (`pago`),
// e o robô que cancelava item de mesa paga mostrava "insumos não voltam" e "fila de estorno vazia" sem o cancelamento nunca ter acontecido.
// Rodar com: npx tsx --test e2e/robo/erp-ao-vivo-cancelamentos.test.ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const src = readFileSync(join(import.meta.dirname, 'erp-ao-vivo.mts'), 'utf8')
const corpo = (nome: string) => src.split(`async function ${nome}(`)[1]?.split('\n}\n')[0] ?? ''

test('o estorno de item (F-07) é provado numa venda de balcão, não de mesa paga', () => {
  const c = corpo('cancelamentoDeItem')
  assert.ok(c, 'cancelamentoDeItem existe')
  assert.match(c, /await venderBalcao\(l, itens\)/)
  assert.doesNotMatch(c, /await vender\(/, 'venda de mesa paga: o Vendas recusa cancelar o item (208)')
  assert.match(corpo('venderBalcao'), /p_order_type: 'counter'/)
  assert.match(corpo('venderBalcao'), /close_counter_order_secure/)
})

test('as lojas reais entram: ODARA (estoque próprio) e Sertão (Omie)', () => {
  const f = corpo('faseCancelamentos')
  assert.match(f, /cancelamentoDeItem\(odara\)/)
  assert.match(f, /cancelamentoDeItemOmie\(sertao\)/)
  assert.match(corpo('cancelamentoDeItemOmie'), /parcial_nao_suportado/)
})

test('a recusa de item de mesa paga (A6) vira conferência, não regra solta', () => {
  assert.match(src, /item de mesa paga: o Vendas recusa cancelar \(A6, migration 208\)/)
})
