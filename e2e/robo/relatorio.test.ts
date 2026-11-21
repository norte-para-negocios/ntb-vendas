import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gravidadeDoTipo, ordenarFalhas, formatarListaFalhas, classificarAcao, formatarInventario, valoresInvalidos, ehFalhaDeCarga, type Falha, type TelaInventario } from './relatorio.ts'

const f = (o: Partial<Falha>): Falha => ({
  tipo: 'erro-console', gravidade: 2, loja: 'Sertão', cargo: 'dono', tamanho: 'pc', tela: 'Caixa', passo: 'abrir Caixa', esperado: 'e', mostrado: 'm', print: 'prints/x.png', ...o,
})

test('gravidade: conta errada (e cadeado aberto, que é grave) > trava/erro > visual', () => {
  for (const t of ['valor-invalido', 'conta-divergente', 'cadeado-aberto', 'furo-de-acesso'] as const) assert.equal(gravidadeDoTipo(t), 1, t)
  for (const t of ['permissao-divergente', 'cadeado-ausente', 'cadeado-indevido', 'item-ausente', 'erro-http-pagina', 'erro-http-requisicao', 'tela-quebrada', 'erro-console', 'tela-vazia', 'timeout', 'execucao'] as const) assert.equal(gravidadeDoTipo(t), 2, t)
  for (const t of ['texto-cortado', 'estouro-horizontal'] as const) assert.equal(gravidadeDoTipo(t), 3, t)
})

test('ordena por gravidade, loja, cargo, tamanho, tela, tipo, e é estável com entrada embaralhada', () => {
  const a = [f({ gravidade: 3, tela: 'A' }), f({ gravidade: 1, tela: 'Z' }), f({ gravidade: 2, loja: 'ODARA', tela: 'B' }), f({ gravidade: 2, loja: 'ZZ', tela: 'B' }), f({ gravidade: 2, tamanho: 'celular', tela: 'B' })]
  const k = (x: Falha) => `${x.gravidade}${x.loja}${x.tamanho}${x.tela}`
  const o1 = ordenarFalhas(a).map(k)
  assert.deepEqual(o1, ordenarFalhas([...a].reverse()).map(k))
  assert.equal(o1[0], '1SertãopcZ')
  assert.equal(o1[4], '3SertãopcA')
})

test('lista em markdown traz os campos combinados (inclui o tamanho) e conta por gravidade', () => {
  const md = formatarListaFalhas([f({ gravidade: 1, tipo: 'cadeado-aberto' }), f({}), f({ gravidade: 3, tipo: 'texto-cortado' })], { visitas: 10, telas: 5, logins: 2 })
  for (const campo of ['Gravidade', 'Loja', 'Tamanho', 'Tela', 'Passo', 'Esperado', 'Mostrado', 'Print']) assert.match(md, new RegExp(campo))
  assert.match(md, /conta errada: 1/)
  assert.match(md, /trava\/erro: 1/)
  assert.match(md, /visual: 1/)
  assert.match(md, /prints\/x\.png/)
})

test('lista vazia diz que não houve falha, e a lista é a mesma para a mesma entrada (sem data nem tempo)', () => {
  assert.match(formatarListaFalhas([], { visitas: 1, telas: 1, logins: 1 }), /nenhuma falha/i)
  const a = [f({}), f({ tela: 'Y' })]
  assert.equal(formatarListaFalhas(a, { visitas: 2, telas: 2, logins: 1 }), formatarListaFalhas([...a].reverse(), { visitas: 2, telas: 2, logins: 1 }))
})

test('o texto de uma célula com barra vertical ou quebra de linha não quebra a tabela', () => {
  const md = formatarListaFalhas([f({ mostrado: 'a | b\nc' })], { visitas: 1, telas: 1, logins: 1 })
  assert.match(md, /a \\\| b ⏎ c/)
})

test('classifica ação que grava só pelo texto, sem acionar nada (termos do Vendas)', () => {
  for (const t of ['Salvar', 'Excluir produto', 'Novo produto', 'Receber pagamento', 'Fechar caixa', 'Abrir caixa', 'Nova venda', 'Enviar pedido', 'Lançar pedido', 'Cancelar nota', 'Emitir nota', 'Imprimir teste', 'Bater ponto', 'Registrar sangria', 'Entregar', 'Pagar', 'Confirmar']) assert.equal(classificarAcao(t), 'grava', t)
  for (const t of ['Buscar', 'Filtros', 'Exportar CSV', 'Voltar', 'Ver detalhes', 'Histórico', 'Resumo', 'Cancelar']) assert.equal(classificarAcao(t), 'leitura', t)
})

test('detecta valor quebrado na tela', () => {
  assert.deepEqual(valoresInvalidos('Total R$ NaN e 3 itens'), ['NaN'])
  assert.deepEqual(valoresInvalidos('Valor undefined'), ['undefined'])
  assert.deepEqual(valoresInvalidos('Troco: Infinity'), ['Infinity'])
  assert.deepEqual(valoresInvalidos('[object Object]'), ['[object Object]'])
  assert.deepEqual(valoresInvalidos('Banana, Nanquim, Indefinido pelo usuário'), [])
})

test('inventário junta a mesma tela de vários cargos e tamanhos', () => {
  const t: TelaInventario[] = [
    { tela: 'Caixa', loja: 'Sertão', cargo: 'dono', tamanho: 'pc', esperado: 'abre', resultado: 'abriu', titulo: 'Caixa', acoes: [{ texto: 'Abrir caixa', tipo: 'botão' }, { texto: 'Buscar', tipo: 'botão' }] },
    { tela: 'Caixa', loja: 'Sertão', cargo: 'garcom', tamanho: 'celular', esperado: 'trancada', resultado: 'trancada (cadeado)', titulo: '', acoes: [] },
  ]
  const md = formatarInventario(t)
  assert.match(md, /## Caixa/)
  assert.match(md, /Abrir caixa/)
  assert.match(md, /grava/)
  assert.match(md, /garcom/)
  assert.match(md, /trancada/)
})

test('reconhece erro de carga da máquina (refaz a visita) sem esconder erro de verdade', () => {
  for (const t of ['canceling statement due to statement timeout', 'Fetch Sales History Error {code: 57014}', 'TypeError: Failed to fetch (offline detectado)', 'AbortError: signal is aborted without reason']) assert.equal(ehFalhaDeCarga(t), true, t)
  for (const t of ['TypeError: Cannot read properties of undefined', 'NaN na tela', '500 POST /rest/v1/rpc/create_order_secure -> function not found', 'Hydration failed']) assert.equal(ehFalhaDeCarga(t), false, t)
})
