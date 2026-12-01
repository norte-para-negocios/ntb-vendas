// Leitura da cópia local (SÓ SELECT) para o robô da conta do salão (ticket 16): produtos de teste, mesas livres, itens gravados.
// Fala só com 127.0.0.1:54430. A senha do banco vem de .local-data/env e nunca é impressa. As únicas ESCRITAS do ticket 16 na cópia são
// as que o próprio app faz pela tela e pelo RPC público (create_order_secure); o robô não faz INSERT/UPDATE por aqui (exceção única e
// declarada: envelhecer o pedido pending do achado conhecido, ver conta.mts).
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'
import { PORTA_PG_LOCAL, exigirCopiaLimpa } from './base.ts'
import type { LinhaGab, Horario, OpcaoGab } from './conta-gabarito.ts'
import { centavosDeReais, escolhaDeMaquininha } from './conta-gabarito.ts'

export async function conectar(raiz: string, escrita = false) {
  const env = fs.readFileSync(path.join(raiz, '.local-data', 'env'), 'utf8')
  const senha = env.match(/^POSTGRES_PASSWORD=(.*)$/m)?.[1]?.trim()
  if (!senha) throw new Error('.local-data/env sem POSTGRES_PASSWORD')
  // Pool: conexão parada cai sozinha e é refeita na próxima consulta (um Client único morria em rodada longa)
  const c = new pg.Pool({ host: '127.0.0.1', port: PORTA_PG_LOCAL, user: 'supabase_admin', password: senha, database: 'ntb_vendas', max: 3, idleTimeoutMillis: 20000, options: escrita ? undefined : '-c default_transaction_read_only=on' })
  c.on('error', () => {})
  try { await exigirCopiaLimpa((sql) => c.query(sql)) } catch (e) { await c.end().catch(() => {}); throw e }
  return c
}
export type Banco = Awaited<ReturnType<typeof conectar>>

export type OpcaoEscolhida = { grupo: string; nome: string; acrescimoCent: number; regra: 'soma' | 'maior' }
export type ProdutoTeste = {
  id: string; nome: string; destino: string; precoCent: number; promoCent: number | null; horarios: Horario[]; escolhas: OpcaoEscolhida[]
}
export type LojaTeste = { id: string; slug: string; nome: string; taxaConfig: unknown; cobraTaxa: boolean; fusoHorario: string; /** stores.maquininhas (migration 195); vazio = loja sem escolha de maquininha. */ maquininhas: string[] }

export async function lerLoja(db: Banco, slug: string): Promise<LojaTeste> {
  const r = (await db.query('select id, slug, name, config, maquininhas from public.stores where slug = $1', [slug])).rows[0]
  if (!r) throw new Error(`loja ${slug} não existe na cópia`)
  const tz = (await db.query('select timezone from public.price_schedules where store_id = $1 limit 1', [r.id])).rows[0]?.timezone ?? 'America/Bahia'
  return { id: r.id, slug: r.slug, nome: r.name, taxaConfig: r.config?.service_fee_rate, cobraTaxa: !!r.config?.charge_service_fee, fusoHorario: tz, maquininhas: r.maquininhas ?? [] }
}

/** Quantos pagamentos de cartão o robô já lançou em cada loja (alterna entre as maquininhas da loja, ver escolhaDeMaquininha). */
const cartoesLancados = new Map<string, number>()
/** Escolha da maquininha para o PRÓXIMO pagamento de cartão desta loja. */
export function proximaMaquininha(loja: LojaTeste) {
  const n = cartoesLancados.get(loja.id) ?? 0
  cartoesLancados.set(loja.id, n + 1)
  return escolhaDeMaquininha(loja.maquininhas, n)
}

/** Agora no fuso da loja (dia da semana 0=domingo e minutos), para o gabarito achar o preço por horário. */
export function agoraNoFuso(fuso: string, quando = new Date()) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: fuso, hour12: false, weekday: 'short', hour: '2-digit', minute: '2-digit' }).formatToParts(quando)
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? ''
  const DOW: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
  return { dia: DOW[g('weekday')] ?? 0, minutos: (Number(g('hour')) % 24) * 60 + Number(g('minute')) }
}

async function horariosDe(db: Banco, lojaId: string, produtoId: string, categoriaId: string | null): Promise<Horario[]> {
  const rs = (await db.query(
    `select days, time_from::text de, time_until::text ate, price, discount_percent from public.price_schedules
      where store_id = $1 and active and (product_id = $2 or (category_id is not null and category_id = $3))`, [lojaId, produtoId, categoriaId])).rows
  return rs.map((h: any) => ({ dias: h.days, de: h.de.slice(0, 5), ate: h.ate.slice(0, 5), precoCent: h.price != null ? centavosDeReais(h.price) : null, descontoPct: h.discount_percent != null ? Number(h.discount_percent) : null }))
}

const BASE_PRODUTO = `p.id, p.name, p.destination, p.price, p.promo_price, p.category_id`
const SO_ATIVOS = `p.available and not p.sold_out and p.price > 0 and p.fee_type is null and p.store_id = $1
  and p.name ~ '^[A-Za-zÀ-ú0-9 ]{4,28}$'
  and (select count(*) from public.products x where x.store_id = p.store_id and x.name = p.name) = 1
  and exists (select 1 from public.categories c where c.id = p.category_id and c.available_from is null and c.available_until is null and c.available_days is null)`

async function montar(db: Banco, loja: LojaTeste, r: any, escolhas: OpcaoEscolhida[] = []): Promise<ProdutoTeste> {
  return {
    id: r.id, nome: r.name, destino: r.destination, precoCent: centavosDeReais(r.price), promoCent: r.promo_price != null ? centavosDeReais(r.promo_price) : null,
    horarios: await horariosDe(db, loja.id, r.id, r.category_id), escolhas,
  }
}

/** Produto simples (sem grupo de opção) do destino, o k-ésimo mais barato acima de R$ 5, para variar de loja para loja. */
export async function produtoSimples(db: Banco, loja: LojaTeste, destino: 'kitchen' | 'bar', k = 4): Promise<ProdutoTeste> {
  const r = (await db.query(
    `select ${BASE_PRODUTO} from public.products p where ${SO_ATIVOS} and p.destination = $2 and p.price >= 5
       and not exists (select 1 from public.product_option_groups g where g.product_id = p.id)
       and not exists (select 1 from public.price_schedules s where s.active and (s.product_id = p.id or s.category_id = p.category_id))
     order by p.price, p.name offset $3 limit 1`, [loja.id, destino, k])).rows[0]
  if (!r) throw new Error(`sem produto simples ${destino} em ${loja.slug}`)
  return montar(db, loja, r)
}

/** Produto só com grupos NÃO obrigatórios e pelo menos um adicional pago (sem variante nem regra "maior"): escolhe o 1º pago. */
export async function produtoComOpcional(db: Banco, loja: LojaTeste): Promise<ProdutoTeste> {
  const r = (await db.query(
    `select ${BASE_PRODUTO} from public.products p where ${SO_ATIVOS}
       and not exists (select 1 from public.product_option_groups g where g.product_id = p.id and (g.required or g.price_rule = 'max'))
       and exists (select 1 from public.product_option_groups g join public.product_options o on o.group_id = g.id where g.product_id = p.id and o.price_delta > 0 and o.available is not false and o.variants is null and o.name ~ '^[A-Za-zÀ-ú0-9 +]{3,28}$')
       and not exists (select 1 from public.price_schedules s where s.active and (s.product_id = p.id or s.category_id = p.category_id))
     order by p.price, p.name limit 1`, [loja.id])).rows[0]
  if (!r) return produtoComOpcionalObrigatorio(db, loja)
  const o = (await db.query(
    `select g.name grupo, o.name, o.price_delta from public.product_option_groups g join public.product_options o on o.group_id = g.id
      where g.product_id = $1 and o.price_delta > 0 and o.available is not false and o.variants is null and o.name ~ '^[A-Za-zÀ-ú0-9 +]{3,28}$' order by g."order", o."order" limit 1`, [r.id])).rows[0]
  return montar(db, loja, r, [{ grupo: o.grupo, nome: o.name, acrescimoCent: centavosDeReais(o.price_delta), regra: 'soma' }])
}

/** Produto da semente da ZZ pelo nome (preço por horário, promoção, pizza com opcionais). */
export async function produtoPorNome(db: Banco, loja: LojaTeste, nome: string, escolhas: { grupo: string; nome: string }[] = []): Promise<ProdutoTeste> {
  const r = (await db.query(`select ${BASE_PRODUTO} from public.products p where p.store_id = $1 and p.name = $2`, [loja.id, nome])).rows[0]
  if (!r) throw new Error(`produto "${nome}" não existe em ${loja.slug}`)
  const esc: OpcaoEscolhida[] = []
  for (const e of escolhas) {
    const o = (await db.query(
      `select o.price_delta, g.price_rule from public.product_option_groups g join public.product_options o on o.group_id = g.id where g.product_id = $1 and g.name = $2 and o.name = $3`, [r.id, e.grupo, e.nome])).rows[0]
    if (!o) throw new Error(`opção ${e.grupo}/${e.nome} não existe em ${nome}`)
    esc.push({ grupo: e.grupo, nome: e.nome, acrescimoCent: centavosDeReais(o.price_delta), regra: o.price_rule === 'max' ? 'maior' : 'soma' })
  }
  return montar(db, loja, r, esc)
}

/** Mesas livres que só existem uma vez (sem conta aguardando de mesmo número), as `n` de menor número a partir de `desde`. */
export async function mesasLivres(db: Banco, loja: LojaTeste, n: number, desde = 1): Promise<{ id: string; numero: number }[]> {
  const rs = (await db.query(
    `select t.id, t.number from public.tables t where t.store_id = $1 and t.status = 'available' and not t.standby and t.number >= $2
        and (select count(*) from public.tables x where x.store_id = t.store_id and x.number = t.number and not (x.standby and x.status = 'closed')) = 1 order by t.number limit $3`, [loja.id, desde, n])).rows
  if (rs.length < n) throw new Error(`faltam mesas livres em ${loja.slug}`)
  return rs.map((r: any) => ({ id: r.id, numero: r.number }))
}

export function linhaGab(p: ProdutoTeste, quantidade: number, cancelado = false): LinhaGab {
  const opcoes: OpcaoGab[] = p.escolhas.map((e) => ({ grupo: e.grupo, acrescimoCent: e.acrescimoCent, regra: e.regra }))
  return { produto: { precoCent: p.precoCent, promoCent: p.promoCent, horarios: p.horarios }, quantidade, opcoes, cancelado }
}

export type ItemGravado = { id: string; productId: string; nome: string; quantidade: number; status: string; precoCent: number; opcoes: any; orderId: string; pedidoStatus: string; pedidoCriado: string }
/** Itens de todos os pedidos ainda abertos de uma linha de mesa (mesa física ou conta aguardando). */
export async function itensDaMesa(db: Banco, mesaId: string): Promise<ItemGravado[]> {
  const rs = (await db.query(
    `select i.id, i.product_id, p.name, i.quantity, i.status, i.price_at_time, i.selected_options, o.id order_id, o.status pstatus, o.created_at::text criado
       from public.orders o join public.order_items i on i.order_id = o.id left join public.products p on p.id = i.product_id
      where o.table_id = $1 and o.status in ('pending','accepted','preparing') order by o.created_at, i.created_at`, [mesaId])).rows
  return rs.map((r: any) => ({ id: r.id, productId: r.product_id, nome: r.name, quantidade: r.quantity, status: r.status, precoCent: centavosDeReais(r.price_at_time), opcoes: r.selected_options, orderId: r.order_id, pedidoStatus: r.pstatus, pedidoCriado: r.criado }))
}

export async function linhaDaMesa(db: Banco, mesaId: string) {
  return (await db.query('select id, number, status, standby, standby_de, service_fee_removed, current_host_name from public.tables where id = $1', [mesaId])).rows[0]
}
export async function contasDaMesaFisica(db: Banco, lojaId: string, numero: number) {
  return (await db.query('select id, number, status, standby, standby_de from public.tables where store_id = $1 and number = $2 order by standby, created_at', [lojaId, numero])).rows
}
export async function pagamentoDaMesa(db: Banco, mesaId: string) {
  return (await db.query(
    `select o.id, o.status, o.payment_method, o.payment_details, o.total, o.created_at::text criado from public.orders o where o.table_id = $1 and o.status = 'delivered' order by o.created_at desc`, [mesaId])).rows
}
export async function contarNotas(db: Banco, lojaId: string): Promise<number> {
  return Number((await db.query('select count(*) c from public.fiscal_notas where store_id = $1', [lojaId])).rows[0].c)
}

/** Plano B (Sertão): produto cujos grupos são obrigatórios de escolha única (a 1ª opção já vem marcada) ou opcionais; sem variante nem regra "maior".
 *  Escolhe a 1ª opção de cada grupo obrigatório e, num grupo opcional, a 1ª paga. Exige ao menos um adicional pago na conta. */
async function produtoComOpcionalObrigatorio(db: Banco, loja: LojaTeste): Promise<ProdutoTeste> {
  const cands = (await db.query(
    `select ${BASE_PRODUTO} from public.products p where ${SO_ATIVOS}
       and exists (select 1 from public.product_option_groups g where g.product_id = p.id)
       and not exists (select 1 from public.product_option_groups g where g.product_id = p.id and (g.price_rule = 'max' or (g.required and g.type <> 'single') or (not g.required and g.type = 'multiple' and g.max_select is not null and g.max_select < 1)))
       and not exists (select 1 from public.product_option_groups g join public.product_options o on o.group_id = g.id where g.product_id = p.id and o.variants is not null)
       and not exists (select 1 from public.price_schedules s where s.active and (s.product_id = p.id or s.category_id = p.category_id))
     order by p.price, p.name limit 40`, [loja.id])).rows
  for (const r of cands) {
    const gs = (await db.query(`select id, name, type, required from public.product_option_groups where product_id = $1 order by "order"`, [r.id])).rows
    const esc: OpcaoEscolhida[] = []
    let ok = true
    for (const g of gs) {
      const os = (await db.query(`select name, price_delta from public.product_options where group_id = $1 and available is not false order by "order"`, [g.id])).rows
      if (!os.length) { if (g.required) ok = false; continue }
      const escolhida = g.required ? os[0] : os.find((o: any) => Number(o.price_delta) > 0)
      if (!escolhida) continue
      if (!/^[A-Za-zÀ-ú0-9 +\-]{3,40}$/.test(escolhida.name) || os.filter((o: any) => o.name.includes(escolhida.name) || escolhida.name.includes(o.name)).length > 1) { if (g.required) ok = false; continue }
      esc.push({ grupo: g.name, nome: escolhida.name, acrescimoCent: centavosDeReais(escolhida.price_delta), regra: 'soma' })
    }
    if (ok && esc.some((e) => e.acrescimoCent > 0)) return montar(db, loja, r, esc)
  }
  throw new Error(`sem produto com opcional pago em ${loja.slug}`)
}
