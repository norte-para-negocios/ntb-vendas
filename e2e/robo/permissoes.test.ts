// Testes das partes puras do robô de permissões (ticket 17). Casos montados à mão a partir das regras do dono
// (AGENTS.md: R1, R2, R3/R4, migrations 158, 159, 178 e 183), sem importar lib/rolePermissions.ts nem chamar RPC.
import test from 'node:test'
import assert from 'node:assert/strict'
import { podeAutorizar, abaLiberada, botaoMoverItemVisivel, botaoTrocarMesaVisivel, TravaSenha, valorCancelado, auditoriaEsperada, esperadoCancelarComSenha, tabelaMd, estadoDoCargo, podeReceberPagamento, podeLancarTaxa, consolidarMatriz, matrizMd } from './permissoes.ts'

const dono = { role: 'owner', permissions: {} }
const gerente = { role: 'manager', permissions: { menu: true, admin: true, caixa: true, tables: true, trocas: true } }
const caixaTrocas = { role: 'cashier', permissions: { caixa: true, tables: true, trocas: true } }
const caixaPuro = { role: 'cashier', permissions: { caixa: true, tables: true, trocas: false } }
const garcom = { role: 'waiter', permissions: { tables: true, trocas: false } }
const aberto = { role: 'open', permissions: {} }
const universal = { role: 'universal', permissions: {} }
const ACOES4 = ['cancelar_item', 'cancelar_pedido', 'trocar_mesa', 'mover_item'] as const

test('sem matriz salva: gerente faz as 4; caixa só cancela item e pedido; garçom nenhuma; aberto nenhuma', () => {
  for (const a of ACOES4) assert.equal(podeAutorizar(gerente, null, a), true, `gerente ${a}`)
  assert.deepEqual(ACOES4.map((a) => podeAutorizar(caixaPuro, null, a)), [true, true, false, false])
  for (const a of ACOES4) assert.equal(podeAutorizar(garcom, null, a), false, `garçom ${a}`)
  for (const a of ACOES4) assert.equal(podeAutorizar(aberto, null, a), false, `aberto ${a}`)
})

test('dono e universal fazem tudo, mesmo com a matriz da loja negando', () => {
  const nega = { manager: { cancelar_item: false }, cashier: { cancelar_item: false } }
  for (const a of ACOES4) { assert.equal(podeAutorizar(dono, nega, a), true); assert.equal(podeAutorizar(universal, nega, a), true) }
})

test('a permissão individual "trocas" cobre as 4 ações; "supervisiona_caixa" só cancelar pedido', () => {
  for (const a of ACOES4) assert.equal(podeAutorizar(caixaTrocas, null, a), true, `caixa com trocas ${a}`)
  const garcomTrocas = { role: 'waiter', permissions: { trocas: true } }
  for (const a of ACOES4) assert.equal(podeAutorizar(garcomTrocas, null, a), true, `garçom com trocas ${a}`)
  const sup = { role: 'waiter', permissions: { supervisiona_caixa: true } }
  assert.deepEqual(ACOES4.map((a) => podeAutorizar(sup, null, a)), [false, true, false, false])
})

test('matriz salva da loja vale sobre o padrão (nos dois sentidos), por função e por ação', () => {
  const salva = { cashier: { cancelar_item: false, trocar_mesa: true }, waiter: { cancelar_item: true } }
  assert.deepEqual(ACOES4.map((a) => podeAutorizar(caixaPuro, salva, a)), [false, true, true, false])
  assert.deepEqual(ACOES4.map((a) => podeAutorizar(garcom, salva, a)), [true, false, false, false])
  assert.equal(podeAutorizar(gerente, { manager: { mover_item: false } }, 'mover_item'), true, 'o gerente do teste tem "trocas" e isso vence a matriz')
  assert.equal(podeAutorizar({ role: 'manager', permissions: {} }, { manager: { mover_item: false } }, 'mover_item'), false)
})

test('valor que não é booleano na matriz é ignorado (cai no padrão)', () => {
  assert.equal(podeAutorizar(caixaPuro, { cashier: { cancelar_item: 'nao' } }, 'cancelar_item'), true)
})

test('botões da tela: trocar mesa segue a permissão; mover item aparece também no modo Aberto', () => {
  assert.equal(botaoTrocarMesaVisivel(garcom, null), false)
  assert.equal(botaoTrocarMesaVisivel(caixaPuro, null), false)
  assert.equal(botaoTrocarMesaVisivel(caixaTrocas, null), true)
  assert.equal(botaoTrocarMesaVisivel(aberto, null), false)
  assert.equal(botaoMoverItemVisivel(aberto, null), true)
  assert.equal(botaoMoverItemVisivel(garcom, null), false)
  assert.equal(botaoMoverItemVisivel(gerente, null), true)
})

test('abas: gerente é permissivo, garçom e caixa só com a chave true, dono sempre, aberto só mesas, caixa exige true', () => {
  assert.equal(abaLiberada(dono, 'admin'), true)
  assert.equal(abaLiberada({ role: 'manager', permissions: {} }, 'menu'), true)
  assert.equal(abaLiberada({ role: 'manager', permissions: { menu: false } }, 'menu'), false)
  assert.equal(abaLiberada({ role: 'manager', permissions: {} }, 'caixa'), false)
  assert.equal(abaLiberada(garcom, 'menu'), false)
  assert.equal(abaLiberada(garcom, 'tables'), true)
  assert.equal(abaLiberada({ role: 'waiter', permissions: {} }, 'tables'), false)
  assert.equal(abaLiberada(caixaPuro, 'caixa'), true)
  assert.equal(abaLiberada(aberto, 'tables'), true)
  assert.equal(abaLiberada(aberto, 'caixa'), false)
  assert.equal(abaLiberada(aberto, 'admin'), false)
})

test('trava de senha: 10 erros = 1 minuto; a 10ª ainda responde "inválida"; a 11ª, mesmo certa, "travada"', () => {
  const t = new TravaSenha()
  for (let i = 1; i <= 9; i++) assert.equal(t.tentar(false, 1000 * i), 'invalida', `erro ${i}`)
  assert.equal(t.tentar(false, 10_000), 'invalida')
  assert.equal(t.tentar(true, 11_000), 'travada')
  assert.equal(t.tentar(false, 12_000), 'travada')
  assert.equal(t.segundosRestantes(12_000), 58)
  assert.equal(t.tentar(true, 10_000 + 60_000), 'ok', 'passado 1 minuto, a senha certa entra')
})

test('trava de senha: acerto zera o contador de erros; depois de travar e liberar o contador recomeça do zero', () => {
  const t = new TravaSenha()
  for (let i = 0; i < 9; i++) t.tentar(false, i)
  assert.equal(t.tentar(true, 20), 'ok')
  for (let i = 0; i < 9; i++) assert.equal(t.tentar(false, 30 + i), 'invalida')
  assert.equal(t.tentar(false, 40), 'invalida')
  assert.equal(t.tentar(false, 41), 'travada')
  assert.equal(t.tentar(false, 40 + 60_000), 'invalida')
  assert.equal(t.erros, 1)
})

test('valor cancelado: preço do item x quantidade que saiu, em centavos', () => {
  assert.equal(valorCancelado(1890, 1), 1890)
  assert.equal(valorCancelado(1890, 3), 5670)
  assert.equal(valorCancelado(5, 7), 35)
})

test('auditoria: quem autorizou sempre; quem pediu só se for outra pessoa (sem nome = modo Aberto, rótulo "Pedido pelo modo Aberto"); parte guarda "parcial" e "de"', () => {
  assert.deepEqual(
    auditoriaEsperada({ autorizador: 'Ana Gerente', solicitante: 'Beto Garçom', produto: 'Água', quantidadeCancelada: 1, quantidadeOriginal: 2, precoCent: 500, motivo: 'cliente desistiu' }),
    { autorizado_por: 'Ana Gerente', solicitado_por: 'Beto Garçom', produto: 'Água', quantidade: 1, valor: 5, motivo: 'cliente desistiu', parcial: true, de: 2 })
  assert.deepEqual(
    auditoriaEsperada({ autorizador: 'Ana Gerente', solicitante: 'Ana Gerente', produto: 'Moqueca', quantidadeCancelada: 1, quantidadeOriginal: 1, precoCent: 12990, motivo: 'errado' }),
    { autorizado_por: 'Ana Gerente', produto: 'Moqueca', quantidade: 1, valor: 129.9, motivo: 'errado' })
  assert.deepEqual(
    auditoriaEsperada({ autorizador: 'Ana', solicitante: null, produto: 'X', quantidadeCancelada: 2, quantidadeOriginal: 2, precoCent: 1050, motivo: 'abc' }),
    { autorizado_por: 'Ana', solicitado_por: 'Pedido pelo modo Aberto', produto: 'X', quantidade: 2, valor: 21, motivo: 'abc' })
})

test('cancelar com senha: o resultado esperado por tipo de senha', () => {
  const salva = null
  assert.deepEqual(esperadoCancelarComSenha('errada', null, salva, 'cancelar_item'), { success: false, error: 'invalid' })
  assert.deepEqual(esperadoCancelarComSenha('outra-loja', null, salva, 'cancelar_item'), { success: false, error: 'invalid' })
  assert.deepEqual(esperadoCancelarComSenha('vazia', null, salva, 'cancelar_item'), { success: false, error: 'invalid' })
  assert.deepEqual(esperadoCancelarComSenha('de-pessoa', garcom, salva, 'cancelar_item'), { success: false, error: 'sem_permissao' })
  assert.deepEqual(esperadoCancelarComSenha('de-pessoa', caixaPuro, salva, 'cancelar_item'), { success: true })
  assert.deepEqual(esperadoCancelarComSenha('de-pessoa', caixaPuro, salva, 'trocar_mesa'), { success: false, error: 'sem_permissao' })
  assert.deepEqual(esperadoCancelarComSenha('de-pessoa', gerente, salva, 'cancelar_pedido'), { success: true })
})

test('estado do cargo: rótulo curto para a matriz', () => {
  assert.equal(estadoDoCargo(true), 'sim')
  assert.equal(estadoDoCargo(false), 'não')
})

test('tabela markdown: cabeçalho, separador e barras dentro do texto escapadas', () => {
  const t = tabelaMd(['A', 'B'], [['1', 'x|y'], ['2', 'z']])
  assert.equal(t, '| A | B |\n|---|---|\n| 1 | x\\|y |\n| 2 | z |')
})

test('receber pagamento (cortesia): sem módulo Caixa todos; com módulo só quem tem a chave caixa; taxa só com a chave caixa', () => {
  assert.equal(podeReceberPagamento(garcom, false), true)
  assert.equal(podeReceberPagamento(garcom, true), false)
  assert.equal(podeReceberPagamento(caixaPuro, true), true)
  assert.equal(podeReceberPagamento(aberto, false), false)
  assert.equal(podeReceberPagamento(dono, true), true)
  assert.equal(podeLancarTaxa(garcom), false)
  assert.equal(podeLancarTaxa(caixaPuro), true)
  assert.equal(podeLancarTaxa(dono), true)
  assert.equal(podeLancarTaxa(aberto), false)
})

test('matriz consolidada: lojas iguais colapsam; divergência leva a marca e o esperado; cargo fora da matriz é ignorado', () => {
  const o = (loja: string, cargo: string, observado: string, esperado = 'não') => ({ loja, cargo, acao: 'trocar mesa', canal: 'RPC' as const, esperado, observado, ok: esperado === observado })
  const linhas = consolidarMatriz([o('ODARA', 'garçom', 'não'), o('ZZ', 'garçom', 'não'), o('ODARA', 'gerente', 'sim', 'sim'), o('ZZ', 'caixa (sem trocas)', 'sim'), o('ODARA', 'curioso', 'sim')])
  assert.equal(linhas.length, 1)
  assert.equal(linhas[0].celulas['garçom'].texto, 'não')
  assert.equal(linhas[0].celulas['gerente'].texto, 'sim')
  assert.equal(linhas[0].celulas['caixa (sem trocas)'].texto, 'sim ✘ (esperado não)')
  assert.equal(linhas[0].celulas['curioso'], undefined)
  const dif = consolidarMatriz([o('ODARA', 'garçom', 'sim', 'sim'), o('ZZ', 'garçom', 'não', 'sim')])
  assert.equal(dif[0].celulas['garçom'].texto, 'ODARA sim, ZZ não ✘ (esperado sim)')
  assert.match(matrizMd([o('ODARA', 'garçom', 'não')], 'esperado'), /\| trocar mesa \| RPC \| não \| - /)
})
