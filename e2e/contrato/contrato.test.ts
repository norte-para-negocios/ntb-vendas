// Seams (pontos de teste): forma(), mascarar(), construirRoteiro() e comparar(). Tudo puro, sem rede.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { limparDisp, forma, hashValor, construirRoteiro, comparar, resolverArgs, difForma, type Captura } from './contrato.ts'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const API = 'http://127.0.0.1:54431'
const cap = (o: Partial<Captura>): Captura => ({ seq: 0, metodo: 'POST', url: `${API}/rest/v1/rpc/x`, corpo: null, auth: 'anon', status: 200, resposta: null, ...o })

test('forma: guarda tipos e chaves, não valores; vazio casa com qualquer lista', () => {
  assert.deepEqual(forma({ a: 1, b: 'x', c: [{ id: U1, n: null }, { id: U2, n: 3 }], d: [] }),
    { a: 'number', b: 'string', c: [{ id: 'uuid', n: 'null|number' }], d: [] })
  assert.deepEqual(forma([{ a: 1 }, { b: 2 }]), [{ 'a?': 'number', 'b?': 'number' }])
  assert.deepEqual(forma('2026-12-01T10:00:00Z'), 'data')
})

test('construirRoteiro: nada de senha, token, CPF ou e-mail fica gravado', () => {
  const r = construirRoteiro([
    cap({ seq: 1, url: `${API}/rest/v1/rpc/login`, corpo: { p_email: 'garcom.zz@ntb-teste.local', p_senha: 'SegredoXyz123' }, resposta: { token: 'tok_abcdefghijklmnopqrstuvwxyz', user: { cpf: '123.456.789-09' } } }),
    cap({ seq: 2, url: `${API}/rest/v1/rpc/pedido`, corpo: { p_token: 'tok_abcdefghijklmnopqrstuvwxyz', p_cliente_cpf: '12345678909', p_nome: 'Maria' }, resposta: { success: true } }),
  ], { segredos: { 'SegredoXyz123': 'senha:garcom.zz', 'garcom.zz@ntb-teste.local': 'login:garcom.zz' } })
  const txt = JSON.stringify(r)
  for (const proibido of ['SegredoXyz123', 'tok_abcdefghijklmnopqrstuvwxyz', '123.456.789-09', '12345678909', 'garcom.zz@ntb-teste.local']) assert.ok(!txt.includes(proibido), proibido)
  assert.deepEqual(r.chamadas[0].args.p_senha, { $segredo: 'senha:garcom.zz' })
  assert.equal(r.chamadas[1].sessao, true)
  assert.equal(r.chamadas[0].sessao, false)
})

test('construirRoteiro: valor que veio de uma resposta vira referência à chamada de origem', () => {
  const r = construirRoteiro([
    cap({ seq: 1, corpo: {}, resposta: { order_id: U1 } }),
    cap({ seq: 2, url: `${API}/rest/v1/rpc/fechar`, corpo: { p_order: U1, p_x: U2 }, resposta: { success: true } }),
  ], { segredos: {} })
  assert.deepEqual(r.chamadas[1].args.p_order, { $de: { chamada: 0, caminho: 'order_id' }, padrao: U1 })
  assert.equal(r.chamadas[1].args.p_x, U2)
  assert.deepEqual(resolverArgs(r.chamadas[1].args, [{ order_id: 'novo-id' }], {}), { p_order: 'novo-id', p_x: U2 })
})

test('construirRoteiro: id do servidor continua referência a cada uso, não só no primeiro; id do cliente fica literal', () => {
  const r = construirRoteiro([
    cap({ seq: 1, corpo: {}, resposta: { order_id: U1 } }),
    cap({ seq: 2, corpo: { p_order: U1, p_cliente: U2 }, resposta: { ok: 1 } }),
    cap({ seq: 3, corpo: { p_order: U1, p_cliente: U2 }, resposta: { ok: 2 } }),
  ], { segredos: {} })
  assert.deepEqual(r.chamadas[2].args.p_order, { $de: { chamada: 0, caminho: 'order_id' }, padrao: U1 })
  assert.equal(r.chamadas[2].args.p_cliente, U2)
})

test('construirRoteiro: chamada repetida igual em seguida (polling) vira uma só com "vezes"', () => {
  const g = { metodo: 'GET', url: `${API}/rest/v1/orders?select=*&store_id=eq.${U1}`, resposta: [{ id: U2 }] }
  const r = construirRoteiro([cap({ seq: 1, ...g }), cap({ seq: 2, ...g }), cap({ seq: 3, ...g })], { segredos: {} })
  assert.equal(r.chamadas.length, 1)
  assert.equal(r.chamadas[0].vezes, 3)
  assert.equal(r.chamadas[0].tipo, 'tabela')
  assert.equal(r.chamadas[0].nome, 'orders')
})

test('construirRoteiro: classifica rpc, tabela e api; /api não é repetida no banco', () => {
  const r = construirRoteiro([
    cap({ seq: 1, url: `${API}/rest/v1/rpc/abc`, corpo: {} }),
    cap({ seq: 2, metodo: 'GET', url: `${API}/rest/v1/products?select=id` }),
    cap({ seq: 3, url: 'http://127.0.0.1:3108/api/integracao/ordem-producao', corpo: { orderId: U1 } }),
  ], { segredos: {} })
  assert.deepEqual(r.chamadas.map((c) => [c.tipo, c.nome, c.repetir]), [['rpc', 'abc', true], ['tabela', 'products', true], ['api', '/api/integracao/ordem-producao', false]])
})

test('construirRoteiro: o ping HEAD /rest/v1/ (teste de internet do app) não é tabela nem é repetido', () => {
  const r = construirRoteiro([cap({ seq: 1, metodo: 'HEAD', url: `${API}/rest/v1/` })], { segredos: {} })
  assert.deepEqual([r.chamadas[0].tipo, r.chamadas[0].nome, r.chamadas[0].repetir], ['outro', 'ping-api', false])
})

test('hash: token e prova da resposta não entram (muda a cada login)', () => {
  assert.equal(hashValor({ token: 'aaaaaaaaaaaaaaaaaaaa', ok: true }), hashValor({ token: 'bbbbbbbbbbbbbbbbbbbb', ok: true }))
})

test('limparDisp: tira o domínio do e-mail do nome do aparelho', () => {
  assert.equal(limparDisp('garcom.zz@ntb-teste.local-pc'), 'garcom.zz')
})

test('comparar: null não prova tipo (casa com qualquer um); chave a mais não derruba app antigo, chave que sumiu derruba', () => {
  const r = construirRoteiro([cap({ seq: 1, resposta: { a: null, b: 'x', c: 1 } })], { segredos: {} })
  const c = r.chamadas[0]
  assert.deepEqual(comparar(c, { status: 200, resposta: { a: 'texto', b: null, c: 2 } }), [])
  assert.deepEqual(comparar(c, { status: 200, resposta: { a: null, b: 'x', c: 1, nova: true } }), [])
  assert.match(comparar(c, { status: 200, resposta: { a: null, b: 'x', c: 1, nova: true } }, { chavesNovas: true })[0], /chave nova/)
  assert.match(comparar(c, { status: 200, resposta: { a: null, b: 'x' } })[0], /c: sumiu/)
  assert.match(comparar(c, { status: 200, resposta: { a: null, b: 5, c: 1 } })[0], /b: era string, veio number/)
})

test('comparar: igual passa; status ou formato diferente reprova e diz qual chamada', () => {
  const r = construirRoteiro([cap({ seq: 1, resposta: { success: true, id: U1 } })], { segredos: {} })
  const c = r.chamadas[0]
  assert.deepEqual(comparar(c, { status: 200, resposta: { success: false, id: U2 } }), [])
  assert.match(comparar(c, { status: 404, resposta: { code: 'PGRST202' } })[0], /status 200 -> 404/)
  assert.match(comparar(c, { status: 200, resposta: { success: true } }).join(' '), /forma/)
})

test('gravador: anota rpc e tabela de um contexto de navegador, com papel do JWT e sem guardar a senha', async () => {
  const { Gravador } = await import('./gravador.ts')
  const ouvintes: Record<string, (x: any) => void> = {}
  const ctx = { on: (ev: string, f: (x: any) => void) => { ouvintes[ev] = f } }
  const jwt = `x.${Buffer.from(JSON.stringify({ role: 'anon' })).toString('base64url')}.y`
  const req = (url: string, post: string | null) => ({ url: () => url, method: () => (post ? 'POST' : 'GET'), postData: () => post, headers: () => ({ authorization: `Bearer ${jwt}`, prefer: 'return=minimal' }), failure: () => null })
  const g = new Gravador({ 'SegredoXyz123': 'senha:garcom.zz' })
  g.anexar(ctx, 'garcom')
  const r1 = req(`${API}/rest/v1/rpc/login`, JSON.stringify({ p_senha: 'SegredoXyz123' }))
  const r2 = req(`${API}/rest/v1/products?select=id`, null)
  ouvintes.request(r1); ouvintes.request(r2)
  await ouvintes.response({ request: () => r1, status: () => 200, text: async () => JSON.stringify({ ok: true }) })
  await ouvintes.response({ request: () => r2, status: () => 200, text: async () => '[]' })
  ouvintes.request(req('https://exemplo.com/x', null)) // fora das origens locais: ignorada
  const ch = g.roteiro().chamadas
  assert.deepEqual(ch.map((c) => [c.tipo, c.nome, c.auth, c.disp]), [['rpc', 'login', 'anon', 'garcom'], ['tabela', 'products', 'anon', 'garcom']])
  assert.ok(!JSON.stringify(ch).includes('SegredoXyz123'))
})

test('difForma: objeto que virou null (ou o contrário) diz os dois lados em poucas palavras, sem cortar o "veio"', () => {
  const objeto = { area: 'null', created_at: 'data', id: 'uuid', number: 'number', status: 'string', store_id: 'uuid', pin: 'string', pin_attempts: 'number' }
  const d = difForma({ order: { tables: objeto } }, { order: { tables: 'null|objeto' } })
  assert.equal(d.length, 1)
  assert.match(d[0], /order\.tables: era um objeto \(8 campos: area, created_at, id/)
  assert.match(d[0], /veio "null\|objeto"/)
  assert.ok(d[0].length < 200, d[0])
  assert.match(difForma({ a: 'string' }, { a: { x: 'string' } })[0], /era "string", veio um objeto \(1 campo: x\)/)
})
