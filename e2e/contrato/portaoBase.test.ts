// Comparação com a base (mesmo instantâneo, sem a migration): só reprova o que a migration PIORA. Tudo puro, sem banco nem rede.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compararComBase, registroDe, ehTimeout, montarRelatorio, chaveDaChamada, modoDaBase, MAX_TENTATIVAS, type RegistroChamada, type Diagnostico, type JaExistente } from './portao.ts'

const ok: Diagnostico = { tipo: 'ok', detalhe: '' }
const quebrou = (categoria: Diagnostico['categoria'] = 'formato', detalhe = 'mudou a forma'): Diagnostico => ({ tipo: 'quebrou', categoria, detalhe })
const reg = (o: Partial<{ status: number; resposta: unknown; diag: Diagnostico; tentativas: number }> = {}): RegistroChamada =>
  registroDe({ i: 3, nome: 'rpc:fetch_kitchen_orders_secure', status: 200, resposta: { order: { tables: null } }, diag: ok, ...o })

test('igual nos dois lados: falha idêntica com e sem a migration = já existente, não reprova', () => {
  const d = quebrou()
  const r = compararComBase(reg({ diag: d }), reg({ diag: d }))
  assert.equal(r.veredito, 'ja_existente')
})
test('pior só na migration: passava na base e falha com a migration = piorou', () => {
  const r = compararComBase(reg(), reg({ status: 404, resposta: { code: 'PGRST202', message: 'x' }, diag: quebrou('funcao_sumida') }))
  assert.equal(r.veredito, 'piorou'); assert.match(r.motivo, /passava sem a migration/)
})
test('timeout só na migration: base respondeu, migration estourou o tempo = piorou, com as tentativas no motivo', () => {
  const t = { status: 500, resposta: { code: '57014', message: 'canceling statement due to statement timeout' } }
  const r = compararComBase(reg(), reg({ ...t, diag: quebrou('status'), tentativas: MAX_TENTATIVAS }))
  assert.equal(r.veredito, 'piorou'); assert.match(r.motivo, /tempo esgotado em 3 tentativa/)
})
test('timeout igual nos dois lados (mesmo depois de repetir) = já existente', () => {
  const t = { status: 500, resposta: { code: '57014', message: 'canceling statement due to statement timeout' }, diag: quebrou('status') }
  const r = compararComBase(reg({ ...t, tentativas: 3 }), reg({ ...t, tentativas: 3 }))
  assert.equal(r.veredito, 'ja_existente'); assert.match(r.motivo, /tempo esgotado igual/)
})
test('timeout só na base (migration respondeu normal) não reprova', () => {
  const r = compararComBase(reg({ status: 500, resposta: { code: '57014', message: 'x' }, diag: quebrou('status'), tentativas: 3 }), reg())
  assert.equal(r.veredito, 'ok')
})
test('falha diferente: já falhava na base, mas com outro status, código ou forma = piorou', () => {
  const d = quebrou()
  const base = reg({ status: 200, resposta: { order: { tables: null } }, diag: d })
  assert.equal(compararComBase(base, reg({ status: 400, resposta: { order: { tables: null } }, diag: d })).veredito, 'piorou') // status
  assert.equal(compararComBase(base, reg({ status: 200, resposta: { order: { tables: 'x' } }, diag: d })).veredito, 'piorou') // forma
  assert.equal(compararComBase(reg({ status: 400, resposta: { code: 'A', message: 'm' }, diag: d }), reg({ status: 400, resposta: { code: 'B', message: 'm' }, diag: d })).veredito, 'piorou') // código
  assert.equal(compararComBase(base, reg({ diag: quebrou('recusa_nova') })).veredito, 'piorou') // categoria
})
test('sem registro da chamada na base: nunca vira "já existente"', () => {
  assert.equal(compararComBase(undefined, reg({ diag: quebrou() })).veredito, 'piorou')
  assert.equal(compararComBase(undefined, reg()).veredito, 'ok')
})
test('a base nunca relaxa a forma: forma diferente da gravada continua "quebrou" no registro, só deixa de reprovar se for idêntica à da base', () => {
  const a = reg({ resposta: { order: { tables: null } }, diag: quebrou() }); const b = reg({ resposta: { order: { tables: { id: 'a' } } }, diag: quebrou() })
  assert.equal(a.quebrou, true); assert.notEqual(a.formaJson, b.formaJson)
  assert.equal(compararComBase(a, b).veredito, 'piorou')
})
test('ehTimeout: 57014, 504, 408, erro de rede e 500 com "timeout"; resposta normal e erro de regra não', () => {
  assert.equal(ehTimeout(500, { code: '57014', message: 'x' }), true)
  assert.equal(ehTimeout(504, null), true); assert.equal(ehTimeout(408, null), true)
  assert.equal(ehTimeout(0, { code: 'rede', message: 'fetch failed' }), true)
  assert.equal(ehTimeout(500, { message: 'canceling statement due to statement timeout' }), true)
  assert.equal(ehTimeout(200, { success: true }), false)
  assert.equal(ehTimeout(404, { code: 'PGRST202', message: 'Could not find the function' }), false)
  assert.equal(ehTimeout(400, { code: '42501', message: 'permission denied' }), false)
})
test('volta compara com a base de sessão nova; a chave separa versão, roteiro, modo e chamada', () => {
  assert.equal(modoDaBase('volta'), 'nova'); assert.equal(modoDaBase('antiga'), 'antiga'); assert.equal(modoDaBase('app_antigo'), 'app_antigo')
  const v = { plataforma: 'windows' as const, versao: '1.2.121', lojas: [] }
  assert.notEqual(chaveDaChamada(v, 'a', 'nova', 1), chaveDaChamada(v, 'a', 'antiga', 1))
})
test('relatório: PASSOU com base comparada lista os já existentes com contagem e não usa a palavra de reprovação', () => {
  const v = { plataforma: 'windows' as const, versao: '1.2.121', lojas: [] }
  const ja: JaExistente[] = [1, 2, 3].map((i) => ({ versao: v, roteiro: 'r', i, nome: 'rpc:fetch_kitchen_orders_secure', modo: 'nova', categoria: 'formato', detalhe: 'order.tables null|objeto' }))
  const r = montarRelatorio([], { migration: '213_x.sql', versoes: [v], chamadas: 10, comSessaoAntiga: 0, melhoras: 0, voltaTestada: true, jaExistentes: ja, baseComparada: true, timeoutsRepetidos: 2 })
  assert.equal(r.passou, true); assert.match(r.texto, /PASSOU/); assert.doesNotMatch(r.texto, /REPROVOU/)
  assert.match(r.texto, /Já existentes sem a migration \(não reprovam; 3 no total em 1 chamada/); assert.match(r.texto, /fetch_kitchen_orders_secure.*: 3x/)
  assert.match(r.texto, /Base comparada/); assert.match(r.texto, /2 chamada\(s\) deram tempo esgotado/)
})
test('relatório: com achado de piora continua REPROVOU, mesmo com já existentes', () => {
  const v = { plataforma: 'windows' as const, versao: '1.2.121', lojas: ['Joy'] }
  const r = montarRelatorio([{ versao: v, roteiro: 'r', i: 9, nome: 'rpc:toggle_service_fee_secure', modo: 'nova', categoria: 'recusa_nova', detalhe: 'x' }], { migration: '198_x.sql', versoes: [v], chamadas: 10, comSessaoAntiga: 0, melhoras: 0, voltaTestada: false, jaExistentes: [], baseComparada: true })
  assert.equal(r.passou, false); assert.match(r.texto, /REPROVOU/)
})

test('mesma status/código mas mensagem de erro diferente = piorou (success:false do app)', () => {
  const d = quebrou('status')
  const a = reg({ status: 200, resposta: { success: false, error: 'mesa fechada' }, diag: d })
  const b = reg({ status: 200, resposta: { success: false, error: 'sem permissão no caixa' }, diag: d })
  assert.equal(compararComBase(a, b).veredito, 'piorou')
  const c = reg({ status: 200, resposta: { success: false, error: 'mesa fechada' }, diag: d })
  assert.equal(compararComBase(a, c).veredito, 'ja_existente')
})
test('ids e números na mensagem não contam como diferença', () => {
  const d = quebrou('status')
  const a = reg({ status: 400, resposta: { message: 'pedido 12 da mesa 4 não existe' }, diag: d })
  const b = reg({ status: 400, resposta: { message: 'pedido 98 da mesa 7 não existe' }, diag: d })
  assert.equal(compararComBase(a, b).veredito, 'ja_existente')
})
test('função sumida ou sem grant nunca é já existente, nem se a base também falha', () => {
  for (const c of ['funcao_sumida', 'sem_grant'] as const) {
    const x = reg({ status: 404, resposta: { code: 'PGRST202', message: 'x' }, diag: quebrou(c) })
    assert.equal(compararComBase(x, x).veredito, 'piorou')
  }
})
