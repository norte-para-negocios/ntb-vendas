// Robô de PERMISSÕES e CANCELAMENTO do Norte Vendas (ticket 17). Confere, nas lojas ODARA, ZZ e Sertão, a matriz cargo x ação
// (garçom, caixa com e sem "trocas", gerente, dono, modo Aberto) de DOIS jeitos: pela TELA (botões e cadeados) e por RPC DIRETA com a chave anônima,
// como um curioso no console do navegador. Também prova o cancelamento com senha (errada, vazia, de outra loja, sem permissão, 10 erros = trava de 1 min),
// a auditoria (quem autorizou e quem pediu), o valor que sai da conta (confere com o gabarito do ticket 16) e as RPCs antigas abertas à anônima.
// GRAVA na cópia local (e só nela): recusa rodar sem a trava do ticket 14. NÃO corrige nada: cada furo vira falha para o ticket 25.
// Uso: npm run robo:permissoes   (saída em .local-data/robo/<rodada>/). ROBO_LOJA=zz|odara|sertao filtra; ROBO_FASE=rpc|tela filtra (depuração).
// Ao final: scripts/local/local.sh resetar e comparar `local.sh foto` antes e depois.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { chromium, type Page } from 'playwright'
// @ts-ignore .mjs do portão de deploy, reaproveitado
import { Dispositivo, sleep } from '../../scripts/e2e/lib/dispositivo.mjs'
import { verificarTravaLocal, protegerNavegador } from './trava.ts'
import { lerEnvLocal, valorEnv, ORIGEM_API_LOCAL } from './base.ts'
import { TAMANHOS } from './visitas.ts'
import { formatarListaFalhas, ordenarFalhas, type Falha, type TipoFalha } from './relatorio.ts'
import * as G from './conta-gabarito.ts'
import * as D from './conta-dados.ts'
import * as P from './permissoes.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
function sair(msg: string, codigo = 2): never { console.error(`ROBÔ RECUSOU RODAR: ${msg}`); process.exit(codigo) }

// ---- 1) Trava do ticket 14 ----
const trava = verificarTravaLocal(RAIZ)
if (!trava.ok) sair(trava.motivo)
const ORIGEM = trava.origem

// ---- 2) Logins de teste (lidos aqui dentro, nunca impressos) ----
type Login = { ident: string; senha: string; tipo: string; slug: string; cargo: string }
const logins: Login[] = []
for (const l of fs.readFileSync(path.join(RAIZ, '.local-data', 'logins.txt'), 'utf8').split('\n')) {
  const m = l.match(/^(\S+)\s+(\S+)\s+tipo=(\w+)\s+loja=(\S+)\s+cargo=(\w+)/)
  if (m) logins.push({ ident: m[1], senha: m[2], tipo: m[3], slug: m[4], cargo: m[5] })
}
const ANON = valorEnv(lerEnvLocal(RAIZ) ?? '', 'NEXT_PUBLIC_SUPABASE_ANON_KEY') ?? sair('.env.local sem NEXT_PUBLIC_SUPABASE_ANON_KEY')
const LOJAS: Record<string, { slug: string; rotulo: string }> = {
  odara: { slug: 'odara-beach', rotulo: 'ODARA' },
  zz: { slug: 'zz-norte-erp-lab-nao-e-cliente', rotulo: 'ZZ' },
  sertao: { slug: 'sertao-vai-virar-mar', rotulo: 'Sertão' },
}
const lojasAlvo = (process.env.ROBO_LOJA ? process.env.ROBO_LOJA.split(',') : Object.keys(LOJAS)).map((k) => LOJAS[k] ?? sair(`loja desconhecida: ${k}`))
const FASE = process.env.ROBO_FASE ?? 'rpc,tela'
const ID_RODADA = process.env.ROBO_RODADA ?? new Date().toISOString().replace(/[:.]/g, '-')
const SAIDA = path.join(RAIZ, '.local-data', 'robo', ID_RODADA)
fs.mkdirSync(path.join(SAIDA, 'prints'), { recursive: true })
const progresso = (m: string) => { fs.appendFileSync(path.join(SAIDA, 'progresso.log'), `${new Date().toISOString().slice(11, 19)} ${m}\n`); console.log(m) }
const brl = (c: number) => `R$ ${G.brl(c)}`

// ---- 3) Registro: observações da matriz, passos e falhas ----
type Canal = 'RPC' | 'tela'
export type Obs = { loja: string; cargo: string; acao: string; canal: Canal; esperado: string; observado: string; ok: boolean; nota?: string }
const obs: Obs[] = []
const passos: { loja: string; passo: string; esperado: string; mostrado: string; ok: boolean }[] = []
const falhas: Falha[] = []
const infos: string[] = []

/** Compara esperado x observado de um passo. `tipoSeDiferente` decide a gravidade: furo-de-acesso (1) quando o app deixou o que devia barrar. */
function conferir(loja: string, cargo: string, tela: string, passo: string, esperado: string, observado: string, tipo: TipoFalha = 'permissao-divergente', tamanho = '-') {
  const ok = esperado === observado
  passos.push({ loja, passo: `${cargo}: ${passo}`, esperado, mostrado: observado, ok })
  if (!ok) {
    falhas.push({ tipo, gravidade: tipo === 'furo-de-acesso' || tipo === 'conta-divergente' ? 1 : 2, loja, cargo, tamanho, tela, passo, esperado, mostrado: observado, print: '' })
    progresso(`  DIVERGÊNCIA [${loja}] ${cargo} ${passo}: esperado ${esperado} | mostrado ${observado}`)
  }
  return ok
}
/** Célula da matriz: esperado sim/não x observado sim/não. Barrado a mais = divergência (2); deixou passar a mais = furo de acesso (1). */
function celula(loja: string, cargo: string, acao: string, canal: Canal, esperado: boolean, observado: boolean, tela: string, passo: string, nota?: string) {
  const e = P.estadoDoCargo(esperado), o = P.estadoDoCargo(observado)
  obs.push({ loja, cargo, acao, canal, esperado: e, observado: o, ok: e === o, nota })
  conferir(loja, cargo, tela, passo, e, o, !esperado && observado ? 'furo-de-acesso' : 'permissao-divergente')
}

// ---- 4) RPC direta com a chave anônima (só a cópia local, 127.0.0.1:54431) ----
async function rpc(nome: string, corpo: unknown) {
  const r = await fetch(`${ORIGEM_API_LOCAL}/rest/v1/rpc/${nome}`, { method: 'POST', headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })
  const txt = await r.text()
  let corpoJson: any = null
  try { corpoJson = txt ? JSON.parse(txt) : null } catch { corpoJson = txt }
  return { status: r.status, corpo: corpoJson, ok: r.status < 300 }
}
async function rest(metodo: string, caminho: string, corpo?: unknown) {
  const r = await fetch(`${ORIGEM_API_LOCAL}/rest/v1/${caminho}`, { method: metodo, headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: corpo === undefined ? undefined : JSON.stringify(corpo) })
  const txt = await r.text()
  let j: any = null
  try { j = txt ? JSON.parse(txt) : null } catch { j = txt }
  return { status: r.status, corpo: j }
}
/** O servidor aceitou? (sem erro HTTP e sem success:false) */
const aceitou = (r: { ok: boolean; corpo: any }) => r.ok && !(r.corpo && typeof r.corpo === 'object' && r.corpo.success === false)

const md5Uuid = (s: string) => { const h = crypto.createHash('md5').update(s).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}` }
const UUID_ABERTO = '00000000-0000-0000-0000-000000000000'
const senhaAleatoria = () => crypto.randomBytes(9).toString('base64url')

// ---- 5) Pessoas de teste por loja ----
type Cargo = 'garcom' | 'caixa-puro' | 'caixa' | 'gerente' | 'dono'
type Pes = { cargo: Cargo; rotulo: string; nome: string; id: string; email: string; senha: string; pessoa: P.Pessoa; token: string | null }
const ORDEM: Cargo[] = ['garcom', 'caixa-puro', 'caixa', 'gerente', 'dono']
const ROTULO: Record<Cargo, string> = { garcom: 'garçom', 'caixa-puro': 'caixa (sem trocas)', caixa: 'caixa (com trocas)', gerente: 'gerente', dono: 'dono' }
const CURTO: Record<string, string> = { 'odara-beach': 'odara', 'sertao-vai-virar-mar': 'sertao', 'zz-norte-erp-lab-nao-e-cliente': 'zz' }
const ROLE_DE: Record<Cargo, string> = { garcom: 'waiter', 'caixa-puro': 'cashier', caixa: 'cashier', gerente: 'manager', dono: 'owner' }

async function loginRpc(email: string, senha: string, lojaId: string) {
  const r = await rpc('authenticate_store_user_secure', { p_email: email, p_password: senha, p_store_id: lojaId })
  const u = r.corpo?.user
  return u ? { id: u.id as string, nome: u.name as string, role: u.role as string, perm: (u.permissions ?? {}) as Record<string, any>, token: (r.corpo?.token ?? null) as string | null } : null
}

/** Fixtures (declarado): 2 pessoas só da cópia, criadas por SQL na loja: caixa SEM "trocas" (o padrão real de um caixa) e um garçom-alvo para as provas de promoção/troca de senha. */
async function criarFixtures(lojaId: string, curto: string) {
  const w = await D.conectar(RAIZ, true)
  try {
    const caixaPuro = { email: `robo17-caixa-puro.${curto}@ntb-teste.local`, senha: senhaAleatoria() }
    const alvo = { email: `robo17-alvo.${curto}@ntb-teste.local`, senha: senhaAleatoria() }
    await w.query(`delete from public.store_users where email like 'robo17-%.${curto}@ntb-teste.local'`)
    await w.query(`insert into public.store_users (store_id, name, email, password, role, must_change_password, permissions) values
      ($1, 'Teste caixa puro', $2, $3, 'cashier', false, '{"caixa":true,"tables":true,"counter":true,"trocas":false,"supervisiona_caixa":false,"menu":false,"admin":false}'::jsonb),
      ($1, 'Teste alvo', $4, $5, 'waiter', false, '{"tables":true,"trocas":false}'::jsonb)`, [lojaId, caixaPuro.email, caixaPuro.senha, alvo.email, alvo.senha])
    // a ZZ só tem 20 mesas e a rodada usa ~100: completa até 130 mesas livres com mesas de teste (número a partir de 700), só na cópia (o resetar as apaga)
    const livres = Number((await w.query(`select count(*) c from public.tables where store_id = $1 and status = 'available' and not standby and number >= 100`, [lojaId])).rows[0].c)
    if (livres < 130) await w.query(`insert into public.tables (store_id, number) select $1, m.n + g from (select greatest(coalesce(max(number), 0), 699) n from public.tables where store_id = $1) m, generate_series(1, $2::int) g`, [lojaId, 130 - livres])
    return { caixaPuro, alvo }
  } finally { await w.end() }
}
async function limparFixtures(curto: string) {
  const w = await D.conectar(RAIZ, true)
  try { await w.query(`delete from public.store_users where email like 'robo17-%.${curto}@ntb-teste.local'`) } finally { await w.end() }
}

// ---- 6) Fabricação de mesas com itens (pelo RPC público que o próprio app usa) ----
type Item = { id: string; productId: string; quantidade: number; precoCent: number; status: string; nome: string }
class Fabrica {
  private mesas: { id: string; numero: number }[] = []
  private usadas = 0
  /** Quem lança os pedidos da fábrica (o garçom de teste, com o token do login: o servidor prova quem lança, ticket 29). */
  autor: { nome: string; token: string | null } | null = null
  constructor(private db: D.Banco, private loja: D.LojaTeste, private A: D.ProdutoTeste, private B: D.ProdutoTeste) {}
  async iniciar(n: number, desde: number) { this.mesas = await D.mesasLivres(this.db, this.loja, n, desde) }
  livre() { const m = this.mesas[this.usadas++]; if (!m) throw new Error('acabaram as mesas livres da fábrica'); return m }
  /** Mesa nova com um pedido: 2x A e 1x B (garçom de teste). */
  async comPedido(qtdA = 2, qtdB = 1) {
    const m = this.livre()
    const r = await rpc('create_order_secure', { p_table_id: m.id, p_store_id: this.loja.id, p_order_type: 'table', p_customer_name: null, p_items: [{ product_id: this.A.id, quantity: qtdA, notes: '', option_ids: [] }, { product_id: this.B.id, quantity: qtdB, notes: '', option_ids: [] }], p_added_by_role: 'garcom', p_added_by_name: this.autor?.nome ?? 'Teste garcom', p_token: this.autor?.token ?? null })
    if (!r.ok) throw new Error(`create_order_secure falhou (${r.status}): ${JSON.stringify(r.corpo).slice(0, 160)}`)
    const itens = await this.itens(m.id)
    return { mesa: m, itens, a: itens.find((i) => i.productId === this.A.id)!, b: itens.find((i) => i.productId === this.B.id)! }
  }
  async itens(mesaId: string): Promise<Item[]> {
    return (await this.db.query(
      `select i.id, i.product_id, p.name, i.quantity, i.status, i.price_at_time from public.orders o join public.order_items i on i.order_id = o.id left join public.products p on p.id = i.product_id
        where o.table_id = $1 and o.status not in ('delivered', 'canceled') order by o.created_at, i.created_at, i.status desc`, [mesaId])).rows.map((r: any) => ({ id: r.id, productId: r.product_id, nome: r.name, quantidade: r.quantity, status: r.status, precoCent: G.centavosDeReais(r.price_at_time) }))
  }
  async item(id: string): Promise<Item | null> {
    const r = (await this.db.query(`select i.id, i.product_id, p.name, i.quantity, i.status, i.price_at_time from public.order_items i left join public.products p on p.id = i.product_id where i.id = $1`, [id])).rows[0]
    return r ? { id: r.id, productId: r.product_id, nome: r.name, quantidade: r.quantity, status: r.status, precoCent: G.centavosDeReais(r.price_at_time) } : null
  }
  async mesa(id: string) { return (await this.db.query('select id, number, status from public.tables where id = $1', [id])).rows[0] }
}

/** Total da conta (itens vivos + taxa) pelo GABARITO do ticket 16, a partir do que o robô sabe do catálogo (independe do que o banco guardou). */
function totalGabarito(loja: D.LojaTeste, linhas: { produto: D.ProdutoTeste; qtd: number; cancelado?: boolean }[]) {
  const agora = D.agoraNoFuso(loja.fusoHorario)
  return G.contaDaMesa(linhas.map((l) => D.linhaGab(l.produto, l.qtd, l.cancelado)), { taxa10000: G.taxaDaLoja(loja.taxaConfig), cobraTaxa: loja.cobraTaxa, taxaRetirada: false }, agora)
}
/** Total da conta pelo que o BANCO tem (preço e status gravados), passado pela mesma conta do gabarito. */
async function totalNoBanco(db: D.Banco, loja: D.LojaTeste, mesaId: string) {
  const rs = (await db.query(`select i.quantity, i.price_at_time, i.status from public.orders o join public.order_items i on i.order_id = o.id where o.table_id = $1 and o.status not in ('delivered','canceled')`, [mesaId])).rows
  const linhas = rs.map((i: any) => ({ produto: { precoCent: G.centavosDeReais(i.price_at_time) }, quantidade: i.quantity, cancelado: i.status === 'canceled' }))
  return G.contaDaMesa(linhas, { taxa10000: G.taxaDaLoja(loja.taxaConfig), cobraTaxa: loja.cobraTaxa, taxaRetirada: false }, D.agoraNoFuso(loja.fusoHorario))
}
async function ultimoEvento(db: D.Banco, lojaId: string, tipo: string, depois: Date, limite = 5) {
  return (await db.query(`select id, operator_user_id, operator_name, details from public.cash_shift_audit_events where store_id = $1 and event_type = $2 and created_at >= $3 order by created_at desc limit ${limite}`, [lojaId, tipo, depois])).rows
}

// ================================================================================================================
// FASE RPC (por loja)
// ================================================================================================================
const contexto: Record<string, { pessoas: Pes[]; salva: any; lojaDb: D.LojaTeste; moduloCaixa: boolean; fixt: Awaited<ReturnType<typeof criarFixtures>> }> = {}

type Prep = Awaited<ReturnType<typeof preparar>>
async function preparar(loja: { slug: string; rotulo: string }) {
  const L = loja.rotulo
  const curto = CURTO[loja.slug]
  const db = await D.conectar(RAIZ)
  const lojaDb = await D.lerLoja(db, loja.slug)
  const cfg = (await db.query('select config from public.stores where id = $1', [lojaDb.id])).rows[0].config ?? {}
  const salva = cfg.role_permissions ?? null
  const moduloCaixa = cfg.modules?.caixa === true
  const fixt = await criarFixtures(lojaDb.id, curto)

  const pessoas: Pes[] = []
  const lg = (c: string) => logins.find((x) => x.tipo === 'loja' && x.slug === loja.slug && x.cargo === c)!
  const defs: { cargo: Cargo; email: string; senha: string }[] = [
    { cargo: 'garcom', email: lg('garcom').ident, senha: lg('garcom').senha },
    { cargo: 'caixa-puro', email: fixt.caixaPuro.email, senha: fixt.caixaPuro.senha },
    { cargo: 'caixa', email: lg('caixa').ident, senha: lg('caixa').senha },
    { cargo: 'gerente', email: lg('gerente').ident, senha: lg('gerente').senha },
    { cargo: 'dono', email: lg('dono').ident, senha: lg('dono').senha },
  ]
  for (const d of defs) {
    const u = await loginRpc(d.email, d.senha, lojaDb.id)
    if (!u) throw new Error(`login de teste não entrou: ${L}/${d.cargo}`)
    pessoas.push({ cargo: d.cargo, rotulo: ROTULO[d.cargo], nome: u.nome, id: u.id, email: d.email, senha: d.senha, pessoa: { role: u.role, permissions: u.perm }, token: u.token })
  }
  contexto[loja.slug] = { pessoas, salva, lojaDb, moduloCaixa, fixt }
  infos.push(`${L}: matriz salva da loja = ${salva ? JSON.stringify(salva) : '(nenhuma: padrões)'}; módulo Caixa ${moduloCaixa ? 'ligado' : 'desligado'}; pedido_pede_senha=${cfg.pedido_pede_senha === true}; cancel_free_minutes=${cfg.cancel_free_minutes ?? 0}`)
  const ehZZ = loja.slug.startsWith('zz-')
  const A = ehZZ ? await D.produtoPorNome(db, lojaDb, '[SEMENTE] Prato do dia') : await D.produtoSimples(db, lojaDb, 'kitchen', 4)
  const B = ehZZ ? await D.produtoPorNome(db, lojaDb, '[SEMENTE] Cerveja long neck') : await D.produtoSimples(db, lojaDb, 'bar', 4)
  const fab = new Fabrica(db, lojaDb, A, B)
  const garcomDeTeste = pessoas.find((x) => x.cargo === 'garcom')
  if (garcomDeTeste) fab.autor = { nome: garcomDeTeste.nome, token: garcomDeTeste.token }
  return { L, curto, db, lojaDb, cfg, salva, moduloCaixa, fixt, pessoas, A, B, fab }
}

async function faseRpc(loja: { slug: string; rotulo: string }, outrasSenhas: { gerente: string }) {
  const { L, db, lojaDb, cfg, salva, moduloCaixa, pessoas, A, B, fab } = await preparar(loja)
  void B
  await fab.iniciar(110, 100)
  const por = (c: Cargo) => pessoas.find((p) => p.cargo === c)!
  const gar = por('garcom'), ger = por('gerente')
  const REASON = 'teste do robô'
  const tally: Record<string, number> = {}
  const v3 = async (itens0: unknown[], senha: string, acao = 'cancelar_item', solicitante: string | null = gar.nome) => {
    // solicitante nulo = o Aberto (o app manda p_modo_aberto: true nesse caso, migration 211)
    const r = await rpc('cancelar_itens_v3', { p_itens: itens0.map((i) => (typeof i === 'string' ? { id: i } : i)), p_password: senha, p_reason: REASON, p_action: acao, p_solicitado_por: solicitante, ...(solicitante === null ? { p_modo_aberto: true } : {}) })
    const k = String(r.corpo?.success ? 'ok' : r.corpo?.error ?? `http ${r.status} ${JSON.stringify(r.corpo).slice(0, 80)}`)
    tally[k] = (tally[k] ?? 0) + 1
    return r
  }
  const comecou = new Date(Date.now() - 2000)

  // ---- (a) operator_can_secure direto, por cargo e ação ----
  for (const acao of ['cancelar_item', 'cancelar_pedido', 'trocar_mesa', 'mover_item'] as const) {
    for (const p of pessoas) {
      const r = await rpc('operator_can_secure', { p_store_id: lojaDb.id, p_user_id: p.id, p_action: acao })
      conferir(L, p.rotulo, 'RPC operator_can_secure', `operator_can_secure(${acao})`, P.estadoDoCargo(P.podeAutorizar(p.pessoa, salva, acao)), P.estadoDoCargo(r.corpo === true))
    }
    const ra = await rpc('operator_can_secure', { p_store_id: lojaDb.id, p_user_id: UUID_ABERTO, p_action: acao })
    conferir(L, 'Aberto', 'RPC operator_can_secure', `operator_can_secure(${acao})`, 'não', P.estadoDoCargo(ra.corpo === true))
    const rn = await rpc('operator_can_secure', { p_store_id: lojaDb.id, p_user_id: null, p_action: acao })
    conferir(L, 'sem operador', 'RPC operator_can_secure', `operator_can_secure(${acao}) sem uuid`, 'não', P.estadoDoCargo(rn.corpo === true))
  }

  // ---- (b) ações de verdade, por cargo ----
  for (const p of pessoas) {
    // cancelar item (v3, com a senha DA PRÓPRIA pessoa como autorizadora) e parte de item
    {
      const { itens, a } = await fab.comPedido(2, 1)
      const esp = P.podeAutorizar(p.pessoa, salva, 'cancelar_item')
      const r = await v3([{ id: a.id, qtd: 1 }], p.senha, 'cancelar_item', gar.nome)
      const depois = await fab.itens(itens[0] ? (await db.query('select o.table_id from public.order_items i join public.orders o on o.id = i.order_id where i.id = $1', [a.id])).rows[0].table_id : '')
      const vivos = depois.filter((i) => i.productId === A.id && i.status !== 'canceled').reduce((s, i) => s + i.quantidade, 0)
      const cancelados = depois.filter((i) => i.productId === A.id && i.status === 'canceled').reduce((s, i) => s + i.quantidade, 0)
      celula(L, p.rotulo, 'cancelar parte de item', 'RPC', esp, aceitou(r), 'RPC cancelar_itens_v3', 'cancelar 1 de 2 unidades com a própria senha')
      conferir(L, p.rotulo, 'RPC cancelar_itens_v3', 'cancelar parte: a conta só muda se foi autorizado', esp ? '1 viva(s), 1 cancelada(s)' : '2 viva(s), 0 cancelada(s)', `${vivos} viva(s), ${cancelados} cancelada(s)`, 'conta-divergente')
    }
    {
      const { mesa, a } = await fab.comPedido(1, 1)
      const esp = P.podeAutorizar(p.pessoa, salva, 'cancelar_item')
      const r = await v3([a.id], p.senha, 'cancelar_item', gar.nome)
      const it = await fab.item(a.id)
      celula(L, p.rotulo, 'cancelar item', 'RPC', esp, aceitou(r), 'RPC cancelar_itens_v3', 'cancelar item inteiro com a própria senha')
      conferir(L, p.rotulo, 'RPC cancelar_itens_v3', 'cancelar item: status do item no banco', esp ? 'canceled' : 'pending', it?.status ?? 'sumiu', 'conta-divergente')
      // KDS usa a MESMA função (StoreModule: confirmarCancelarNoKds -> cancelarItensComSenha): a célula do KDS repete o resultado da RPC
      celula(L, p.rotulo, 'cancelar no KDS', 'RPC', esp, aceitou(r), 'RPC cancelar_itens_v3 (a mesma do KDS)', 'cancelar item vindo do KDS = mesma RPC')
      void mesa
    }
    {
      const { itens, mesa } = await fab.comPedido(1, 2)
      const esp = P.podeAutorizar(p.pessoa, salva, 'cancelar_pedido')
      const r = await v3(itens.map((i) => i.id), p.senha, 'cancelar_pedido', gar.nome)
      const depois = await fab.itens(mesa.id)
      celula(L, p.rotulo, 'cancelar pedido', 'RPC', esp, aceitou(r), 'RPC cancelar_itens_v3', 'cancelar pedido inteiro com a própria senha')
      conferir(L, p.rotulo, 'RPC cancelar_itens_v3', 'cancelar pedido: itens vivos que sobraram', esp ? '0' : String(itens.length), String(depois.filter((i) => i.status !== 'canceled').length), 'conta-divergente')
    }
    // caminho antigo do app (v2, por uuid do operador)
    {
      const { a } = await fab.comPedido(1, 1)
      const esp = P.podeAutorizar(p.pessoa, salva, 'cancelar_item')
      const r = await rpc('cancel_order_item_v2', { p_item_id: a.id, p_operator_user_id: p.id, p_operator_name: p.nome, p_reason: REASON, p_action: 'cancelar_item', p_token: p.token })
      conferir(L, p.rotulo, 'RPC cancel_order_item_v2', 'cancelar item pelo uuid do operador', P.estadoDoCargo(esp), P.estadoDoCargo(aceitou(r)), !esp && aceitou(r) ? 'furo-de-acesso' : 'permissao-divergente')
    }
    // trocar mesa
    {
      const { mesa } = await fab.comPedido(1, 1)
      const destino = fab.livre()
      const esp = P.podeAutorizar(p.pessoa, salva, 'trocar_mesa')
      const r = await rpc('move_table_v2', { p_source_table_id: mesa.id, p_target_table_id: destino.id, p_operator_user_id: p.id, p_token: p.token })
      const ocupado = (await fab.mesa(destino.id)).status === 'occupied'
      celula(L, p.rotulo, 'trocar mesa', 'RPC', esp, aceitou(r), 'RPC move_table_v2', 'trocar a mesa inteira pelo uuid do operador')
      conferir(L, p.rotulo, 'RPC move_table_v2', 'trocar mesa: mesa de destino ocupada só se autorizado', esp ? 'occupied' : 'available', ocupado ? 'occupied' : 'available', 'conta-divergente')
    }
    // mover item
    {
      const { mesa, a } = await fab.comPedido(1, 1)
      const destino = fab.livre()
      const esp = P.podeAutorizar(p.pessoa, salva, 'mover_item')
      const r = await rpc('transfer_items_v2', { p_store_id: lojaDb.id, p_item_ids: [a.id], p_target_table_id: destino.id, p_operator_user_id: p.id, p_operator_name: p.nome, p_from_table_id: mesa.id })
      const noDestino = (await fab.itens(destino.id)).some((i) => i.id === a.id)
      celula(L, p.rotulo, 'mover item', 'RPC', esp, aceitou(r), 'RPC transfer_items_v2', 'mover um item para outra mesa pelo uuid do operador')
      conferir(L, p.rotulo, 'RPC transfer_items_v2', 'mover item: o item só muda de mesa se autorizado', esp ? 'mudou' : 'ficou', noDestino ? 'mudou' : 'ficou', 'conta-divergente')
    }
    // abrir e fechar caixa (turno): a chave `caixa` é a regra da tela (aba Caixa); o servidor não confere ninguém
    {
      const esp = P.abaLiberada(p.pessoa, 'caixa')
      const r = await rpc('open_cash_shift_secure', { p_store_id: lojaDb.id, p_operator_user_id: p.id, p_opening_float: 50, p_notes: 'teste do robô', p_token: p.token })
      celula(L, p.rotulo, 'abrir caixa', 'RPC', esp, aceitou(r), 'RPC open_cash_shift_secure', 'abrir turno de caixa em nome da pessoa')
      if (aceitou(r) && r.corpo?.id) {
        const f = await rpc('close_cash_shift_v2', { p_shift_id: r.corpo.id, p_closing_counted_cash: 50, p_closing_cash_breakdown: null, p_max_tolerance: 100, p_aprovacao: null, p_token: p.token })
        celula(L, p.rotulo, 'fechar caixa', 'RPC', esp, aceitou(f), 'RPC close_cash_shift_v2', 'fechar o próprio turno de caixa')
      } else {
        obs.push({ loja: L, cargo: p.rotulo, acao: 'fechar caixa', canal: 'RPC', esperado: P.estadoDoCargo(esp), observado: 'não (não abriu turno)', ok: !esp, nota: 'sem turno para fechar' })
      }
    }
    // cortesia (100% de desconto) pelo fechamento da mesa: a tela só oferece a quem recebe pagamento
    {
      const { mesa } = await fab.comPedido(1, 1)
      const esp = P.podeReceberPagamento(p.pessoa, moduloCaixa)
      const total = (await totalNoBanco(db, lojaDb, mesa.id)).total
      const r = await rpc('close_table_orders_v2', { p_table_id: mesa.id, p_payment_method: 'COURTESY', p_payment_details: { methods: [{ method: 'COURTESY', amount: total / 100 }], total: total / 100 }, p_operator_user_id: p.id, p_token: p.token })
      celula(L, p.rotulo, 'desconto (cortesia)', 'RPC', esp, aceitou(r), 'RPC close_table_orders_v2', 'fechar a conta como COURTESY (desconto de 100%) em nome da pessoa', moduloCaixa ? undefined : 'loja sem módulo Caixa: todos recebem pagamento')
    }
  }

  // ---- (c) modo Aberto: a mesma RPC com o uuid sintético do computador do salão ----
  {
    const { mesa, a } = await fab.comPedido(1, 1)
    const destino = fab.livre()
    const r1 = await rpc('cancel_order_item_v2', { p_item_id: a.id, p_operator_user_id: UUID_ABERTO, p_operator_name: 'Mesas', p_reason: REASON, p_action: 'cancelar_item' })
    celula(L, 'Aberto', 'cancelar item', 'RPC', false, aceitou(r1), 'RPC cancel_order_item_v2', 'uuid do modo Aberto (sem senha)')
    const r2 = await rpc('move_table_v2', { p_source_table_id: mesa.id, p_target_table_id: destino.id, p_operator_user_id: UUID_ABERTO })
    celula(L, 'Aberto', 'trocar mesa', 'RPC', false, aceitou(r2), 'RPC move_table_v2', 'uuid do modo Aberto')
    const r3 = await rpc('transfer_items_v2', { p_store_id: lojaDb.id, p_item_ids: [a.id], p_target_table_id: destino.id, p_operator_user_id: UUID_ABERTO, p_operator_name: 'Mesas', p_from_table_id: mesa.id })
    celula(L, 'Aberto', 'mover item', 'RPC', false, aceitou(r3), 'RPC transfer_items_v2', 'uuid do modo Aberto (a tela pede a senha de quem autoriza e usa o uuid DELA)')
    const r4 = await rpc('open_cash_shift_secure', { p_store_id: lojaDb.id, p_operator_user_id: UUID_ABERTO, p_opening_float: 1, p_notes: 'robo' })
    celula(L, 'Aberto', 'abrir caixa', 'RPC', false, aceitou(r4), 'RPC open_cash_shift_secure', 'uuid do modo Aberto')
    // cancelar com a senha de quem autoriza é como o Aberto cancela: vale a regra de quem é dono da senha
    const { a: a2 } = await fab.comPedido(1, 1)
    const r5 = await v3([a2.id], ger.senha, 'cancelar_item', null)
    celula(L, 'Aberto', 'cancelar item', 'RPC', true, aceitou(r5), 'RPC cancelar_itens_v3', 'Aberto + senha do gerente (sem "solicitado por")', 'no Aberto quem autoriza é a senha')
    // B19 (migration 211): o rótulo do modo Aberto só vale quando a chamada diz que é o Aberto; nome vazio sem isso não leva rótulo
    {
      const { a: a3 } = await fab.comPedido(1, 1)
      const r6 = await rpc('cancelar_itens_v3', { p_itens: [{ id: a3.id }], p_password: ger.senha, p_reason: REASON, p_action: 'cancelar_item', p_solicitado_por: null })
      const e6 = (await db.query(`select details from public.cash_shift_audit_events where store_id = $1 and details->>'item_id' = $2 limit 1`, [lojaDb.id, a3.id])).rows[0]?.details
      conferir(L, 'Aberto', 'auditoria (cash_shift_audit_events)', 'nome vazio SEM o modo Aberto (p_modo_aberto ausente) não grava o rótulo "Pedido pelo modo Aberto"', 'sem rótulo', !aceitou(r6) ? 'não cancelou' : e6?.solicitado_por === P.ROTULO_MODO_ABERTO ? 'gravou o rótulo' : 'sem rótulo', 'permissao-divergente')
      const { a: a4 } = await fab.comPedido(1, 1)
      await rpc('cancelar_itens_v3', { p_itens: [{ id: a4.id }], p_password: ger.senha, p_reason: REASON, p_action: 'cancelar_item', p_solicitado_por: null, p_modo_aberto: true })
      const e7 = (await db.query(`select details from public.cash_shift_audit_events where store_id = $1 and details->>'item_id' = $2 limit 1`, [lojaDb.id, a4.id])).rows[0]?.details
      conferir(L, 'Aberto', 'auditoria (cash_shift_audit_events)', 'modo Aberto de verdade (p_modo_aberto = true) grava o rótulo "Pedido pelo modo Aberto"', P.ROTULO_MODO_ABERTO, String(e7?.solicitado_por ?? 'sem rótulo'), 'permissao-divergente')
    }
  }

  // ---- (d) cancelamento com senha: errada, vazia, de outra loja, sem permissão, sem senha ----
  {
    const base = await fab.comPedido(2, 1)
    const antes = await totalNoBanco(db, lojaDb, base.mesa.id)
    const sem = async (nome: string, r: { corpo: any }, erroEsperado: string) => {
      conferir(L, 'senha', 'RPC cancelar_itens_v3', nome, `success=false, error=${erroEsperado}`, `success=${r.corpo?.success}, error=${r.corpo?.error ?? '-'}`, 'permissao-divergente')
    }
    await sem('senha errada', await v3([base.a.id], 'senha-errada-robo'), 'invalid')
    await sem('senha vazia (fora do tempo livre)', await v3([base.a.id], ''), 'precisa_senha')
    await sem('senha de gerente de OUTRA loja', await v3([base.a.id], outrasSenhas.gerente), 'invalid')
    const rSemPerm = await v3([base.a.id], gar.senha)
    await sem('senha de quem não tem permissão (garçom)', rSemPerm, 'sem_permissao')
    // a senha só é uma pista: 'sem_permissao' devolve nome e cargo de quem é dono da senha (oráculo de senha)
    if (rSemPerm.corpo?.name) infos.push(`${L}: a resposta "sem_permissao" do cancelar_itens_v3 devolve o NOME e o CARGO de quem é dono da senha adivinhada (${rSemPerm.corpo.name} / ${rSemPerm.corpo.role}); com 10 tentativas por minuto por loja, a chave anônima pode testar senhas sem limite diário.`)
    const rPrecisa = await rpc('cancelar_itens_v3', { p_itens: [{ id: base.a.id }], p_password: null, p_reason: REASON, p_action: 'cancelar_item', p_solicitado_por: gar.nome })
    conferir(L, 'senha', 'RPC cancelar_itens_v3', 'senha ausente (null) fora do tempo livre', 'success=false, error=precisa_senha', `success=${rPrecisa.corpo?.success}, error=${rPrecisa.corpo?.error ?? '-'}`)
    const depois = await totalNoBanco(db, lojaDb, base.mesa.id)
    conferir(L, 'senha', 'conta da mesa', 'senha errada / outra loja / sem permissão não mudam a conta', brl(antes.total), brl(depois.total), 'conta-divergente')
  }

  // ---- (e) cancelamento autorizado: auditoria e valor tirado da conta (gabarito do 16) ----
  {
    const base = await fab.comPedido(2, 1)
    const antesGab = totalGabarito(lojaDb, [{ produto: A, qtd: 2 }, { produto: B, qtd: 1 }])
    const antesBanco = await totalNoBanco(db, lojaDb, base.mesa.id)
    conferir(L, 'conta', 'gabarito x banco', 'total da conta antes do cancelamento', brl(antesGab.total), brl(antesBanco.total), 'conta-divergente')
    const t0 = new Date(Date.now() - 1500)
    const r = await v3([{ id: base.a.id, qtd: 1 }], ger.senha, 'cancelar_item', gar.nome)
    conferir(L, 'gerente', 'RPC cancelar_itens_v3', 'cancelar 1 de 2 com a senha do gerente, pedido pelo garçom', 'success=true', `success=${r.corpo?.success}`)
    const depoisGab = totalGabarito(lojaDb, [{ produto: A, qtd: 1 }, { produto: A, qtd: 1, cancelado: true }, { produto: B, qtd: 1 }])
    const depoisBanco = await totalNoBanco(db, lojaDb, base.mesa.id)
    conferir(L, 'conta', 'gabarito x banco', 'total da conta depois de cancelar 1 de 2 (valor tirado)', brl(depoisGab.total), brl(depoisBanco.total), 'conta-divergente')
    conferir(L, 'conta', 'gabarito x banco', 'valor que saiu da conta', brl(antesGab.total - depoisGab.total), brl(antesBanco.total - depoisBanco.total), 'conta-divergente')
    const ev = (await ultimoEvento(db, lojaDb.id, 'item_cancelado', t0)).find((e) => e.details?.quantidade === 1 && e.details?.produto === A.nome)
    const esp = P.auditoriaEsperada({ autorizador: ger.nome, solicitante: gar.nome, produto: A.nome, quantidadeCancelada: 1, quantidadeOriginal: 2, precoCent: base.a.precoCent, motivo: REASON })
    const mostr: Record<string, unknown> = {}
    for (const k of Object.keys(esp)) mostr[k] = ev?.details?.[k]
    conferir(L, 'auditoria', 'cash_shift_audit_events', 'ocorrência item_cancelado: quem autorizou, quem pediu, produto, quantidade, valor, motivo, parcial', JSON.stringify(esp), ev ? JSON.stringify(mostr) : 'nenhuma ocorrência gravada', 'conta-divergente')
    conferir(L, 'auditoria', 'cash_shift_audit_events', 'a ocorrência fica no operador que autorizou (operator_user_id)', ger.id, String(ev?.operator_user_id ?? 'nulo'))
    // cancelar de novo o que já está cancelado não grava nova ocorrência nem tira valor
    const n0 = (await ultimoEvento(db, lojaDb.id, 'item_cancelado', t0)).length
    const parte = (await fab.itens(base.mesa.id)).find((i) => i.productId === A.id && i.status === 'canceled')
    if (parte) await v3([parte.id], ger.senha, 'cancelar_item', gar.nome)
    const n1 = (await ultimoEvento(db, lojaDb.id, 'item_cancelado', t0)).length
    conferir(L, 'auditoria', 'cash_shift_audit_events', 'cancelar de novo item já cancelado não grava outra ocorrência', String(n0), String(n1))
    // senha de universal vale em qualquer loja (decisão de projeto): só observamos
  }
  // pedido inteiro com a senha do caixa (padrão: caixa cancela pedido), quem pediu = garçom
  {
    const base = await fab.comPedido(1, 1)
    const t0 = new Date(Date.now() - 1500)
    const cx = por('caixa-puro')
    const r = await v3(base.itens.map((i) => i.id), cx.senha, 'cancelar_pedido', gar.nome)
    const esp = P.podeAutorizar(cx.pessoa, salva, 'cancelar_pedido')
    conferir(L, 'caixa (sem trocas)', 'RPC cancelar_itens_v3', 'cancelar pedido com a senha do caixa', `success=${esp}`, `success=${r.corpo?.success}`)
    if (esp) {
      const depoisBanco = await totalNoBanco(db, lojaDb, base.mesa.id)
      conferir(L, 'conta', 'gabarito x banco', 'conta zerada depois de cancelar o pedido inteiro', brl(0), brl(depoisBanco.total), 'conta-divergente')
      const ids = new Set(base.itens.map((i) => i.id))
      const evs = (await ultimoEvento(db, lojaDb.id, 'item_cancelado', t0, 50)).filter((e) => ids.has(e.details?.item_id))
      conferir(L, 'auditoria', 'cash_shift_audit_events', 'cancelar pedido: uma ocorrência por item, todas com autorizado_por e solicitado_por', `2 ocorrências; ${cx.nome} / ${gar.nome}`, `${evs.length} ocorrências; ${[...new Set(evs.map((e) => `${e.details?.autorizado_por} / ${e.details?.solicitado_por}`))].join(' | ')}`, 'conta-divergente')
    }
  }
  // pedido já PAGO: a tela não oferece cancelar; o servidor deixa?
  {
    const base = await fab.comPedido(1, 1)
    const tot = (await totalNoBanco(db, lojaDb, base.mesa.id)).total
    const pg = await rpc('close_table_orders_v2', { p_table_id: base.mesa.id, p_payment_method: 'CASH', p_payment_details: { methods: [{ method: 'CASH', amount: tot / 100 }], total: tot / 100 }, p_operator_user_id: por('caixa').id, p_token: por('caixa').token })
    if (aceitou(pg)) {
      const r = await v3([base.a.id], ger.senha, 'cancelar_item', gar.nome)
      const it = await fab.item(base.a.id)
      conferir(L, 'gerente', 'RPC cancelar_itens_v3', 'cancelar item de pedido JÁ PAGO (a tela não oferece; esperado recusar)', 'recusado, item continua', aceitou(r) ? `aceitou e o item ficou ${it?.status} (pagamento de R$ ${(tot / 100).toFixed(2).replace('.', ',')} inalterado)` : 'recusado, item continua', 'permissao-divergente')
    }
  }

  // ---- (f) trava: 10 erros = 1 minuto ----
  {
    const base = await fab.comPedido(1, 1)
    const t = new P.TravaSenha()
    const sequencia: ('errada' | 'certa')[] = [...Array(10).fill('errada'), 'certa']
    const respostas: string[] = []
    for (const s of sequencia) {
      const r = await v3([base.b.id], s === 'certa' ? ger.senha : 'senha-errada-robo-' + respostas.length)
      respostas.push(String(r.corpo?.error ?? (r.corpo?.success ? 'ok' : '?')))
      void t
    }
    const modelo = new P.TravaSenha(); const esperado: string[] = []
    sequencia.forEach((s, i) => { const x = modelo.tentar(s === 'certa', 1000 * (i + 1)); esperado.push(x === 'ok' ? 'ok' : x === 'invalida' ? 'invalid' : 'locked') })
    conferir(L, 'senha', 'RPC cancelar_itens_v3', '10 erros seguidos e depois a senha CERTA: 10 "invalid", e a 11ª "locked"', esperado.join(','), respostas.join(','))
    const it1 = await fab.item(base.b.id)
    conferir(L, 'senha', 'conta da mesa', 'senha certa durante a trava não cancela nada', 'pending', it1?.status ?? 'sumiu', 'furo-de-acesso')
    const rl = await v3([base.b.id], 'qualquer-coisa')
    conferir(L, 'senha', 'RPC cancelar_itens_v3', 'a trava informa os segundos que faltam (até 60)', 'locked, 1..60 s', `${rl.corpo?.error}, ${rl.corpo?.seconds} s`.replace(/^locked, (\d+) s$/, (_, n) => (+n >= 1 && +n <= 60 ? 'locked, 1..60 s' : `locked, ${n} s`)))
    // a trava vale para a OUTRA via (cancelar pelo uuid de operador não usa senha; mas a conferência de senha do pedido usa o mesmo contador)
    const vs = await rpc('verify_store_staff_password_secure', { p_store_id: lojaDb.id, p_password: ger.senha })
    conferir(L, 'senha', 'RPC verify_store_staff_password_secure', 'a conferência da senha do pedido também fica travada (mesmo contador da loja)', 'locked', String(vs.corpo?.error ?? (vs.corpo?.success ? 'aceitou' : '?')))
    progresso(`[${L}] esperando 62 s para a trava de 1 minuto passar`)
    await sleep(62000)
    const r2 = await v3([base.b.id], ger.senha)
    conferir(L, 'senha', 'RPC cancelar_itens_v3', 'passado 1 minuto a senha certa volta a valer', 'success=true', `success=${r2.corpo?.success}`)
  }
  // acerto zera o contador de erros: 5 erros + acerto + 9 erros ainda não travam
  {
    const base = await fab.comPedido(2, 1)
    for (let i = 0; i < 5; i++) await v3([base.a.id], 'senha-errada-robo-z' + i)
    const ok = await v3([{ id: base.a.id, qtd: 1 }], ger.senha)
    let travou = false
    for (let i = 0; i < 9; i++) { const r = await v3([base.b.id], 'senha-errada-robo-y' + i); if (r.corpo?.error === 'locked') travou = true }
    conferir(L, 'senha', 'RPC cancelar_itens_v3', '5 erros + acerto + 9 erros: o acerto zera o contador, não trava', 'success=true; sem trava', `success=${ok.corpo?.success}; ${travou ? 'travou' : 'sem trava'}`)
    await v3([base.b.id], ger.senha) // acerto: zera o contador deixado por esta prova
  }

  // ---- (g) matriz da loja manda: caixa sem cancelar item, garçom com cancelar item (só na ZZ; config restaurada) ----
  if (loja.slug.startsWith('zz-')) {
    const original = (await db.query('select config from public.stores where id = $1', [lojaDb.id])).rows[0].config
    const nova = { ...(original ?? {}), role_permissions: { cashier: { cancelar_item: false, esgotar: true }, waiter: { cancelar_item: true } } }
    try {
      const u = await rpc('update_store_config_secure', { p_store_id: lojaDb.id, p_config: nova, p_token: por('dono').token })
      conferir(L, 'matriz da loja', 'RPC update_store_config_secure', 'gravar a matriz de teste (como o app faz: com o login do dono)', 'success=true', `success=${u.corpo?.success}`)
      const salva2 = nova.role_permissions
      for (const c of ['caixa-puro', 'garcom'] as Cargo[]) {
        const p = por(c)
        const { a } = await fab.comPedido(1, 1)
        const esp = P.podeAutorizar(p.pessoa, salva2, 'cancelar_item')
        const r = await v3([a.id], p.senha, 'cancelar_item', 'Teste garcom')
        celula(L, p.rotulo, 'cancelar item (matriz da loja alterada)', 'RPC', esp, aceitou(r), 'RPC cancelar_itens_v3', `matriz salva: caixa sem cancelar item / garçom com cancelar item`, 'só na ZZ, config restaurada depois')
      }
      // esgotar: a matriz manda (decisão do Joaquim, ticket 36): o caixa com "esgotar" ligado consegue, pelo token (v3);
      // o garçom, que a matriz não liga, não consegue. A v2 (por uuid) saiu da chave anônima na 205 (revisão do Vendas, C3).
      const cx = por('caixa-puro')
      const so = await rpc('set_product_sold_out_v2', { p_store_id: lojaDb.id, p_product_id: A.id, p_sold_out: true, p_operator_user_id: cx.id })
      conferir(L, cx.rotulo, 'RPC set_product_sold_out_v2', 'esgotar produto pelo uuid enviado (função antiga) NÃO funciona mais, nem para quem a matriz liga', 'recusado', aceitou(so) ? 'aceitou' : 'recusado', 'furo-de-acesso')
      const so3 = await rpc('set_product_sold_out_v3', { p_store_id: lojaDb.id, p_product_id: A.id, p_sold_out: true, p_token: cx.token })
      celula(L, cx.rotulo, 'esgotar produto pelo token (matriz da loja liga para caixa)', 'RPC', true, aceitou(so3), 'RPC set_product_sold_out_v3', 'a matriz liga "esgotar" para o caixa; o servidor obedece a matriz')
      await rpc('set_product_sold_out_v3', { p_store_id: lojaDb.id, p_product_id: A.id, p_sold_out: false, p_token: por('dono').token })
      const gr = por('garcom')
      const soG = await rpc('set_product_sold_out_v3', { p_store_id: lojaDb.id, p_product_id: A.id, p_sold_out: true, p_token: gr.token })
      celula(L, gr.rotulo, 'esgotar produto (matriz da loja NÃO liga para garçom)', 'RPC', false, aceitou(soG), 'RPC set_product_sold_out_v3', 'a matriz não liga "esgotar" para o garçom')
      await rpc('set_product_sold_out_v3', { p_store_id: lojaDb.id, p_product_id: A.id, p_sold_out: false, p_token: por('dono').token })
    } finally {
      await rpc('update_store_config_secure', { p_store_id: lojaDb.id, p_config: original ?? {}, p_token: por('dono').token })
      const volta = (await db.query('select config from public.stores where id = $1', [lojaDb.id])).rows[0].config
      conferir(L, 'matriz da loja', 'stores.config', 'config da loja restaurada igual ao original', JSON.stringify(original), JSON.stringify(volta))
    }
  }

  infos.push(`${L}: respostas do cancelar_itens_v3 nesta rodada: ${Object.entries(tally).map(([k, n]) => `${k} x${n}`).join(', ')}`)
  // ---- (h) o curioso: chave anônima, sem login nenhum ----
  await curioso(L, db, lojaDb, fab, A, por, salva, cfg)
  await db.end()
}

/** Tudo o que um curioso com a chave anônima (a mesma do JavaScript do site) tenta no console. A regra diz que NENHUMA destas chamadas deve passar. */
async function curioso(L: string, db: D.Banco, lojaDb: D.LojaTeste, fab: Fabrica, A: D.ProdutoTeste, por: (c: Cargo) => Pes, salva: any, cfg: any) {
  const gar = por('garcom'), ger = por('gerente')
  const furo = (passo: string, tela: string, aceito: boolean, mostradoSe: string, esperado = 'recusado') =>
    conferir(L, 'curioso (sem login)', tela, passo, esperado, aceito ? mostradoSe : esperado, 'furo-de-acesso')

  // RPCs antigas (achado do portão de 04/10): executáveis pela chave anônima?
  {
    const m = await fab.comPedido(1, 1)
    const d = fab.livre()
    const rc = await rpc('cancel_order_item_secure', { p_item_id: m.a.id, p_operator_user_id: null, p_operator_name: 'curioso', p_reason: 'curioso' })
    obs.push({ loja: L, cargo: 'curioso', acao: 'RPC antiga cancel_order_item_secure', canal: 'RPC', esperado: 'não', observado: aceitou(rc) ? 'sim' : 'não', ok: !aceitou(rc) })
    furo('cancel_order_item_secure sem operador', 'RPC cancel_order_item_secure (antiga)', aceitou(rc), `aceitou (HTTP ${rc.status}); item ${(await fab.item(m.a.id))?.status}`)
    const rc2 = await rpc('cancel_order_item_secure', { p_item_id: m.b.id, p_operator_user_id: gar.id, p_operator_name: gar.nome, p_reason: 'curioso' })
    obs.push({ loja: L, cargo: 'garçom', acao: 'RPC antiga cancel_order_item_secure', canal: 'RPC', esperado: 'não', observado: aceitou(rc2) ? 'sim' : 'não', ok: !aceitou(rc2) })
    conferir(L, 'garçom', 'RPC cancel_order_item_secure (antiga)', 'cancelar item pela função antiga com o PRÓPRIO uuid (garçom)', 'recusado', aceitou(rc2) ? `aceitou; item ${(await fab.item(m.b.id))?.status}` : 'recusado', 'furo-de-acesso')
    const rm = await rpc('move_table_secure', { p_source_table_id: m.mesa.id, p_target_table_id: d.id })
    obs.push({ loja: L, cargo: 'curioso', acao: 'RPC antiga move_table_secure', canal: 'RPC', esperado: 'não', observado: aceitou(rm) ? 'sim' : 'não', ok: !aceitou(rm) })
    furo('move_table_secure sem operador (troca a mesa inteira)', 'RPC move_table_secure (antiga)', aceitou(rm), `aceitou (HTTP ${rm.status}); mesa destino ${(await fab.mesa(d.id)).status}`)
    const m2 = await fab.comPedido(1, 1)
    const d2 = fab.livre()
    const rt = await rpc('transfer_items_secure', { p_store_id: lojaDb.id, p_item_ids: [m2.a.id], p_target_table_id: d2.id, p_operator_user_id: null, p_operator_name: 'curioso', p_from_table_id: m2.mesa.id })
    obs.push({ loja: L, cargo: 'curioso', acao: 'RPC antiga transfer_items_secure', canal: 'RPC', esperado: 'não', observado: aceitou(rt) ? 'sim' : 'não', ok: !aceitou(rt) })
    furo('transfer_items_secure sem operador (move item)', 'RPC transfer_items_secure (antiga)', aceitou(rt), `aceitou (HTTP ${rt.status})`)
    const rt2 = await rpc('transfer_items_secure', { p_store_id: lojaDb.id, p_item_ids: [m2.b.id], p_target_table_id: d2.id, p_operator_user_id: gar.id, p_operator_name: gar.nome, p_from_table_id: m2.mesa.id })
    conferir(L, 'garçom', 'RPC transfer_items_secure (antiga)', 'mover item pela função antiga com o PRÓPRIO uuid (garçom)', 'recusado', aceitou(rt2) ? 'aceitou' : 'recusado', 'furo-de-acesso')
    const m3 = await fab.comPedido(2, 2)
    const rp = await rpc('cancel_pending_table_items_secure', { p_table_id: m3.mesa.id })
    const vivos = (await fab.itens(m3.mesa.id)).filter((i) => i.status !== 'canceled').length
    obs.push({ loja: L, cargo: 'curioso', acao: 'RPC antiga cancel_pending_table_items_secure', canal: 'RPC', esperado: 'não', observado: vivos === 0 ? 'sim' : 'não', ok: vivos > 0 })
    furo('cancel_pending_table_items_secure (cancela TODOS os itens pendentes da mesa)', 'RPC cancel_pending_table_items_secure (antiga)', vivos === 0, `aceitou (HTTP ${rp.status}); 0 itens vivos`)
    // forjar o uuid de um gerente (a equipe é listável): limite honesto conhecido
    const eq = await rpc('fetch_store_team_members_secure', { p_store_id: lojaDb.id })
    const lista: any[] = Array.isArray(eq.corpo) ? eq.corpo : []
    const achou = lista.find((u) => u.id === ger.id)
    furo('listar a equipe da loja (nome, e-mail, cargo, uuid) sem login', 'RPC fetch_store_team_members_secure', !!achou, `listou ${lista.length} pessoas${lista.some((u) => 'password' in u) ? ' COM senha' : ' (sem senha)'}`, 'recusado')
    {
      const m4 = await fab.comPedido(1, 1)
      const rf = await rpc('cancel_order_item_v2', { p_item_id: m4.a.id, p_operator_user_id: ger.id, p_operator_name: 'curioso', p_reason: 'forjado', p_action: 'cancelar_item' })
      conferir(L, 'curioso (sem login)', 'RPC cancel_order_item_v2', 'forjar o uuid do gerente (listado acima) e cancelar item SEM senha', 'recusado', aceitou(rf) ? 'aceitou: o servidor não prova quem chama' : 'recusado', 'furo-de-acesso')
      const m5 = await fab.comPedido(1, 1)
      const d5 = fab.livre()
      const rf2 = await rpc('move_table_v2', { p_source_table_id: m5.mesa.id, p_target_table_id: d5.id, p_operator_user_id: ger.id })
      conferir(L, 'curioso (sem login)', 'RPC move_table_v2', 'forjar o uuid do gerente e trocar a mesa SEM senha', 'recusado', aceitou(rf2) ? 'aceitou: o servidor não prova quem chama' : 'recusado', 'furo-de-acesso')
      // com login de garçom, o uuid do gerente também não vale (o servidor usa o dono do token)
      const m6 = await fab.comPedido(1, 1)
      const rf3 = await rpc('cancel_order_item_v2', { p_item_id: m6.a.id, p_operator_user_id: ger.id, p_operator_name: 'garçom', p_reason: 'forjado', p_action: 'cancelar_item', p_token: por('garcom').token })
      conferir(L, 'garçom (com login)', 'RPC cancel_order_item_v2', 'garçom manda o uuid do gerente com o próprio token', 'recusado', aceitou(rf3) ? 'aceitou' : 'recusado', 'furo-de-acesso')
      const m7 = await fab.comPedido(1, 1)
      const d7 = fab.livre()
      const rf4 = await rpc('move_table_v2', { p_source_table_id: m7.mesa.id, p_target_table_id: d7.id, p_operator_user_id: ger.id, p_token: por('garcom').token })
      conferir(L, 'garçom (com login)', 'RPC move_table_v2', 'garçom manda o uuid do gerente com o próprio token', 'recusado', aceitou(rf4) ? 'aceitou' : 'recusado', 'furo-de-acesso')
    }
  }
  // leitura de dados que não deviam sair
  {
    for (const tab of ['store_users', 'universal_users', 'system_admins']) {
      const r = await rest('GET', `${tab}?select=*&limit=1`)
      furo(`ler a tabela ${tab} direto (senha em texto puro)`, `REST ${tab}`, r.status === 200 && Array.isArray(r.corpo) && r.corpo.length > 0, `devolveu ${Array.isArray(r.corpo) ? r.corpo.length : '?'} linha(s)`)
    }
    const r1 = await rpc('fetch_cancelamentos_secure', { p_store_id: lojaDb.id, p_inicio: null, p_fim: null, p_token: null })
    const n = Array.isArray(r1.corpo) ? r1.corpo.length : 0
    furo('ler o relatório de cancelamentos da loja (quem cancelou, quem autorizou, valores) sem login', 'RPC fetch_cancelamentos_secure', r1.ok && n > 0, `devolveu ${n} cancelamento(s)`)
    // revisão do Vendas (C2, migration 204): o histórico de vendas exige sessão; PIN da mesa nunca sai; custo só para gestor
    const rh = await rpc('fetch_sales_history_secure', { p_store_id: lojaDb.id, p_start_date: null, p_end_date: null, p_token: null })
    furo('ler o histórico de vendas da loja (cliente, PIN da mesa, custo dos produtos) sem login', 'RPC fetch_sales_history_secure', rh.ok && Array.isArray(rh.corpo) && rh.corpo.length > 0, `devolveu ${Array.isArray(rh.corpo) ? rh.corpo.length : '?'} venda(s)`)
    for (const c of ['dono', 'gerente', 'caixa', 'garcom'] as Cargo[]) {
      const rl = await rpc('fetch_sales_history_secure', { p_store_id: lojaDb.id, p_start_date: new Date(Date.now() - 30 * 86400000).toISOString(), p_end_date: null, p_token: por(c).token })
      const txt = JSON.stringify(rl.corpo ?? '')
      conferir(L, `${c} (com login)`, 'RPC fetch_sales_history_secure', 'o histórico de vendas lê com o próprio login e NÃO traz o PIN da mesa', 'sem PIN', !rl.ok ? `recusou (${txt.slice(0, 60)})` : /"pin"|"pin_attempts"/.test(txt) ? 'trouxe o PIN da mesa' : 'sem PIN', 'furo-de-acesso')
      if (c === 'caixa' || c === 'garcom') conferir(L, `${c} (com login)`, 'RPC fetch_sales_history_secure', 'o histórico de vendas NÃO traz o custo do produto', 'sem custo', /"cost_price"/.test(txt) ? 'trouxe o custo' : 'sem custo', 'furo-de-acesso')
    }
    const r2 = await rpc('fetch_cash_shifts_history_secure', { p_store_id: lojaDb.id, p_limit: 5 })
    furo('ler o histórico de turnos de caixa (valores contados, diferenças) sem login', 'RPC fetch_cash_shifts_history_secure', r2.ok && Array.isArray(r2.corpo) && r2.corpo.length > 0, `devolveu ${Array.isArray(r2.corpo) ? r2.corpo.length : '?'} turno(s)`)
  }
  // dinheiro: taxa, cortesia, caixa
  {
    const m = await fab.comPedido(1, 1)
    await rpc('toggle_service_fee_secure', { p_table_id: m.mesa.id, p_removed: true })
    const t = (await db.query('select service_fee_removed from public.tables where id = $1', [m.mesa.id])).rows[0]
    furo('tirar a taxa de serviço da mesa (sem identificar ninguém)', 'RPC toggle_service_fee_secure', t.service_fee_removed === true, 'taxa tirada', 'recusado')
    const m2 = await fab.comPedido(1, 1)
    const tot = (await totalNoBanco(db, lojaDb, m2.mesa.id)).total
    const rc = await rpc('close_table_orders_secure', { p_table_id: m2.mesa.id, p_payment_method: 'COURTESY', p_payment_details: { methods: [{ method: 'COURTESY', amount: tot / 100 }], total: tot / 100 } })
    furo('fechar a conta como cortesia (100% de desconto) sem identificar ninguém', 'RPC close_table_orders_secure', aceitou(rc), `aceitou; conta de ${brl(tot)} fechada sem pagamento`)
    // o turno é aberto com a sessão do dono (no nome dele); quem chama sem identificar ninguém não pode fechá-lo
    const sh = await rpc('open_cash_shift_secure', { p_store_id: lojaDb.id, p_operator_user_id: por('dono').id, p_opening_float: 10, p_notes: 'robo', p_token: por('dono').token })
    if (aceitou(sh) && sh.corpo?.id) {
      const f = await rpc('close_cash_shift_v2', { p_shift_id: sh.corpo.id, p_closing_counted_cash: 0, p_closing_cash_breakdown: null, p_max_tolerance: 1000, p_aprovacao: null })
      furo('fechar o turno de caixa de OUTRA pessoa sem identificar ninguém (contando R$ 0)', 'RPC close_cash_shift_v2', aceitou(f), 'aceitou: fechou o turno do dono')
      const fg = await rpc('close_cash_shift_v2', { p_shift_id: sh.corpo.id, p_closing_counted_cash: 0, p_closing_cash_breakdown: null, p_max_tolerance: 1000, p_aprovacao: null, p_token: por('garcom').token })
      conferir(L, 'garçom (com login)', 'RPC close_cash_shift_v2', 'o garçom NÃO fecha o turno de outra pessoa', 'recusado', aceitou(fg) ? 'fechou' : 'recusado', 'furo-de-acesso')
      const fd = await rpc('close_cash_shift_v2', { p_shift_id: sh.corpo.id, p_closing_counted_cash: 10, p_closing_cash_breakdown: null, p_max_tolerance: 1000, p_aprovacao: null, p_token: por('dono').token })
      conferir(L, 'dono (com login)', 'RPC close_cash_shift_v2', 'o dono do turno fecha o próprio turno', 'fechou', aceitou(fd) ? 'fechou' : `recusou (${JSON.stringify(fd.corpo).slice(0, 80)})`, 'permissao-divergente')
    } else {
      conferir(L, 'dono (com login)', 'RPC open_cash_shift_secure', 'o dono abre o próprio turno (prepara a prova de fechar)', 'abriu', `recusou (${JSON.stringify(sh.corpo).slice(0, 80)})`, 'permissao-divergente')
    }
    // revisão do Vendas (A6, migration 208): item de mesa já PAGA não cancela pelo KDS/Caixa (cancel_order_item_v2), como já não cancelava pela senha
    {
      const mp = await fab.comPedido(1, 1)
      const wp = await D.conectar(RAIZ, true)
      try { await wp.query(`update public.orders set payment_details = $2::jsonb where id = (select order_id from public.order_items where id = $1)`, [mp.a.id, JSON.stringify({ payment_id: `robo207-${mp.a.id}`, total: 1, methods: [{ method: 'PIX', amount: 1 }] })]) } finally { await wp.end() }
      const rp = await rpc('cancel_order_item_v2', { p_item_id: mp.a.id, p_operator_user_id: por('dono').id, p_operator_name: 'robô', p_reason: 'robo item pago', p_action: 'cancelar_item', p_token: por('dono').token })
      conferir(L, 'dono (com login)', 'RPC cancel_order_item_v2', 'cancelar item de mesa já PAGA (estornar o pagamento antes)', 'recusado', aceitou(rp) ? 'cancelou item de conta paga' : 'recusado', 'furo-de-acesso')
    }
    // revisão do Vendas (C3, migration 205): nada de ação por uuid enviado, nem por quem tem a chave anônima nem por quem tem login de outro cargo
    if (aceitou(sh) && sh.corpo?.id) {
      const rfx = await rpc('close_cash_shift_secure', { p_shift_id: sh.corpo.id, p_closing_counted_cash: 0, p_closing_cash_breakdown: null, p_max_tolerance: 1000, p_approved_by_user_id: por('dono').id, p_token: por('dono').token })
      furo('fechar o turno pela função antiga (aceita o uuid do supervisor) com o login do dono', 'RPC close_cash_shift_secure (antiga)', rfx.ok, 'a função antiga ainda é chamável pela chave anônima')
    }
    const rv = await rpc('verify_cash_supervisor_secure', { p_store_id: lojaDb.id, p_email: 'ninguem@ntb-teste.local', p_password: senhaAleatoria() })
    furo('conferir e-mail e senha de supervisor pela função antiga (devolve o uuid de quem acerta) sem login', 'RPC verify_cash_supervisor_secure (antiga)', rv.ok, 'a função antiga ainda é chamável pela chave anônima')
    const taxaProd = (await db.query('select id from public.products where store_id = $1 and fee_type is not null limit 1', [lojaDb.id])).rows[0]
    if (taxaProd) {
      const mt = await fab.comPedido(1, 1)
      const rt = await rpc('add_fee_item_secure', { p_store_id: lojaDb.id, p_table_id: mt.mesa.id, p_product_id: taxaProd.id, p_quantity: 1, p_operator_user_id: por('dono').id, p_operator_name: 'forjado', p_token: null })
      furo('lançar taxa na conta mandando o uuid do dono, sem login', 'RPC add_fee_item_secure', aceitou(rt), 'taxa lançada em nome do dono')
      const rtg = await rpc('add_fee_item_secure', { p_store_id: lojaDb.id, p_table_id: mt.mesa.id, p_product_id: taxaProd.id, p_quantity: 1, p_operator_user_id: por('dono').id, p_operator_name: 'forjado', p_token: por('garcom').token })
      conferir(L, 'garçom (com login)', 'RPC add_fee_item_secure', 'garçom manda o uuid do dono com o próprio token e lança taxa', 'recusado', aceitou(rtg) ? 'aceitou' : 'recusado', 'furo-de-acesso')
    }
  }
  // cardápio e configurações sem login
  {
    const prod = (await db.query('select id, price, name from public.products where id = $1', [A.id])).rows[0]
    const novo = Number(prod.price) + 0.01
    const r = await rpc('update_product_secure', { p_product_id: A.id, p_store_id: lojaDb.id, p_price: novo })
    const dep = Number((await db.query('select price from public.products where id = $1', [A.id])).rows[0].price)
    furo('mudar o preço de um produto sem login', 'RPC update_product_secure', Math.abs(dep - novo) < 0.001, `preço de ${prod.name} mudou de ${prod.price} para ${dep}`)
    await rpc('update_product_secure', { p_product_id: A.id, p_store_id: lojaDb.id, p_price: Number(prod.price) })
    const so = await rpc('set_product_sold_out_secure', { p_store_id: lojaDb.id, p_product_id: A.id, p_sold_out: true })
    const sold = (await db.query('select sold_out from public.products where id = $1', [A.id])).rows[0].sold_out
    furo('marcar produto como esgotado pela função antiga set_product_sold_out_secure', 'RPC set_product_sold_out_secure (antiga)', sold === true && aceitou(so), 'produto esgotado sem login')
    await db.query('select 1')
    const w = await D.conectar(RAIZ, true); try { await w.query('update public.products set sold_out = false where id = $1', [A.id]) } finally { await w.end() }
    const original = (await db.query('select config from public.stores where id = $1', [lojaDb.id])).rows[0].config
    const cfgNova = { ...(original ?? {}), robo17_marca: 'x' }
    const rc = await rpc('update_store_config_secure', { p_store_id: lojaDb.id, p_config: cfgNova, p_token: null })
    const c2 = (await db.query('select config from public.stores where id = $1', [lojaDb.id])).rows[0].config
    furo('trocar a configuração da loja (inclui a matriz de permissões) sem login', 'RPC update_store_config_secure', c2?.robo17_marca === 'x', 'configuração gravada sem login')
    {
      const origM = (await db.query('select maquininhas from public.stores where id = $1', [lojaDb.id])).rows[0].maquininhas as string[]
      const marcaM = origM.includes('sumup') ? ['cielo'] : ['sumup']
      await rpc('update_store_maquininhas_secure', { p_store_id: lojaDb.id, p_maquininhas: marcaM, p_token: null })
      const gravouM = JSON.stringify((await db.query('select maquininhas from public.stores where id = $1', [lojaDb.id])).rows[0].maquininhas) === JSON.stringify(marcaM)
      furo('trocar as maquininhas da loja sem login', 'RPC update_store_maquininhas_secure', gravouM, 'maquininhas gravadas sem login')
      const wm = await D.conectar(RAIZ, true); try { await wm.query('update public.stores set maquininhas = $2::text[] where id = $1', [lojaDb.id, origM]) } finally { await wm.end() }
    }
    const pa = await rest('PATCH', `stores?id=eq.${lojaDb.id}`, { config: original ?? {} })
    void pa
    const rp = await rest('PATCH', `stores?id=eq.${lojaDb.id}`, { config: { ...(original ?? {}), robo17_marca: 'y' } })
    const c3 = (await db.query('select config from public.stores where id = $1', [lojaDb.id])).rows[0].config
    furo('trocar a configuração da loja por PATCH direto na tabela stores', 'REST stores (PATCH)', c3?.robo17_marca === 'y', `PATCH ${rp.status}: tabela stores aceita escrita pela chave anônima (policy allow_all_anon)`)
    const w2 = await D.conectar(RAIZ, true); try { await w2.query('update public.stores set config = $2::jsonb where id = $1', [lojaDb.id, JSON.stringify(original ?? {})]) } finally { await w2.end() }
    void rc
  }
  // contas: criar gerente, promover garçom, trocar senha de gerente
  {
    const ctx = contexto
    void ctx
    const alvoEmail = `robo17-alvo.${CURTO[lojaDb.slug]}@ntb-teste.local`
    const alvo = (await db.query('select id from public.store_users where email = $1', [alvoEmail])).rows[0]
    const senhaCur = senhaAleatoria()
    const rc = await rpc('create_store_team_member_secure', { p_store_id: lojaDb.id, p_name: 'Robo17 curioso', p_email: `robo17-curioso.${CURTO[lojaDb.slug]}@ntb-teste.local`, p_password: senhaCur, p_role: 'manager', p_permissions: { tables: true, trocas: true, admin: true, menu: true }, p_assigned_table_ids: null, p_token: null })
    furo('criar um GERENTE novo na loja, com senha escolhida, sem login', 'RPC create_store_team_member_secure', aceitou(rc), 'gerente criado')
    if (aceitou(rc)) {
      const { a } = await fab.comPedido(1, 1)
      const r = await rpc('cancelar_itens_v3', { p_itens: [a.id], p_password: senhaCur, p_reason: 'curioso', p_action: 'cancelar_item', p_solicitado_por: null })
      conferir(L, 'curioso (sem login)', 'RPC cancelar_itens_v3', 'cancelar item com a senha do gerente que o próprio curioso criou', 'recusado', aceitou(r) ? 'cancelou: criar gerente + cancelar = acesso total' : 'recusado', 'furo-de-acesso')
    }
    if (alvo) {
      const novaSenha = senhaAleatoria()
      const rs = await rpc('update_store_user_password_secure', { p_user_id: alvo.id, p_new_password: novaSenha, p_token: null })
      furo('trocar a senha de outra pessoa da loja sem login', 'RPC update_store_user_password_secure', aceitou(rs), 'senha trocada')
      const ru = await rpc('update_store_user_secure', { p_user_id: alvo.id, p_updates: { role: 'manager' }, p_token: null })
      const papel = (await db.query('select role from public.store_users where id = $1', [alvo.id])).rows[0].role
      furo('promover um garçom a GERENTE sem login', 'RPC update_store_user_secure', papel === 'manager' && aceitou(ru), 'garçom virou gerente')
    }
    // ticket 28: com o login certo continua funcionando (dono grava configuração, cria gente, troca senha; garçom não)
    {
      const dono = por('dono'), gar = por('garcom'), gerP = por('gerente')
      const orig2 = (await db.query('select config from public.stores where id = $1', [lojaDb.id])).rows[0].config
      const marcaDono = { ...(orig2 ?? {}), robo28_marca: 'dono' }
      const rd = await rpc('update_store_config_secure', { p_store_id: lojaDb.id, p_config: marcaDono, p_token: dono.token })
      conferir(L, 'dono (com login)', 'RPC update_store_config_secure', 'o dono grava a configuração da loja', 'success=true', `success=${rd.corpo?.success}`, 'furo-de-acesso')
      const rg = await rpc('update_store_config_secure', { p_store_id: lojaDb.id, p_config: { ...(orig2 ?? {}), robo28_marca: 'garcom' }, p_token: gar.token })
      const cg = (await db.query('select config from public.stores where id = $1', [lojaDb.id])).rows[0].config
      conferir(L, 'garçom (com login)', 'RPC update_store_config_secure', 'o garçom NÃO grava a configuração da loja', 'recusado', cg?.robo28_marca === 'garcom' ? 'gravou' : 'recusado', 'furo-de-acesso')
      const rgr = await rpc('update_store_config_secure', { p_store_id: lojaDb.id, p_config: { ...(orig2 ?? {}), robo28_marca: 'gerente' }, p_token: gerP.token })
      conferir(L, 'gerente (com login)', 'RPC update_store_config_secure', 'o gerente grava a configuração da loja (como a tela deixa)', 'success=true', `success=${rgr.corpo?.success}`, 'furo-de-acesso')
      const w3 = await D.conectar(RAIZ, true); try { await w3.query('update public.stores set config = $2::jsonb where id = $1', [lojaDb.id, JSON.stringify(orig2 ?? {})]) } finally { await w3.end() }
      const rgc = await rpc('create_store_team_member_secure', { p_store_id: lojaDb.id, p_name: 'Robo28 garcom cria', p_email: `robo17-gcria.${CURTO[lojaDb.slug]}@ntb-teste.local`, p_password: senhaAleatoria(), p_role: 'manager', p_permissions: { tables: true }, p_assigned_table_ids: null, p_token: gar.token })
      conferir(L, 'garçom (com login)', 'RPC create_store_team_member_secure', 'o garçom NÃO cria gerente', 'recusado', aceitou(rgc) ? 'gerente criado' : 'recusado', 'furo-de-acesso')
      const rdc = await rpc('create_store_team_member_secure', { p_store_id: lojaDb.id, p_name: 'Robo28 dono cria', p_email: `robo17-dcria.${CURTO[lojaDb.slug]}@ntb-teste.local`, p_password: senhaAleatoria(), p_role: 'waiter', p_permissions: { tables: true }, p_assigned_table_ids: null, p_token: dono.token })
      conferir(L, 'dono (com login)', 'RPC create_store_team_member_secure', 'o dono cria um garçom', 'success=true', `success=${rdc.corpo?.success}`, 'furo-de-acesso')
      if (alvo) {
        const rps = await rpc('update_store_user_password_secure', { p_user_id: alvo.id, p_new_password: senhaAleatoria(), p_token: dono.token })
        conferir(L, 'dono (com login)', 'RPC update_store_user_password_secure', 'o dono troca a senha de um garçom', 'trocou', rps.ok ? 'trocou' : `recusou (${rps.status})`, 'furo-de-acesso')
        const rup = await rpc('update_store_user_secure', { p_user_id: alvo.id, p_updates: { permissions: { tables: true, trocas: false } }, p_token: dono.token })
        conferir(L, 'dono (com login)', 'RPC update_store_user_secure', 'o dono edita a permissão de um garçom', 'success=true', `success=${rup.corpo?.success}`, 'furo-de-acesso')
        const rpg = await rpc('update_store_user_secure', { p_user_id: alvo.id, p_updates: { role: 'manager' }, p_token: gar.token })
        const pg2 = (await db.query('select role from public.store_users where id = $1', [alvo.id])).rows[0].role
        conferir(L, 'garçom (com login)', 'RPC update_store_user_secure', 'o garçom NÃO promove ninguém a gerente', 'recusado', pg2 === 'manager' && aceitou(rpg) ? 'promoveu' : 'recusado', 'furo-de-acesso')
      }
      // revisão do Vendas (C4, migration 206): gerente não mexe no dono. Os valores enviados são os que já valem (nada muda se o servidor aceitar).
      {
        const rgp = await rpc('update_store_user_password_secure', { p_user_id: dono.id, p_new_password: dono.senha, p_token: gerP.token })
        conferir(L, 'gerente (com login)', 'RPC update_store_user_password_secure', 'o gerente NÃO troca a senha do dono', 'recusado', rgp.ok ? 'trocou a senha do dono' : 'recusado', 'furo-de-acesso')
        const rgu = await rpc('update_store_user_secure', { p_user_id: dono.id, p_updates: { role: 'owner' }, p_token: gerP.token })
        conferir(L, 'gerente (com login)', 'RPC update_store_user_secure', 'o gerente NÃO edita o dono (cargo, e-mail, permissões)', 'recusado', aceitou(rgu) ? 'editou o dono' : 'recusado', 'furo-de-acesso')
        const rdg = await rpc('update_store_user_secure', { p_user_id: gerP.id, p_updates: { role: 'manager' }, p_token: dono.token })
        conferir(L, 'dono (com login)', 'RPC update_store_user_secure', 'o dono edita um gerente', 'success=true', `success=${rdg.corpo?.success}`, 'furo-de-acesso')
      }
      // revisão do Vendas (migration 212): as maquininhas da loja só mudam com sessão de gestão (dono e gerente); caixa e garçom não. Cada tentativa manda uma lista
      // diferente da atual e confere no banco se ela ficou; no fim a lista original volta pela conexão de escrita do robô.
      {
        const origM = (await db.query('select maquininhas from public.stores where id = $1', [lojaDb.id])).rows[0].maquininhas as string[]
        const marcaM = origM.includes('sumup') ? ['cielo'] : ['sumup']
        const gravouM = async () => JSON.stringify((await db.query('select maquininhas from public.stores where id = $1', [lojaDb.id])).rows[0].maquininhas) === JSON.stringify(marcaM)
        const voltarM = async () => { const wm = await D.conectar(RAIZ, true); try { await wm.query('update public.stores set maquininhas = $2::text[] where id = $1', [lojaDb.id, origM]) } finally { await wm.end() } }
        for (const [rotulo, quem] of [['garçom (com login)', gar], ['caixa (com login)', por('caixa-puro')]] as const) {
          await rpc('update_store_maquininhas_secure', { p_store_id: lojaDb.id, p_maquininhas: marcaM, p_token: quem.token })
          conferir(L, rotulo, 'RPC update_store_maquininhas_secure', `${rotulo.split(' ')[0]} NÃO muda as maquininhas da loja`, 'recusado', (await gravouM()) ? 'gravou' : 'recusado', 'furo-de-acesso')
          await voltarM()
        }
        for (const [rotulo, quem] of [['dono (com login)', dono], ['gerente (com login)', gerP]] as const) {
          const rm = await rpc('update_store_maquininhas_secure', { p_store_id: lojaDb.id, p_maquininhas: marcaM, p_token: quem.token })
          conferir(L, rotulo, 'RPC update_store_maquininhas_secure', `${rotulo.split(' ')[0]} muda as maquininhas da loja`, 'success=true', `success=${rm.corpo?.success}`, 'furo-de-acesso')
          await voltarM()
        }
      }
      const w4 = await D.conectar(RAIZ, true); try { await w4.query(`delete from public.store_users where email like 'robo17-_cria.${CURTO[lojaDb.slug]}@ntb-teste.local'`) } finally { await w4.end() }
    }
    // lançar pedido no nome de outra pessoa, sem senha, em loja que exige a senha de quem lança
    if (cfg.pedido_pede_senha === true) {
      const m = fab.livre()
      const r = await rpc('create_order_secure', { p_table_id: m.id, p_store_id: lojaDb.id, p_order_type: 'table', p_customer_name: null, p_items: [{ product_id: A.id, quantity: 1, notes: '[Teste gerente]', option_ids: [] }], p_added_by_role: 'garcom', p_added_by_name: ger.nome })
      furo('lançar pedido no nome do gerente SEM a senha (a loja exige a senha de quem lança)', 'RPC create_order_secure', aceitou(r), 'pedido gravado no nome de outra pessoa; a senha só é conferida na tela')
      // o garçom logado lança no PRÓPRIO nome (token) e no nome do gerente com a prova da senha dele; no do gerente só com o token dele
      const m2 = fab.livre()
      const itens = [{ product_id: A.id, quantity: 1, notes: '', option_ids: [] }]
      const base = { p_table_id: m2.id, p_store_id: lojaDb.id, p_order_type: 'table', p_customer_name: null, p_items: itens, p_added_by_role: 'garcom' }
      const rg = await rpc('create_order_secure', { ...base, p_added_by_name: gar.nome, p_token: gar.token })
      conferir(L, 'garçom (com login)', 'RPC create_order_secure', 'o garçom lança no próprio nome com o token dele', 'gravou', aceitou(rg) ? 'gravou' : `recusou (${JSON.stringify(rg.corpo).slice(0, 80)})`, 'permissao-divergente')
      const rgf = await rpc('create_order_secure', { ...base, p_table_id: fab.livre().id, p_added_by_name: ger.nome, p_token: gar.token })
      conferir(L, 'garçom (com login)', 'RPC create_order_secure', 'o garçom NÃO lança no nome do gerente só com o token dele', 'recusado', aceitou(rgf) ? 'gravou' : 'recusado', 'furo-de-acesso')
      const vp = await rpc('verify_store_staff_password_secure', { p_store_id: lojaDb.id, p_password: ger.senha })
      const prova = vp.corpo?.prova as string | undefined
      const rgp = await rpc('create_order_secure', { ...base, p_table_id: fab.livre().id, p_added_by_name: ger.nome, p_prova: prova })
      conferir(L, 'Aberto (senha do gerente)', 'RPC create_order_secure', 'modo Aberto: pedido no nome do gerente com a prova da senha dele', 'gravou', aceitou(rgp) ? 'gravou' : `recusou (${JSON.stringify(rgp.corpo).slice(0, 80)})`, 'permissao-divergente')
      const rgq = await rpc('create_order_secure', { ...base, p_table_id: fab.livre().id, p_added_by_name: gar.nome, p_prova: prova })
      conferir(L, 'Aberto (senha do gerente)', 'RPC create_order_secure', 'a prova do gerente NÃO vale para lançar no nome do garçom', 'recusado', aceitou(rgq) ? 'gravou' : 'recusado', 'furo-de-acesso')
      void m2
    }
  }
}

// ================================================================================================================
// FASE TELA (por loja, PC) -- ver bloco abaixo
// ================================================================================================================
type Ap = Awaited<ReturnType<typeof aparelho>>
let paginaAtiva: Page | null = null
async function aparelho(browser: Awaited<ReturnType<typeof chromium.launch>>, nome: string) {
  const d = await new Dispositivo(browser, nome, { viewport: TAMANHOS.pc, baseUrl: ORIGEM }).iniciar()
  await d.ctx.addInitScript('window.__name = window.__name || ((f) => f)')
  const prot = await protegerNavegador(d.ctx, RAIZ, ID_RODADA, ORIGEM)
  d.page.setDefaultTimeout(45000)
  paginaAtiva = d.page as Page
  return { d, page: d.page as Page, prot, nome }
}
async function entrar(a: Ap, ident: string, senha: string) {
  const { d, page } = a
  paginaAtiva = page
  for (let t = 1; ; t++) {
    try {
      await d.ir('/loja')
      await page.waitForSelector('input[autocomplete=username]', { timeout: 90000 })
      await d.tentarLogin(ident, senha)
      await page.locator('h2:visible, header h1:visible').first().waitFor({ timeout: 90000 })
      break
    } catch (e) { if (t >= 2) throw e }
  }
  await sleep(2500)
}
/** Modo Aberto: o aparelho é "preso" à loja (escolha do computador) e entra por "Mesas · Sem login". */
async function entrarAberto(a: Ap, lojaDb: D.LojaTeste) {
  const { d, page } = a
  paginaAtiva = page
  await a.d.ctx.addInitScript(`try { localStorage.setItem('ntb-computador-mesas', JSON.stringify({ storeId: ${JSON.stringify(lojaDb.id)}, storeName: ${JSON.stringify(lojaDb.nome)}, definidoPor: 'robo', em: new Date().toISOString() })) } catch (e) {}`)
  for (let t = 1; ; t++) {
    try {
      await d.ir('/loja')
      await page.getByRole('button', { name: /Entrar só nas mesas/ }).first().waitFor({ timeout: 90000 })
      break
    } catch (e) { if (t >= 3) throw e }
  }
  await page.getByRole('button', { name: /Entrar só nas mesas/ }).first().click()
  await page.locator('h2:visible, header h1:visible').first().waitFor({ timeout: 60000 })
  await sleep(2500)
}
async function fecharJanelas(a: Ap) {
  const p = a.page
  for (let i = 0; i < 6; i++) {
    if ((await p.locator('[role=dialog]:visible').count()) === 0) break
    if (i === 0) await p.keyboard.press('Escape')
    else await p.locator('[role=dialog]:visible').last().getByRole('button', { name: /^(Fechar|Voltar)$/i }).first().click({ timeout: 2000 }).catch(() => p.keyboard.press('Escape'))
    await sleep(500)
  }
}
async function irMesas(a: Ap) {
  paginaAtiva = a.page
  const m = a.page.locator('aside').getByRole('button', { name: /^Gestão de Mesas/ }).first()
  if (await m.count()) { await m.click(); await sleep(900) }
}
async function abrirMesa(a: Ap, numero: number) {
  await fecharJanelas(a)
  paginaAtiva = a.page
  await irMesas(a)
  let card = a.page.getByText(`Mesa ${numero}`, { exact: true }).first()
  // mesa criada pelo robô depois do login: a lista pode ainda não tê-la; recarrega uma vez
  if (!(await card.waitFor({ timeout: 6000 }).then(() => true, () => false))) { await a.page.reload(); await sleep(4000); await irMesas(a); card = a.page.getByText(`Mesa ${numero}`, { exact: true }).first() }
  await card.scrollIntoViewIfNeeded().catch(() => {})
  await card.click()
  await sleep(1300)
}
async function verComanda(a: Ap) { await a.page.getByRole('button', { name: /Ver Comanda/ }).click(); await sleep(1300) }
async function estavel<T>(ler: () => Promise<T>, ms = 15000): Promise<T> {
  let ult = JSON.stringify(await ler()), iguais = 0
  const fim = Date.now() + ms
  while (Date.now() < fim && iguais < 3) { await sleep(350); const x = JSON.stringify(await ler()); if (x === ult) iguais++; else { iguais = 0; ult = x } }
  return JSON.parse(ult)
}
const dinheiroNoTexto = (t: string, re: RegExp): number | null => { const m = t.match(re); return m ? G.centavosDeTexto(m[1]) : null }
async function lerTotalMesa(a: Ap): Promise<number | null> {
  return estavel(async () => {
    const t = await a.page.locator('[aria-label="Pedidos da mesa"]').first().innerText({ timeout: 8000 }).catch(() => '')
    return dinheiroNoTexto(t, /Total\s*R\$\s*([\d.,]+)\s*$/m) ?? dinheiroNoTexto(t, /\nTotal\s*\n?\s*R\$\s*([\d.,]+)/)
  })
}
type ItemMenu = { rotulo: string; trancado: boolean }
async function lerMenu(page: Page): Promise<ItemMenu[]> {
  return page.evaluate(() => {
    const raiz = document.querySelector('aside')
    if (!raiz) return []
    return [...raiz.querySelectorAll('button')].map((b) => ({
      rotulo: ((b as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim().replace(/^\d+\+?\s+/, '').replace(/\s+\d+\+?$/, ''),
      trancado: !!b.querySelector('svg.lucide-lock'),
    })).filter((x) => x.rotulo)
  })
}
const AREAS_MENU: { acao: string; aba: string; re: RegExp }[] = [
  { acao: 'abrir/fechar caixa', aba: 'caixa', re: /^Caixa\b/ },
  { acao: 'mexer no cardápio', aba: 'menu', re: /^Cardápio\b/ },
  { acao: 'mexer nas configurações (Administração)', aba: 'admin', re: /^Administração\b/ },
]

async function faseTela(browser: Awaited<ReturnType<typeof chromium.launch>>, loja: { slug: string; rotulo: string }) {
  const pr = await preparar(loja)
  const { L, db, lojaDb, salva, moduloCaixa, pessoas, A, B, fab } = pr
  await fab.iniciar(40, 100)
  const por = (c: Cargo) => pessoas.find((p) => p.cargo === c)!
  const ger = por('gerente'), gar = por('garcom'), cxp = por('caixa-puro'), cx = por('caixa')
  const abertoP: P.Pessoa = { role: 'open', permissions: {} }
  const apars: Ap[] = []
  const etapa = async (nome: string, f: () => Promise<void>) => {
    try { await f(); progresso(`ok [${L}] ${nome}`) } catch (e) {
      const msg = String((e as Error)?.message ?? e).split('\n').filter((l) => l.trim() && !/^Call log/.test(l.trim())).slice(0, 2).join(' | ').slice(0, 300)
      const arq = `prints/${L}-erro-${nome.replace(/[^a-z0-9]+/gi, '-').slice(0, 40)}.png`
      await paginaAtiva?.screenshot({ path: path.join(SAIDA, arq) }).catch(() => {})
      falhas.push({ tipo: 'timeout', gravidade: 2, loja: L, cargo: 'robô', tamanho: 'pc', tela: nome, passo: nome, esperado: 'passo executado pela tela', mostrado: msg, print: arq })
      passos.push({ loja: L, passo: nome, esperado: 'passo executado pela tela', mostrado: msg, ok: false })
      progresso(`  ERRO [${L}] ${nome}: ${msg}`)
      await fecharJanelas(apars[apars.length - 1] ?? ({ page: paginaAtiva } as any)).catch(() => {})
    }
  }
  infos.push(`${L}: o garçom que entra no PC cai na tela livre de Mesas (modo Aberto): na tela ele não tem nome, e o cancelamento que ele pede grava quem autorizou e o rótulo "Pedido pelo modo Aberto" em solicitado_por (migration 203).`)
  const mesaPed = await fab.comPedido(2, 1) // para as leituras de botões (não é consumida)

  // ---- 1) por cargo: cadeados do menu, botões da comanda, cortesia ----
  const alvos: { rotulo: string; pessoa: P.Pessoa; login: { ident: string; senha: string } | null }[] = [
    // Garçom não tem perfil no app: o login dele abre a tela livre de Mesas (StoreModule.handleLogin -> usuarioAberto). Na tela ele É o modo Aberto.
    ...pessoas.map((p) => ({ rotulo: p.rotulo, pessoa: p.cargo === 'garcom' ? abertoP : p.pessoa, login: { ident: p.email, senha: p.senha } })),
    { rotulo: 'Aberto', pessoa: abertoP, login: null },
  ]
  for (const al of alvos) {
    await etapa(`${al.rotulo}: menu e botões`, async () => {
      const a = await aparelho(browser, `perm-${L}-${al.rotulo}`); apars.push(a)
      if (al.login) await entrar(a, al.login.ident, al.login.senha); else await entrarAberto(a, lojaDb)
      const menu = await lerMenu(a.page)
      for (const ar of AREAS_MENU) {
        const it = menu.find((m) => ar.re.test(m.rotulo))
        const esp = P.abaLiberada(al.pessoa, ar.aba)
        const obsv = !!it && !it.trancado
        celula(L, al.rotulo, ar.acao, 'tela', esp, obsv, `menu lateral › ${ar.re.source}`, `"${ar.acao}": área ${it ? (it.trancado ? 'com cadeado' : 'aberta') : 'ausente do menu'}`)
      }
      const kds = menu.find((m) => /^(Produção|Cozinha|Bar|Monitor)/.test(m.rotulo))
      const espKds = P.abaLiberada(al.pessoa, 'kitchen') || P.abaLiberada(al.pessoa, 'bar')
      conferir(L, al.rotulo, 'menu lateral › Produção (KDS)', 'área Produção (KDS) aberta só com permissão de cozinha/bar', P.estadoDoCargo(espKds), P.estadoDoCargo(!!kds && !kds.trancado))
      // comanda da mesa
      await abrirMesa(a, mesaPed.mesa.numero)
      await verComanda(a)
      const dlg = a.page.getByRole('dialog').last()
      const tem = async (loc: ReturnType<Page['locator']>) => (await loc.count()) > 0
      const cancelarItem = await tem(dlg.locator('button[title="Cancelar Item"]'))
      const mover = await tem(dlg.locator('button[aria-label="Mover item para outra mesa"]'))
      const trocar = await tem(a.page.getByRole('button', { name: /^Trocar$/ }))
      const cancelarPedido = await tem(a.page.getByRole('button', { name: /Cancelar pedido/ }))
      const receber = await tem(a.page.getByRole('button', { name: /Receber pagamento/ }))
      celula(L, al.rotulo, 'cancelar item', 'tela', true, cancelarItem, 'comanda › lixeira do item', 'botão "Cancelar Item" aparece (qualquer pessoa pede; quem autoriza é a senha)', 'a senha de quem autoriza é que decide')
      celula(L, al.rotulo, 'cancelar parte de item', 'tela', true, cancelarItem, 'comanda › janela "Cancelar item"', 'a janela de cancelar tem "quantos cancelar" (mesmo botão do item)', 'mesma janela do cancelar item')
      celula(L, al.rotulo, 'cancelar pedido', 'tela', true, cancelarPedido, 'comanda › "Cancelar pedido"', 'botão "Cancelar pedido" aparece (a senha decide)', 'a senha de quem autoriza é que decide')
      celula(L, al.rotulo, 'mover item', 'tela', P.botaoMoverItemVisivel(al.pessoa, salva), mover, 'comanda › mover item', 'botão "Mover item para outra mesa"')
      celula(L, al.rotulo, 'trocar mesa', 'tela', P.botaoTrocarMesaVisivel(al.pessoa, salva), trocar, 'comanda › Trocar', 'botão "Trocar" (mesa inteira)')
      let cortesia = false
      if (receber) {
        await a.page.getByRole('button', { name: /Receber pagamento/ }).first().click(); await sleep(1500)
        cortesia = (await a.page.getByRole('button', { name: /Cortesia/ }).count()) > 0
      }
      celula(L, al.rotulo, 'desconto (cortesia)', 'tela', P.podeReceberPagamento(al.pessoa, moduloCaixa), cortesia, 'comanda › Receber pagamento › Cortesia', 'forma "Cortesia" (100% de desconto) disponível', moduloCaixa ? undefined : 'loja sem módulo Caixa: todos recebem')
      await fecharJanelas(a)
      await a.d.ctx.close().catch(() => {})
    })
  }

  // ---- 2) cancelamento pela tela, com senha ----
  const lerTotal = async (a: Ap, mesa: { numero: number }) => { await fecharJanelas(a); await abrirMesa(a, mesa.numero); return lerTotalMesa(a) }
  const toast = async (a: Ap, re: RegExp) => a.page.getByText(re).first().waitFor({ timeout: 12000 }).then(() => true, () => false)
  const abrirCancelar = async (a: Ap, produto: string) => {
    await verComanda(a)
    const linha = a.page.getByRole('dialog').last().locator('div').filter({ hasText: produto }).filter({ has: a.page.locator('button[title="Cancelar Item"]') }).last()
    await linha.locator('button[title="Cancelar Item"]').click(); await sleep(900)
    const dlg = a.page.getByRole('dialog').filter({ hasText: 'Cancelar item' }).last()
    await dlg.locator('label').first().click()
    return dlg
  }
  await etapa('garçom cancela parte de item: senha errada, sem permissão, do gerente', async () => {
    const a = await aparelho(browser, `perm-${L}-garcom-cancela`); apars.push(a)
    await entrar(a, gar.email, gar.senha)
    const m = await fab.comPedido(2, 1)
    const esperado0 = totalGabarito(lojaDb, [{ produto: A, qtd: 2 }, { produto: B, qtd: 1 }]).total
    await abrirMesa(a, m.mesa.numero)
    const tentar = async (senha: string, qtdMenos: boolean) => {
      await fecharJanelas(a); await abrirMesa(a, m.mesa.numero)
      const dlg = await abrirCancelar(a, A.nome)
      if (qtdMenos) await dlg.getByRole('button', { name: 'Cancelar menos' }).click()
      await dlg.getByLabel('Senha de quem autoriza').fill(senha)
      await dlg.getByRole('button', { name: /^Cancelar( \d+)?( item)?$/ }).last().click()
    }
    // 1) senha errada
    await tentar('senha-errada-robo', true)
    conferir(L, 'garçom', 'cancelar item › senha errada', 'mensagem "Senha não confere" na tela', 'Senha não confere', (await toast(a, /Senha não confere/)) ? 'Senha não confere' : 'sem a mensagem')
    await fecharJanelas(a)
    // 2) senha de quem não pode (o próprio garçom)
    await tentar(gar.senha, true)
    conferir(L, 'garçom', 'cancelar item › senha sem permissão', 'mensagem "não pode cancelar" na tela', 'não pode cancelar', (await toast(a, /não pode cancelar/)) ? 'não pode cancelar' : 'sem a mensagem')
    await fecharJanelas(a)
    const it0 = await fab.itens(m.mesa.id)
    conferir(L, 'garçom', 'conta da mesa', 'senha errada e sem permissão não mudam nada no banco', '2 vivas, 0 canceladas', `${it0.filter((i) => i.productId === A.id && i.status !== 'canceled').reduce((s, i) => s + i.quantidade, 0)} vivas, ${it0.filter((i) => i.status === 'canceled').length} canceladas`, 'conta-divergente')
    const t0m = await lerTotal(a, m.mesa)
    conferir(L, 'garçom', 'painel da mesa (gabarito)', 'total mostrado depois das 2 recusas', brl(esperado0), t0m != null ? brl(t0m) : 'ilegível', 'conta-divergente')
    // 3) senha do gerente: cancela 1 de 2
    const t1 = new Date(Date.now() - 1500)
    await tentar(ger.senha, true)
    conferir(L, 'garçom', 'cancelar item › senha do gerente', 'confirmação "autorizado por <gerente>" na tela', `autorizado por ${ger.nome}`, (await toast(a, new RegExp(`autorizado por ${ger.nome}`))) ? `autorizado por ${ger.nome}` : 'sem a confirmação')
    await sleep(1500); await fecharJanelas(a)
    const esperado1 = totalGabarito(lojaDb, [{ produto: A, qtd: 1 }, { produto: A, qtd: 1, cancelado: true }, { produto: B, qtd: 1 }]).total
    const t1m = await lerTotal(a, m.mesa)
    conferir(L, 'garçom', 'painel da mesa (gabarito)', 'total mostrado depois de cancelar 1 de 2 (valor tirado da conta)', brl(esperado1), t1m != null ? brl(t1m) : 'ilegível', 'conta-divergente')
    conferir(L, 'garçom', 'painel da mesa (gabarito)', 'valor que saiu da conta pela tela', brl(esperado0 - esperado1), t1m != null ? brl(esperado0 - (t1m ?? 0)) : 'ilegível', 'conta-divergente')
    const ev = (await ultimoEvento(db, lojaDb.id, 'item_cancelado', t1, 20)).find((e) => e.details?.produto === A.nome && e.details?.quantidade === 1)
    const it1 = await fab.itens(m.mesa.id)
    const esp = P.auditoriaEsperada({ autorizador: ger.nome, solicitante: null /* garçom no PC = modo Aberto: sem nome */, produto: A.nome, quantidadeCancelada: 1, quantidadeOriginal: 2, precoCent: m.a.precoCent, motivo: ev?.details?.motivo ?? '' })
    const mostr: Record<string, unknown> = {}
    for (const k of Object.keys(esp)) mostr[k] = ev?.details?.[k]
    conferir(L, 'garçom pede, gerente autoriza', 'auditoria (cash_shift_audit_events)', 'quem autorizou e quem pediu gravados (cancelamento pela tela)', JSON.stringify(esp), ev ? JSON.stringify(mostr) : 'nenhuma ocorrência', 'permissao-divergente')
    conferir(L, 'garçom', 'conta da mesa', 'banco: 1 viva e 1 cancelada do item', '1 viva, 1 cancelada', `${it1.filter((i) => i.productId === A.id && i.status !== 'canceled').reduce((s, i) => s + i.quantidade, 0)} viva, ${it1.filter((i) => i.productId === A.id && i.status === 'canceled').reduce((s, i) => s + i.quantidade, 0)} cancelada`, 'conta-divergente')
  })
  await etapa('caixa cancela item inteiro com a própria senha', async () => {
    const a = await aparelho(browser, `perm-${L}-caixa-cancela`); apars.push(a)
    await entrar(a, cxp.email, cxp.senha)
    const m = await fab.comPedido(1, 1)
    await abrirMesa(a, m.mesa.numero)
    const dlg = await abrirCancelar(a, B.nome)
    await dlg.getByLabel('Senha de quem autoriza').fill(cxp.senha)
    const t1 = new Date(Date.now() - 1500)
    await dlg.getByRole('button', { name: /^Cancelar( \d+)?( item)?$/ }).last().click()
    await sleep(2500); await fecharJanelas(a)
    const esp = totalGabarito(lojaDb, [{ produto: A, qtd: 1 }, { produto: B, qtd: 1, cancelado: true }]).total
    const t = await lerTotal(a, m.mesa)
    conferir(L, 'caixa (sem trocas)', 'painel da mesa (gabarito)', 'total mostrado depois de cancelar o item B inteiro', brl(esp), t != null ? brl(t) : 'ilegível', 'conta-divergente')
    const ev = (await ultimoEvento(db, lojaDb.id, 'item_cancelado', t1, 20)).find((e) => e.details?.produto === B.nome)
    conferir(L, 'caixa (sem trocas)', 'auditoria (cash_shift_audit_events)', 'autorizou a si mesmo: grava autorizado_por e não grava solicitado_por', `${cxp.nome} / sem solicitante`, ev ? `${ev.details?.autorizado_por} / ${ev.details?.solicitado_por ?? 'sem solicitante'}` : 'nenhuma ocorrência')
  })
  await etapa('garçom cancela o pedido inteiro com a senha do caixa', async () => {
    const a = await aparelho(browser, `perm-${L}-garcom-cancela-pedido`); apars.push(a)
    await entrar(a, gar.email, gar.senha)
    const m = await fab.comPedido(1, 2)
    await abrirMesa(a, m.mesa.numero); await verComanda(a)
    await a.page.getByRole('button', { name: /Cancelar pedido/ }).click(); await sleep(900)
    const dlg = a.page.getByRole('dialog').filter({ hasText: /Cancelar pedido|cancelar o pedido/i }).last()
    const motivo = dlg.getByLabel(/Motivo/i).first()
    if (await motivo.count()) await motivo.fill('teste do robô'); else await dlg.locator('input[type=text], textarea').first().fill('teste do robô')
    await dlg.getByLabel('Senha de quem autoriza').fill(cxp.senha)
    const t1 = new Date(Date.now() - 1500)
    await dlg.getByRole('button', { name: /^Cancelar pedido$/ }).last().click()
    await sleep(3000); await fecharJanelas(a)
    const it = await fab.itens(m.mesa.id)
    conferir(L, 'garçom pede, caixa autoriza', 'cancelar pedido pela tela', 'itens vivos depois de cancelar o pedido', '0', String(it.filter((i) => i.status !== 'canceled').length), 'conta-divergente')
    const evs = (await ultimoEvento(db, lojaDb.id, 'item_cancelado', t1, 20)).filter((e) => it.some((i) => i.id === e.details?.item_id))
    conferir(L, 'garçom pede, caixa autoriza', 'auditoria (cash_shift_audit_events)', 'uma ocorrência por item, com quem autorizou e quem pediu', `2 x ${cxp.nome} / ${P.ROTULO_MODO_ABERTO}`, `${evs.length} x ${[...new Set(evs.map((e) => `${e.details?.autorizado_por} / ${e.details?.solicitado_por}`))].join(' | ')}`, 'permissao-divergente')
    const tb = await totalNoBanco(db, lojaDb, m.mesa.id)
    conferir(L, 'conta', 'gabarito x banco', 'conta da mesa zerada depois de cancelar o pedido', brl(0), brl(tb.total), 'conta-divergente')
  })
  await etapa('caixa (com trocas) move um item pela tela', async () => {
    const a = await aparelho(browser, `perm-${L}-caixa-move`); apars.push(a)
    await entrar(a, cx.email, cx.senha)
    const m = await fab.comPedido(1, 1)
    const dest = fab.livre()
    await abrirMesa(a, m.mesa.numero); await verComanda(a)
    const linha = a.page.getByRole('dialog').last().locator('div').filter({ hasText: B.nome }).filter({ has: a.page.locator('button[aria-label="Mover item para outra mesa"]') }).last()
    await linha.locator('button[aria-label="Mover item para outra mesa"]').click(); await sleep(800)
    const dlg = a.page.getByRole('dialog').filter({ hasText: 'Mover item para outra mesa' }).last()
    await dlg.getByLabel('Mesa de destino').selectOption({ label: `Mesa ${dest.numero} (livre)` })
    await dlg.getByLabel(/Motivo/).fill('teste do robô')
    await dlg.getByRole('button', { name: /^Mover/ }).last().click()
    await sleep(2500); await fecharJanelas(a)
    const noDest = (await fab.itens(dest.id)).some((i) => i.id === m.b.id)
    conferir(L, 'caixa (com trocas)', 'mover item pela tela', 'o item vai para a mesa de destino', 'mudou', noDest ? 'mudou' : 'ficou')
  })
  await etapa('gerente cancela pelo KDS (Produção)', async () => {
    const a = await aparelho(browser, `perm-${L}-gerente-kds`); apars.push(a)
    await entrar(a, ger.email, ger.senha)
    const m = await fab.comPedido(1, 1)
    await a.page.locator('aside').getByRole('button', { name: /^(Produção|Cozinha|Monitor)/ }).first().click(); await sleep(2500)
    const cartao = a.page.locator('div').filter({ hasText: new RegExp(`Mesa ${m.mesa.numero}(?!\\d)`) }).filter({ has: a.page.locator('button[aria-label="Cancelar item"]') }).last()
    // o KDS separa por local (abas "Cozinha (n)", "[SEMENTE] Bar (n)"...): procura a mesa em cada aba
    let achou = await cartao.waitFor({ timeout: 4000 }).then(() => true, () => false)
    if (!achou) {
      const abas = a.page.locator('main button').filter({ hasText: /\(\d+\)\s*$/ })
      const n = await abas.count()
      for (let i = 0; i < n && !achou; i++) { await abas.nth(i).click(); await sleep(900); achou = await cartao.waitFor({ timeout: 2500 }).then(() => true, () => false) }
    }
    if (!achou) throw new Error(`o item da mesa ${m.mesa.numero} não apareceu em nenhuma aba do KDS`)
    await cartao.locator('button[aria-label="Cancelar item"]').first().click(); await sleep(800)
    const dlg = a.page.getByRole('dialog').filter({ hasText: 'Cancelar item' }).last()
    await dlg.getByLabel(/Motivo/).fill('teste do robô KDS')
    await dlg.getByLabel('Senha de quem autoriza').fill('senha-errada-robo')
    await dlg.getByRole('button', { name: /^Cancelar item$/ }).last().click()
    conferir(L, 'gerente', 'KDS › cancelar item › senha errada', 'mensagem "Senha não confere" no KDS', 'Senha não confere', (await toast(a, /Senha não confere/)) ? 'Senha não confere' : 'sem a mensagem')
    await dlg.getByLabel('Senha de quem autoriza').fill(ger.senha)
    const t1 = new Date(Date.now() - 1500)
    await dlg.getByRole('button', { name: /^Cancelar item$/ }).last().click()
    await sleep(2500)
    const cancelados = (await fab.itens(m.mesa.id)).filter((i) => i.status === 'canceled').length
    conferir(L, 'gerente', 'KDS › cancelar item', 'um item cancelado no banco depois do cancelamento pelo KDS', '1', String(cancelados), 'conta-divergente')
    const ev = (await ultimoEvento(db, lojaDb.id, 'item_cancelado', t1, 20)).find((e) => e.details?.motivo === 'teste do robô KDS')
    conferir(L, 'gerente', 'auditoria (cash_shift_audit_events)', 'KDS: grava quem autorizou', ger.nome, String(ev?.details?.autorizado_por ?? 'nenhuma ocorrência'))
  })
  await etapa('modo Aberto cancela com a senha do gerente (e recusa a do garçom)', async () => {
    const a = await aparelho(browser, `perm-${L}-aberto-cancela`); apars.push(a)
    await entrarAberto(a, lojaDb)
    const m = await fab.comPedido(1, 1)
    await abrirMesa(a, m.mesa.numero)
    let dlg = await abrirCancelar(a, B.nome)
    await dlg.getByLabel('Senha de quem autoriza').fill(gar.senha)
    await dlg.getByRole('button', { name: /^Cancelar( \d+)?( item)?$/ }).last().click()
    conferir(L, 'Aberto', 'cancelar item › senha do garçom', 'mensagem "não pode cancelar"', 'não pode cancelar', (await toast(a, /não pode cancelar/)) ? 'não pode cancelar' : 'sem a mensagem')
    await dlg.getByLabel('Senha de quem autoriza').fill(ger.senha)
    const t1 = new Date(Date.now() - 1500)
    await dlg.getByRole('button', { name: /^Cancelar( \d+)?( item)?$/ }).last().click()
    await sleep(2500); await fecharJanelas(a)
    const ev = (await ultimoEvento(db, lojaDb.id, 'item_cancelado', t1, 20)).find((e) => e.details?.produto === B.nome)
    conferir(L, 'Aberto', 'auditoria (cash_shift_audit_events)', 'Aberto + senha do gerente: autorizou o gerente, solicitante com o rótulo do modo Aberto (Aberto não tem nome)', `${ger.nome} / ${P.ROTULO_MODO_ABERTO}`, ev ? `${ev.details?.autorizado_por} / ${ev.details?.solicitado_por ?? 'sem solicitante'}` : 'nenhuma ocorrência')
    void dlg
  })
  for (const a of apars) await a.d.ctx.close().catch(() => {})
  for (const a of apars) a.prot.salvar(`tela-${L}-${a.nome}`)
  await pr.db.end()
}


// ---- Execução ----
function gravarSaidas() {
  const lista = ordenarFalhas(falhas)
  fs.writeFileSync(path.join(SAIDA, 'falhas-permissoes.md'), formatarListaFalhas(lista, { visitas: passos.length, telas: new Set(passos.map((p) => p.passo)).size, logins: 5 }))
  fs.writeFileSync(path.join(SAIDA, 'passos-permissoes.json'), JSON.stringify(passos, null, 1))
  fs.writeFileSync(path.join(SAIDA, 'matriz-observada.json'), JSON.stringify({ obs, infos, falhas }, null, 1))
  const resumo = { rodada: ID_RODADA, conferencias: passos.length, ok: passos.filter((p) => p.ok).length, furos: falhas.filter((f) => f.gravidade === 1).length, divergencias: falhas.filter((f) => f.gravidade === 2).length, minutos: Math.round((Date.now() - t0) / 60000) }
  fs.writeFileSync(path.join(SAIDA, 'resumo-permissoes.json'), JSON.stringify(resumo, null, 1))
  return resumo
}
const t0 = Date.now()
const outras = (loja: { slug: string }) => {
  const o = logins.find((x) => x.tipo === 'loja' && x.cargo === 'gerente' && x.slug !== loja.slug)!
  return { gerente: o.senha }
}
if (FASE.includes('rpc')) {
  const rs = await Promise.allSettled(lojasAlvo.map((l) => faseRpc(l, outras(l))))
  rs.forEach((r, i) => {
    if (r.status !== 'rejected') return
    const msg = String((r.reason as Error).message ?? r.reason)
    progresso(`fase RPC ${lojasAlvo[i].rotulo} abortou: ${(r.reason as Error).stack ?? r.reason}`)
    falhas.push({ tipo: 'execucao', gravidade: 2, loja: lojasAlvo[i].rotulo, cargo: 'robô', tamanho: 'pc', tela: 'fase RPC', passo: 'fase RPC inteira', esperado: 'fase executada até o fim', mostrado: `abortou: ${msg}`, print: '' })
  })
  gravarSaidas()
}
if (FASE.includes('tela')) {
  const browser = await chromium.launch(process.env.ROBO_CANAL ? { channel: process.env.ROBO_CANAL } : undefined)
  for (const loja of lojasAlvo) {
    progresso(`=== tela ${loja.rotulo} ===`)
    try { await faseTela(browser, loja) } catch (e) {
      progresso(`fase tela ${loja.rotulo} abortou: ${(e as Error).stack}`)
      falhas.push({ tipo: 'execucao', gravidade: 2, loja: loja.rotulo, cargo: 'robô', tamanho: 'pc', tela: 'fase tela', passo: 'fase tela inteira', esperado: 'fase executada até o fim', mostrado: `abortou: ${(e as Error).message}`, print: '' })
    }
    gravarSaidas()
  }
  await browser.close()
}
for (const loja of lojasAlvo) await limparFixtures(CURTO[loja.slug]).catch(() => {})
console.log(JSON.stringify(gravarSaidas()))
process.exit(falhas.length ? 1 : 0)
