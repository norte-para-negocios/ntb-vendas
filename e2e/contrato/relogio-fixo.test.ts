// Relógio fixo do contrato (e2e/contrato/relogio-fixo.sql): com ele, o preço por horário NÃO depende da hora em que o portão roda.
// Defeito de 08/12/2026: o contrato do Android 1.0.54 foi gravado na hora do almoço (Pudim no almoço = R$ 10) e reprovava sozinho de
// madrugada (Pudim = R$ 14): close_table_orders_v2 #1059 recusava "valor pago menor que o total" (R$ 29,00 contra R$ 27,50).
// Usa o banco da cópia local (só leitura: tudo dentro de begin/rollback). Sem a cópia local no ar, o teste é pulado.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { scheduledPrice, type PriceSchedule } from '../../lib/priceSchedule.ts'

const BANCO_SH = path.join(import.meta.dirname, 'banco.sh')
const FIXO = fs.readFileSync(path.join(import.meta.dirname, 'relogio-fixo.sql'), 'utf8')
const sql = (q: string) => execFileSync(BANCO_SH, ['consultar'], { input: q, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
const temBanco = (() => { try { return sql('select 1;').trim() === '1' } catch { return false } })()
const pular = temBanco ? false : 'cópia local do Vendas fora do ar (e2e/contrato/banco.sh)'

// Para cada produto com regra de horário: quantos preços diferentes o SERVIDOR (effective_product_price) cobra numa semana, de 30 em 30 min.
const VARIACAO = `select coalesce(jsonb_agg(jsonb_build_object('nome', nome, 'precos', n)), '[]') from (
  select p.name as nome, count(distinct public.effective_product_price(p.id, p.store_id, p.category_id, coalesce(p.promo_price, p.price), ts)) as n
    from products p
    cross join generate_series(timestamptz '2026-12-06 00:00-03', timestamptz '2026-12-12 23:30-03', interval '30 min') ts
   where exists (select 1 from price_schedules s where s.active and s.store_id = p.store_id and (s.product_id = p.id or s.category_id = p.category_id))
   group by p.id, p.name) x where n > 1;`
const PUDIM = `select public.effective_product_price(p.id, p.store_id, p.category_id, coalesce(p.promo_price, p.price), timestamptz '2026-12-08 04:00-03')
  from products p where p.name = '[SEMENTE] Pudim';`
const REGRAS = `select coalesce(jsonb_agg(to_jsonb(s)), '[]') from price_schedules s where s.active;`
const comFixo = (q: string) => `begin;\n\\set relogio '2026-12-07 12:00'\n${FIXO}\n${q}\nrollback;\n`
const linhaJson = (saida: string) => JSON.parse(saida.trim().split('\n').filter((l) => l.startsWith('[')).pop() ?? '[]')

test('banco.sh restaurar aplica o relógio fixo (gravador e portão usam o mesmo restaurar)', () => {
  const sh = fs.readFileSync(BANCO_SH, 'utf8')
  const bloco = sh.slice(sh.indexOf('  restaurar)'), sh.indexOf('  aplicar)'))
  assert.match(bloco, /relogio-fixo\.sql/)
  assert.ok(bloco.indexOf('relogio-fixo.sql') < bloco.indexOf('subir_api'), 'o relógio fixo tem de entrar antes de a API voltar')
})

test('o banco como o restaurar deixa não tem preço que muda com a hora', { skip: pular }, () => {
  assert.deepEqual(linhaJson(sql(`begin;\n${VARIACAO}\nrollback;\n`)), [], 'rode e2e/contrato/banco.sh restaurar; se continuar, o relógio fixo não está sendo aplicado')
})

test('com o relógio fixo, o servidor cobra o mesmo preço a semana inteira', { skip: pular }, () => {
  assert.deepEqual(linhaJson(sql(comFixo(VARIACAO))), [])
})

test('o relógio fixo é o do almoço de segunda: Pudim a R$ 10 mesmo de madrugada (como no contrato do Android, total R$ 27,50)', { skip: pular }, () => {
  const saida = sql(comFixo(PUDIM)).trim().split('\n').filter((l) => /^\d/.test(l)).pop()
  assert.equal(Number(saida), 10)
})

test('com o relógio fixo, o app (lib/priceSchedule.ts) também chega no mesmo preço a semana inteira', { skip: pular }, () => {
  const regras = linhaJson(sql(comFixo(REGRAS))) as PriceSchedule[]
  assert.ok(regras.length > 0)
  for (const r of regras) {
    const precos = new Set<number>()
    for (let m = 0; m < 7 * 24 * 60; m += 30) precos.add(scheduledPrice(100, [r], new Date(Date.UTC(2026, 11, 6, 3) + m * 60_000)))
    assert.equal(precos.size, 1, `regra ${r.name} ainda depende da hora no app`)
  }
})
