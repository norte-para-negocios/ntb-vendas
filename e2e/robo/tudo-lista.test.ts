import test from 'node:test'
import assert from 'node:assert/strict'
import { celulas, lerTabelaDeFalhas, lerFalhasErpAoVivo, lerPerdidas, normalizar, assinatura, compararListas } from './tudo-lista.ts'

const TAB = `# Falhas
| Gravidade | Loja | Cargo | Tamanho | Tela | Passo | Esperado | Mostrado | Print |
|---|---|---|---|---|---|---|---|---|
| 1 conta errada | ODARA | conta | pc | Mesa 31 | divisão igual (3 pessoas) | R$ 110,00 | R$ 110,01 \\| Decomposição: x | prints/a.png |
| 3 visual | ZZ | dono | celular | Configurações › Impressão | abrir | texto inteiro | div cortado | prints/b.png |
`

test('celulas respeita barra escapada', () => {
  assert.deepEqual(celulas('| a | b \\| c | d |'), ['a', 'b | c', 'd'])
  assert.deepEqual(celulas('sem barra'), [])
})

test('lerTabelaDeFalhas lê gravidade, loja, tela, esperado e mostrado', () => {
  const f = lerTabelaDeFalhas(TAB)
  assert.equal(f.length, 2)
  assert.equal(f[0].gravidade, 1)
  assert.equal(f[0].mostrado, 'R$ 110,01 | Decomposição: x')
  assert.equal(f[1].tela, 'Configurações › Impressão')
})

test('lerFalhasErpAoVivo lê as linhas de falha e ignora as regras observadas', () => {
  const md = `# T\n\n## Falhas (1)\n- [gravidade 1, conta-divergente] ZZ › ERP › Movimentações › item cancelado: esperado igual; mostrado diferente | Decomposição: x\n\n## Regras do código observadas (não são falha)\n- [gravidade 1, x] ZZ › a › b: esperado c; mostrado d\n`
  const f = lerFalhasErpAoVivo(md)
  assert.equal(f.length, 1)
  assert.equal(f[0].tela, 'ERP')
  assert.equal(f[0].passo, 'Movimentações › item cancelado')
})

test('lerPerdidas lê só a lista de falhas', () => {
  const md = `## ODARA\n| Situação | Pedidos |\n|---|---:|\n| ok | 1 |\n\n## Lista de falhas para o ticket 25 (1)\n\n| Loja | Pedido | Data (UTC) | Valor | Situação | Itens do pedido | Esperado x encontrado | Motivo provável |\n|---|---|---|---:|---|---|---|---|\n| ODARA BEACH | abc-1 | 2026-10-20 | R$ 12,00 | só faturamento/nota | 90089 x1 |  | nota sem chave |\n`
  const f = lerPerdidas(md)
  assert.equal(f.length, 1)
  assert.equal(f[0].tela, 'pedido abc-1')
})

test('normalizar tira número de mesa e uuid; assinatura de perdidas guarda o pedido', () => {
  assert.equal(normalizar('Mesa 73 (servidor)'), 'Mesa N (servidor)')
  assert.equal(normalizar('x 3b4c5d6e-1111-2222-3333-444455556666 y'), 'x UUID y')
  const f = { gravidade: 1, loja: 'L', cargo: '-', tamanho: '-', tela: 'pedido abc-1', passo: 'perdida', esperado: '', mostrado: '', print: '' }
  assert.ok(assinatura('perdidas', f).includes('pedido abc-1'))
  assert.ok(assinatura('conta', { ...f, tela: 'Mesa 31' }).includes('Mesa N'))
})

test('normalizar troca datas dd/mm/aaaa', () => {
  assert.equal(normalizar('Dia 21/11/2026: faturamento'), 'Dia DD/MM/AAAA: faturamento')
})

test('compararListas: iguais ignora a ordem; diferença aponta de que lado', () => {
  assert.equal(compararListas(['a', 'b', 'a'], ['a', 'a', 'b']).iguais, true)
  const c = compararListas(['a', 'b'], ['a', 'c'])
  assert.equal(c.iguais, false)
  assert.deepEqual(c.soNaPrimeira, ['b'])
  assert.deepEqual(c.soNaSegunda, ['c'])
  assert.equal(compararListas(['a'], ['a', 'a']).iguais, false)
})
