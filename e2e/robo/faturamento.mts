// Robô dos RELATÓRIOS e do FATURAMENTO do Norte Vendas (ticket 20): entra na cópia local como dono de cada loja (Sertão, ODARA, ZZ), lê as telas Resumo, Histórico,
// Relatórios, Exceções e Notas fiscais, baixa o Excel e o PDF, e compara tudo com o GABARITO (fat-gabarito.ts: conta independente direto nas tabelas da cópia,
// sem RPC nem lib do Vendas). Diferenças NÃO são corrigidas: vão para a lista de falhas (ticket 25), com a decomposição (qual dia, conta ou produto puxa a diferença).
// Só LÊ as telas. As únicas ESCRITAS são o cenário da fase `cenario` (pedido pending antigo pago hoje + emissão de nota bloqueada), feitas só na cópia local (desfeitas pelo resetar).
// Uso: npm run robo:faturamento   (saída em .local-data/robo/<rodada>/). Filtros: ROBO_LOJA=zz,odara,sertao ; ROBO_FASE=cenario,hist,rel,dias,resumo,exc,arq,notas ;
//      ROBO_MARCA=<ISO>, senão a hora do restore (ntb_local.copia_limpa) (a partir daí o que mudou no banco foi feito pelo robô da conta: o pagamento vale a hora da última atualização).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chromium, type Page } from 'playwright'
// @ts-ignore .mjs do portão de deploy, reaproveitado
import { Dispositivo, sleep } from '../../scripts/e2e/lib/dispositivo.mjs'
import ExcelJS from 'exceljs'
import { verificarTravaLocal, protegerNavegador } from './trava.ts'
import { lerEnvLocal, valorEnv, ORIGEM_API_LOCAL } from './base.ts'
import { TAMANHOS } from './visitas.ts'
import { formatarListaFalhas, ordenarFalhas, type Falha } from './relatorio.ts'
import * as G from './fat-gabarito.ts'
import * as D from './fat-dados.ts'
import * as T from './fat-telas.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
function sair(msg: string, codigo = 2): never { console.error(`ROBÔ RECUSOU RODAR: ${msg}`); process.exit(codigo) }

// ---- 1) Trava do ticket 14 ----
const trava = verificarTravaLocal(RAIZ)
if (!trava.ok) sair(trava.motivo)
const ORIGEM = trava.origem

// ---- 2) Logins (lidos aqui dentro, nunca impressos) ----
type Login = { ident: string; senha: string; tipo: string; slug: string }
const logins: Login[] = []
for (const l of fs.readFileSync(path.join(RAIZ, '.local-data', 'logins.txt'), 'utf8').split('\n')) {
  const m = l.match(/^(\S+)\s+(\S+)\s+tipo=(\w+)\s+loja=(\S+)/)
  if (m) logins.push({ ident: m[1], senha: m[2], tipo: m[3], slug: m[4] })
}
const donoDe = (slug: string) => logins.find((x) => x.tipo === 'loja' && x.slug === slug && x.ident.startsWith('dono.')) ?? sair(`sem login dono em ${slug}`)
const ANON = valorEnv(lerEnvLocal(RAIZ) ?? '', 'NEXT_PUBLIC_SUPABASE_ANON_KEY') ?? sair('.env.local sem NEXT_PUBLIC_SUPABASE_ANON_KEY')

const LOJAS: Record<string, { slug: string; rotulo: string }> = {
  zz: { slug: 'zz-norte-erp-lab-nao-e-cliente', rotulo: 'ZZ' },
  odara: { slug: 'odara-beach', rotulo: 'ODARA' },
  sertao: { slug: 'sertao-vai-virar-mar', rotulo: 'Sertão' },
}
const lojasAlvo = (process.env.ROBO_LOJA ? process.env.ROBO_LOJA.split(',') : Object.keys(LOJAS)).map((k) => LOJAS[k] ?? sair(`loja desconhecida: ${k}`))
const FASES = new Set((process.env.ROBO_FASE ?? 'cenario,hist,rel,dias,resumo,exc,arq,notas').split(','))
/** Hora do restore da cópia: o que mudou depois foi feito pelos robôs. ROBO_MARCA=<ISO> manda; sem ela vale a marca "cópia limpa" do restore (lida do banco ao conectar). */
let MARCA = process.env.ROBO_MARCA ?? ''
const ID_RODADA = process.env.ROBO_RODADA ?? new Date().toISOString().replace(/[:.]/g, '-')
const SAIDA = path.join(RAIZ, '.local-data', 'robo', ID_RODADA)
fs.mkdirSync(path.join(SAIDA, 'prints'), { recursive: true })
fs.mkdirSync(path.join(SAIDA, 'arquivos'), { recursive: true })
const progresso = (m: string) => { fs.appendFileSync(path.join(SAIDA, 'progresso.log'), `${new Date().toISOString().slice(11, 19)} ${m}\n`); console.log(m) }
const slugArq = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()
const brl = (c: number | null | undefined) => (c == null ? '—' : `R$ ${G.brl(c)}`)
const dataBR = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`
const isoDeBR = (br: string) => `${br.slice(6, 10)}-${br.slice(3, 5)}-${br.slice(0, 2)}`
const HOJE = G.diaSP(new Date().toISOString())

// ---- 3) Registro das conferências ----
type Passo = { loja: string; tela: string; passo: string; esperado: string; mostrado: string; ok: boolean; explicacao?: string }
const passos: Passo[] = []
const falhas: Falha[] = []
const regras: string[] = [] // diferenças com explicação de regra (não são falha)
const erros: string[] = []
const lista = (xs: string[], max = 8) => (xs.length <= max ? xs.join('; ') : `${xs.slice(0, max).join('; ')}; (+${xs.length - max})`)
function comparar(loja: string, tela: string, passo: string, esperado: string, mostrado: string, extra: { decomp?: string; explicacao?: string; print?: string; gravidade?: 1 | 2 | 3 } = {}) {
  const norm = (x: string) => { const m = x.match(/^(\d+) (?:[^\d]*? )?(diferen(?:tes|ças)|faltando|a mais)$/); return m ? `${m[1]} ${m[2].startsWith('diferen') ? 'dif' : m[2]}` : x }
  const ok = norm(esperado) === norm(mostrado)
  passos.push({ loja, tela, passo, esperado, mostrado, ok, explicacao: !ok ? extra.explicacao : undefined })
  if (ok) { progresso(`ok [${loja}] ${tela}: ${passo}`); return }
  if (extra.explicacao) { regras.push(`[${loja}] ${tela}: ${passo}: esperado ${esperado}; mostrado ${mostrado}. Explicação de regra: ${extra.explicacao}${extra.decomp ? ` | ${extra.decomp}` : ''}`); progresso(`regra [${loja}] ${tela}: ${passo}`); return }
  falhas.push({ tipo: 'conta-divergente', gravidade: extra.gravidade ?? 1, loja, cargo: 'dono', tamanho: 'pc', tela, passo, esperado, mostrado: extra.decomp ? `${mostrado} | Decomposição: ${extra.decomp}` : mostrado, print: extra.print ?? '' })
  progresso(`  DIVERGÊNCIA [${loja}] ${tela}: ${passo}: esperado ${esperado} | mostrado ${mostrado}${extra.decomp ? ` | ${extra.decomp}` : ''}`)
}
/** O app agrupa o mesmo produto com as mesmas opções em qualquer ordem (assinatura ordenada, analiseVendas.ts) e mostra o nome do 1o item visto: compara pela chave ordenada. */
const chaveNome = (n: string) => { const m = n.match(/^(.*) \((.*)\)$/); return m ? `${m[1]} (${m[2].split(', ').sort().join(', ')})` : n }
/** Contas com pedidos em dias diferentes: a busca por dia do Relatório carrega só parte da conta e ela aparece inteira em cada dia (o mês e o Histórico juntam). */
const atravessaDias = (dd: Dados) => dd.contas.filter((c) => c.pedidoIds.length > 1 && new Set(c.pedidoIds.map((id) => G.diaSP(dd.pedidos.find((p) => p.id === id)!.criadoEm))).size > 1)
const descAtravessa = (dd: Dados, c: G.Conta) => `${descConta(c)} com pedidos em ${[...new Set(c.pedidoIds.map((id) => dataBR(G.diaSP(dd.pedidos.find((p) => p.id === id)!.criadoEm))))].join(' e ')}`
const itensDeZeradas = (cs: G.Conta[]) => { const z = cs.filter((c) => !c.vendida); return { n: z.length, itens: z.reduce((s, c) => s + c.itens.reduce((q, i) => q + i.qtd, 0), 0) } }
const decZeradas = (cs: G.Conta[]) => { const z = itensDeZeradas(cs); return z.n ? `a planilha/PDF soma também os itens de ${z.n} contas zeradas (cortesia ou tudo cancelado): ${z.itens} itens; a tela de Relatórios conta só as contas com valor` : undefined }
const meioCent = (fat: number, n: number) => n > 0 && (2 * fat) % n === 0 && ((2 * fat) / n) % 2 === 1
const EXPL_MEIO = 'o app calcula o ticket em reais com ponto flutuante: quando a divisão cai exatamente em meio centavo, Math.round(x*100) arredonda para baixo (ex.: 38,425 vira 38,42) e o gabarito em centavos inteiros arredonda para cima'

// ---- 4) Aparelho e navegação ----
type Ap = Awaited<ReturnType<typeof aparelho>>
async function aparelho(browser: Awaited<ReturnType<typeof chromium.launch>>, nome: string) {
  const d = await new Dispositivo(browser, nome, { viewport: TAMANHOS.pc, baseUrl: ORIGEM }).iniciar()
  await d.ctx.addInitScript('window.__name = window.__name || ((f) => f)')
  const prot = await protegerNavegador(d.ctx, RAIZ, ID_RODADA, ORIGEM)
  d.page.setDefaultTimeout(90000)
  return { d, page: d.page as Page, prot, nome }
}
async function entrar(a: Ap, lg: Login) {
  const { d, page } = a
  for (let t = 1; ; t++) {
    try {
      await d.ir('/loja')
      await page.waitForSelector('input[autocomplete=username]', { timeout: 120000 })
      await d.tentarLogin(lg.ident, lg.senha)
      await page.locator('h2:visible, header h1:visible').first().waitFor({ timeout: 120000 })
      break
    } catch (e) { if (t >= 2) throw e }
  }
  await sleep(1500)
  await d.irArea('Administração')
  await sleep(1500)
}
const txt = (page: Page) => page.locator('main').innerText()
const tabela = (page: Page) => page.locator('main').evaluate((m) => (m as HTMLElement).innerText)
/** Espera o texto da tela parar de mudar (3 leituras iguais) e sem "carregando". */
async function estavel(page: Page, extra?: (t: string) => boolean, tentativas = 80): Promise<string> {
  let ant = ''
  let iguais = 0
  let t = ''
  for (let i = 0; i < tentativas && iguais < 3; i++) {
    await page.waitForTimeout(450)
    t = await txt(page).catch(() => '')
    const pronto = !/carregando…|Carregando…/.test(t) && (!extra || extra(t))
    iguais = pronto && t === ant ? iguais + 1 : 0
    ant = t
  }
  return t
}
async function abrirAba(a: Ap, aba: string) {
  const tab = a.page.getByRole('tab', { name: new RegExp(`^${aba}$`) })
  await tab.first().click()
  await sleep(600)
}
async function print(a: Ap, nome: string) { const f = `prints/${slugArq(nome)}.png`; await a.page.screenshot({ path: path.join(SAIDA, f) }).catch(() => {}); return f }

// ---- 5) Dados e gabarito de uma loja ----
type Dados = { lojaDb: D.LojaFat; pedidos: G.PedidoGab[]; contas: G.Conta[]; notas: D.NotaGab[] }
async function carregar(db: D.Banco, slug: string): Promise<Dados> {
  const lojaDb = (await D.lerLojas(db)).find((l) => l.slug === slug)!
  const pedidos = await D.lerPedidos(db, lojaDb.id)
  // o que o robô da conta pagou depois da MARCA: o pagamento vale a hora da última atualização (o resto vale o dia em que o pedido foi aberto)
  for (const p of pedidos) if (p.status === 'delivered' && p.atualizadoEm && p.atualizadoEm >= MARCA && !p.pagamento?.pagoEm) p.pagoEmConhecido = p.atualizadoEm
  return { lojaDb, pedidos, contas: G.montarContas(pedidos, lojaDb.loja), notas: await D.lerNotas(db, lojaDb.id) }
}
const meses = (cs: G.Conta[]) => [...G.faturamentoPorMes(G.faturamentoPorDia(cs)).keys()].sort()
const ultimoDiaDoMes = (m: string) => { const [a, mm] = m.split('-').map(Number); return new Date(Date.UTC(a, mm, 0)).toISOString().slice(0, 10) }
const descConta = (c: G.Conta) => `${G.dataHoraSP(c.abertoEm)} ${c.tipo === 'counter' ? 'Balcão' : `Mesa ${c.mesaNumero ?? '?'}`} ${brl(c.valorCent)} (pedido ${c.principalId.slice(0, 8)})`

// ---------------------------------------------------------------- FASE cenario ----
// Escreve SÓ na cópia local: (a) venda paga HOJE num pedido pending aberto há 3 dias (achado conhecido: create_order_secure reaproveita o pending), (b) pedido
// normal pago hoje, e (c) na ZZ, emissão de nota pedida à rota real com a trava ligada (a nota deve nascer "não emitida").
async function rpc(nome: string, corpo: unknown) {
  const r = await fetch(`${ORIGEM_API_LOCAL}/rest/v1/rpc/${nome}`, { method: 'POST', headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })
  return { status: r.status, corpo: await r.json().catch(() => null) as any }
}
async function cenario(loja: { slug: string; rotulo: string }) {
  const w = await D.conectar(RAIZ, true)
  const r = (q: string, p: unknown[] = []) => w.query(q, p).then((x) => x.rows)
  try {
    const lojaDb = (await r('select id, config from public.stores where slug = $1', [loja.slug]))[0]
    const prod = (await r(`select p.id, p.price from public.products p where p.store_id = $1 and p.available and not p.sold_out and p.price > 0 and p.fee_type is null and p.promo_price is null
        and not exists (select 1 from public.product_option_groups g where g.product_id = p.id and g.required) and not exists (select 1 from public.price_schedules s where s.store_id = p.store_id and (s.product_id = p.id or s.category_id = p.category_id))
        and p.category_id in (select c.id from public.categories c where c.available_from is null and c.available_until is null and c.available_days is null) order by p.price limit 1`, [lojaDb.id]))[0]
    const mesas = await r(`select t.id, t.number from public.tables t where t.store_id = $1 and t.status = 'available' and not exists (select 1 from public.orders o where o.table_id = t.id and o.status not in ('delivered','canceled'))
        and not exists (select 1 from public.orders o where o.table_id = t.id and o.created_at > now() - interval '2 days') order by t.number desc limit 2`, [lojaDb.id])
    if (!prod || mesas.length < 2) { erros.push(`${loja.rotulo}: sem produto simples ou mesas livres para o cenário`); return }
    const item = { product_id: prod.id, quantity: 1, notes: '', option_ids: [] as string[] }
    const payload = (mesaId: string) => ({ p_table_id: mesaId, p_store_id: lojaDb.id, p_order_type: 'table', p_customer_name: null, p_items: [item], p_added_by_role: 'garcom', p_added_by_name: 'Robô faturamento' })
    const preco = Math.round(Number(prod.price) * 100)
    const total = preco + Math.round(preco * 0.1)
    const pagar = (mesaId: string) => rpc('close_table_orders_v2', { p_table_id: mesaId, p_payment_method: 'PIX', p_payment_details: { total: total / 100, methods: [{ method: 'PIX', amount: total / 100 }], payment_id: crypto.randomUUID(), operador_nome: 'Robô faturamento', emitir_nota: true } })
    // (a) pending reaproveitado
    await rpc('create_order_secure', payload(mesas[0].id))
    const velho = (await r('select id from public.orders where table_id = $1 and status = $2 order by created_at desc limit 1', [mesas[0].id, 'pending']))[0]
    await w.query(`update public.orders set created_at = now() - interval '3 days' where id = $1`, [velho.id])
    await rpc('create_order_secure', payload(mesas[0].id)) // reaproveita o pending antigo: o item de hoje cai no pedido de 3 dias atrás
    const p1 = await pagar(mesas[0].id)
    // (b) pedido normal, pago hoje
    await rpc('create_order_secure', payload(mesas[1].id))
    const p2 = await pagar(mesas[1].id)
    progresso(`cenário ${loja.rotulo}: pending antigo pago (HTTP ${p1.status}, mesa ${mesas[0].number}), pedido normal pago (HTTP ${p2.status}, mesa ${mesas[1].number}); pedido antigo ${String(velho.id).slice(0, 8)}`)
    // (c) emissão de nota na ZZ: configuração FALSA só na cópia local (desfeita pelo resetar); a rota real grava a nota como "não emitida"
    if (loja.slug.startsWith('zz-')) {
      await w.query(`insert into public.store_fiscal_config (store_id, ambiente, modelo_emissao_automatica, nfce_serie) values ($1,'homologacao','nfce',1) on conflict (store_id) do update set ambiente='homologacao', modelo_emissao_automatica='nfce', nfce_serie=1`, [lojaDb.id])
      await w.query(`insert into public.store_fiscal_config_secrets (store_id, csc_homologacao, cscid_homologacao) values ($1,'CSC-FALSO','1') on conflict (store_id) do update set csc_homologacao='CSC-FALSO', cscid_homologacao='1'`, [lojaDb.id])
      await w.query(`insert into public.store_fiscal_certificates (store_id, file_path, original_filename) values ($1,'falso/falso.pfx','falso.pfx')`, [lojaDb.id]).catch(() => {})
      await w.query(`insert into public.store_fiscal_certificate_secrets (store_id, password) values ($1,'falsa') on conflict (store_id) do update set password='falsa'`, [lojaDb.id])
      const ped = (await r('select id from public.orders where table_id = $1 and status = $2 order by created_at limit 1', [mesas[1].id, 'delivered']))[0]
      const resp = await fetch(`${ORIGEM}/api/fiscal/emitir`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ storeId: lojaDb.id, orderId: ped.id }) })
      progresso(`cenário ZZ: /api/fiscal/emitir -> HTTP ${resp.status} ${(await resp.text()).slice(0, 160)}`)
    }
  } finally { await w.end() }
}

// ---------------------------------------------------------------- FASE hist ----
type LinhaTela = T.LinhaHistorico
async function lerHistoricoCompleto(a: Ap): Promise<{ kpis: ReturnType<typeof T.lerKpisHistorico>; linhas: LinhaTela[] }> {
  const t0 = await estavel(a.page, (t) => /Faturamento total/.test(t) && /registros/.test(t))
  const kpis = T.lerKpisHistorico(t0)
  const linhas: LinhaTela[] = []
  for (let guarda = 0; guarda < 400; guarda++) {
    const t = await txt(a.page)
    linhas.push(...T.lerLinhasHistorico(t))
    const pg = t.match(/Página (\d+) de (\d+)/)
    if (!pg || Number(pg[1]) >= Number(pg[2])) break
    await a.page.getByRole('button', { name: 'Próxima' }).click()
    for (let i = 0; i < 40; i++) { await a.page.waitForTimeout(60); if ((await txt(a.page)).includes(`Página ${Number(pg[1]) + 1} de`)) break }
  }
  return { kpis, linhas }
}
const chaveTela = (l: LinhaTela) => `${l.dataHora}|${l.tipo}|${l.cliente}|${l.itens}|${l.centavos}`
const chaveConta = (c: G.Conta) => `${G.dataHoraSP(c.noHistoricoEm)}|${c.tipo === 'counter' ? 'Balcão' : 'Mesa'}|${c.tipo === 'counter' ? (c.cliente?.trim() || 'Cliente Balcão') : `Mesa ${c.mesaNumero ?? '?'}`}|${c.nItensAtivos}|${c.valorCent}`
function multiset<T>(xs: T[], k: (x: T) => string) { const m = new Map<string, T[]>(); for (const x of xs) (m.get(k(x)) ?? m.set(k(x), []).get(k(x))!).push(x); return m }

async function faseHistorico(a: Ap, loja: { rotulo: string }, dd: Dados) {
  const tela = 'Administração › Vendas › Histórico'
  await abrirAba(a, 'Histórico')
  const { kpis, linhas } = await lerHistoricoCompleto(a)
  const pr = await print(a, `${loja.rotulo}-historico`)
  const todas = dd.contas // o Histórico lista TODA conta paga (delivered), inclusive a zerada
  const gTot = todas.reduce((s, c) => s + c.valorCent, 0)
  comparar(loja.rotulo, tela, 'Faturamento total do histórico', brl(gTot), brl(kpis.faturamento), { print: pr })
  comparar(loja.rotulo, tela, 'Vendas realizadas (contas pagas, inclusive zeradas)', String(todas.length), String(kpis.vendas), { print: pr })
  comparar(loja.rotulo, tela, 'Ticket médio', brl(todas.length ? Math.round(gTot / todas.length) : 0), brl(kpis.ticket), { print: pr, ...(meioCent(gTot, todas.length) && Math.round(gTot / todas.length) - (kpis.ticket ?? 0) === 1 ? { explicacao: EXPL_MEIO } : {}) })
  comparar(loja.rotulo, tela, 'Linhas lidas nas páginas = vendas realizadas', String(kpis.vendas), String(linhas.length), { print: pr })
  // venda a venda
  const gm = multiset(todas, chaveConta)
  const tm = multiset(linhas, chaveTela)
  const faltam: G.Conta[] = []
  const sobram: LinhaTela[] = []
  for (const [k, cs] of gm) { const n = tm.get(k)?.length ?? 0; if (cs.length > n) faltam.push(...cs.slice(0, cs.length - n)) }
  for (const [k, ls] of tm) { const n = gm.get(k)?.length ?? 0; if (ls.length > n) sobram.push(...ls.slice(0, ls.length - n)) }
  // par com mesmo valor e mesmo local, hora diferente: conta de vários pedidos mostrada com a hora de outro pedido (regra do pedido principal)
  const pares: string[] = []
  for (const c of [...faltam]) {
    const i = sobram.findIndex((l) => l.centavos === c.valorCent && l.tipo === (c.tipo === 'counter' ? 'Balcão' : 'Mesa') && c.pedidoIds.length > 1)
    if (i >= 0) { pares.push(`${descConta(c)} aparece como ${sobram[i].dataHora} (conta de ${c.pedidoIds.length} pedidos: a tela usa a hora de outro pedido)`); faltam.splice(faltam.indexOf(c), 1); sobram.splice(i, 1) }
  }
  if (pares.length) comparar(loja.rotulo, tela, 'Hora da venda quando a conta tem vários pedidos', '0 vendas com hora de outro pedido', `${pares.length}`, { gravidade: 3, decomp: `o gabarito usa o pedido principal da conta (mais itens, empate o mais antigo) e a tela mostrou a hora de outro pedido da mesma conta (conta com pedidos em dias diferentes): ${lista(pares)}` })
  comparar(loja.rotulo, tela, 'Cada venda do gabarito (data, hora, mesa, itens, total) aparece na lista', '0 vendas faltando', `${faltam.length} faltando`, { print: pr, decomp: lista(faltam.map((c) => `${descConta(c)} [chave ${chaveConta(c)}]`)) })
  comparar(loja.rotulo, tela, 'Nenhuma venda a mais na lista além das do gabarito', '0 vendas a mais', `${sobram.length} a mais`, { print: pr, decomp: lista(sobram.map((l) => `${l.dataHora} [${l.tipo}] ${l.cliente} ${l.itens} itens ${brl(l.centavos)}`)) })

  // dia a dia (somando as linhas da tela)
  const telaPorDia = new Map<string, number>()
  for (const l of linhas) { const d = isoDeBR(l.dataHora.slice(0, 10)); telaPorDia.set(d, (telaPorDia.get(d) ?? 0) + l.centavos) }
  const gDia = G.faturamentoPorDia(todas.filter((c) => c.valorCent > 0 || true))
  const gDiaTodas = new Map<string, number>()
  for (const c of todas) gDiaTodas.set(c.dia, (gDiaTodas.get(c.dia) ?? 0) + c.valorCent)
  void gDia
  const errados = G.contasNoDiaErrado(todas)
  const dias = [...new Set([...gDiaTodas.keys(), ...telaPorDia.keys()])].sort()
  let diasOk = 0
  const difDias: string[] = []
  for (const d of dias) {
    const g = gDiaTodas.get(d) ?? 0
    const t = telaPorDia.get(d) ?? 0
    if (g === t) { diasOk++; continue }
    const culpadas = errados.filter((c) => c.dia === d || c.diaCriacao === d).map((c) => `${descConta(c)} aberta em ${dataBR(c.diaCriacao)}, paga em ${dataBR(c.dia)}`)
    comparar(loja.rotulo, tela, `Faturamento do dia ${dataBR(d)} (soma das vendas listadas)`, brl(g), brl(t), { print: pr, decomp: `diferença ${brl(t - g)}${culpadas.length ? `; vendas no dia errado: ${culpadas.join('; ')}` : '; sem venda no dia errado que explique'}` })
    difDias.push(d)
  }
  passos.push({ loja: loja.rotulo, tela, passo: `Faturamento por dia: ${dias.length} dias conferidos, ${diasOk} batem`, esperado: `${dias.length} dias`, mostrado: `${diasOk} batem`, ok: diasOk === dias.length })
  // por mês (soma das linhas da tela x gabarito, fuso SP): reforça o fechamento do mês
  const mesesG = new Map<string, number>(); for (const [d, v] of gDiaTodas) mesesG.set(d.slice(0, 7), (mesesG.get(d.slice(0, 7)) ?? 0) + v)
  const mesesT = new Map<string, number>(); for (const [d, v] of telaPorDia) mesesT.set(d.slice(0, 7), (mesesT.get(d.slice(0, 7)) ?? 0) + v)
  for (const m of [...new Set([...mesesG.keys(), ...mesesT.keys()])].sort()) comparar(loja.rotulo, tela, `Faturamento do mês ${m} (soma das vendas listadas)`, brl(mesesG.get(m) ?? 0), brl(mesesT.get(m) ?? 0), { print: pr })

  // filtro "Mês" do próprio Histórico
  try {
    await a.page.getByText('Filtros', { exact: true }).click()
    await sleep(400)
    const campo = a.page.locator('main input[type=month]').first()
    for (const m of meses(todas)) {
      await campo.fill(m)
      await sleep(900)
      const t = await estavel(a.page, (x) => /Faturamento total/.test(x))
      const k = T.lerKpisHistorico(t)
      const daNoMes = todas.filter((c) => c.dia.startsWith(m))
      const g = daNoMes.reduce((s, c) => s + c.valorCent, 0)
      const utc = todas.filter((c) => new Date(c.abertoEm).toISOString().startsWith(m))
      const gUtc = utc.reduce((s, c) => s + c.valorCent, 0)
      const virada = todas.filter((c) => c.dia.startsWith(m) !== new Date(c.abertoEm).toISOString().startsWith(m))
      const dec = k.faturamento === gUtc && (k.faturamento !== g || k.vendas !== daNoMes.length) ? `a tela bate com o mês em UTC (${brl(gUtc)}): o filtro Mês compara o texto de created_at (UTC); ${virada.length} contas da virada do mês caem no mês errado: ${lista(virada.map(descConta), 5)}; em UTC o gabarito daria ${utc.length} vendas e a tela mostra ${k.vendas}` : `diferença ${brl((k.faturamento ?? 0) - g)}; contas da tela ${k.vendas} contra ${daNoMes.length}`
      comparar(loja.rotulo, tela, `Filtro Mês ${m}: faturamento total`, brl(g), brl(k.faturamento), { print: pr, decomp: dec })
      comparar(loja.rotulo, tela, `Filtro Mês ${m}: vendas realizadas`, String(daNoMes.length), String(k.vendas), { print: pr, decomp: dec })
    }
    await campo.fill('')
    await sleep(600)
  } catch (e) { erros.push(`${loja.rotulo} Histórico filtro Mês: ${(e as Error).message.split('\n')[0]}`) }

  // Por produto / Por operador (a tela soma TODO item não cancelado, inclusive taxa lançada como item, das contas listadas)
  try {
    await a.page.getByText('Por produto', { exact: true }).click(); await sleep(900)
    const tp = T.lerTabela3(await estavel(a.page, (x) => /Faturamento/.test(x)))
    const gp = new Map<string, { qtd: number; v: number }>()
    for (const c of todas) for (const i of [...c.itens, ...c.itensTaxa]) { const n = G.nomeDoProduto(i.produto, i.opcoes); const cur = gp.get(n) ?? { qtd: 0, v: 0 }; cur.qtd += i.qtd; cur.v += i.precoCent * i.qtd; gp.set(n, cur) }
    const tpm = new Map<string, { qtd: number; v: number }>(); for (const r of tp) { const cur = tpm.get(r.nome) ?? { qtd: 0, v: 0 }; cur.qtd += r.n; cur.v += r.centavos; tpm.set(r.nome, cur) }
    const difP: string[] = []
    for (const n of new Set([...gp.keys(), ...tpm.keys()])) { const g = gp.get(n), t = tpm.get(n); if (!g || !t || g.qtd !== t.qtd || g.v !== t.v) difP.push(`${n}: esperado ${g ? `${g.qtd} un. ${brl(g.v)}` : '—'}, tela ${t ? `${t.qtd} un. ${brl(t.v)}` : '—'}`) }
    comparar(loja.rotulo, tela, `Por produto: ${gp.size} produtos (quantidade e faturamento)`, '0 produtos diferentes', `${difP.length} diferentes`, { print: pr, decomp: lista(difP, 6) })
    await a.page.getByText('Por operador', { exact: true }).click(); await sleep(900)
    const to = T.lerTabela3(await estavel(a.page, (x) => /Total recebido/.test(x)))
    const go = new Map<string, { n: number; v: number }>()
    for (const c of todas) { const cur = go.get(c.recebeu) ?? { n: 0, v: 0 }; cur.n += 1; cur.v += c.valorCent; go.set(c.recebeu, cur) }
    const dif: string[] = []
    for (const n of new Set([...go.keys(), ...to.map((r) => r.nome)])) { const g = go.get(n), t = to.find((r) => r.nome === n); if (!g || !t || g.n !== t.n || g.v !== t.centavos) dif.push(`${n}: esperado ${g ? `${g.n} vendas ${brl(g.v)}` : '—'}, tela ${t ? `${t.n} vendas ${brl(t.centavos)}` : '—'}`) }
    comparar(loja.rotulo, tela, `Por operador: ${go.size} operadores (vendas fechadas e total recebido)`, '0 operadores diferentes', `${dif.length} diferentes`, { print: pr, decomp: lista(dif, 6) })
    await a.page.getByText('Por venda', { exact: true }).click(); await sleep(600)
  } catch (e) { erros.push(`${loja.rotulo} Histórico Por produto/operador: ${(e as Error).message.split('\n')[0]}`) }

  // Canceladas
  try {
    const canc = dd.pedidos.filter((p) => p.status === 'canceled')
    await a.page.getByText('Canceladas', { exact: true }).first().click(); await sleep(900)
    const t = await estavel(a.page, (x) => /vendas? canceladas? ·/.test(x))
    const m = t.match(/(\d+) vendas? canceladas? · R\$ ([\d.,]+)/)
    const valorCanc = canc.reduce((s, p) => s + p.itens.filter((i) => !i.taxa).reduce((q, i) => q + i.qtd * i.precoCent, 0), 0)
    comparar(loja.rotulo, tela, 'Vendas canceladas (pedidos com status cancelado)', `${canc.length} vendas`, m ? `${m[1]} vendas` : 'não achei o total', { print: pr, decomp: `valor esperado ${brl(valorCanc)} (itens dos pedidos cancelados), tela ${m ? `R$ ${m[2]}` : '—'}` })
    await a.page.getByText('Por venda', { exact: true }).first().click(); await sleep(600)
  } catch (e) { erros.push(`${loja.rotulo} Histórico Canceladas: ${(e as Error).message.split('\n')[0]}`) }
}

// ---------------------------------------------------------------- FASE rel ----
const FORMA_ROTULO: Record<string, string> = { CREDIT: 'Crédito', DEBIT: 'Débito', PIX: 'PIX', CASH: 'Dinheiro', MULTIPLE: 'Dividido' }
async function periodo(a: Ap, de: string, ate: string) {
  const { page } = a
  if ((await page.getByRole('radio', { name: 'Escolher datas' }).getAttribute('aria-checked')) !== 'true') await page.getByRole('radio', { name: 'Escolher datas' }).click()
  await sleep(300)
  const ins = page.locator('main input[type=date]')
  await ins.nth(0).fill(de)
  await ins.nth(1).fill(ate)
  const rotulo = de === ate ? dataBR(de) : `${dataBR(de)} a ${dataBR(ate)}`
  await estavel(page, (t) => t.includes(rotulo) && /FATURAMENTO|VENDIDO/.test(t), 120)
  return estavel(page, (t) => t.includes(rotulo) && /FATURAMENTO|VENDIDO/.test(t))
}
async function faseRelatorios(a: Ap, loja: { rotulo: string }, dd: Dados) {
  const tela = 'Administração › Vendas › Relatórios'
  await abrirAba(a, 'Relatórios')
  await estavel(a.page, (t) => /Relatório de vendas/.test(t))
  for (const m of meses(dd.contas)) {
    const de = `${m}-01`, ate = ultimoDiaDoMes(m) > HOJE ? HOJE : ultimoDiaDoMes(m)
    const j = { de, ate }
    const t = await periodo(a, de, ate)
    const pr = await print(a, `${loja.rotulo}-relatorios-${m}`)
    const k = T.lerKpisRelatorio(t)
    const g = G.totais(dd.contas, j)
    const L = `${m}`
    comparar(loja.rotulo, tela, `${L} faturamento`, brl(g.faturamentoCent), brl(k.faturamento), { print: pr })
    comparar(loja.rotulo, tela, `${L} contas`, String(g.contas), String(k.contas), { print: pr })
    comparar(loja.rotulo, tela, `${L} ticket médio`, brl(g.ticketCent), brl(k.ticket), { print: pr, ...(meioCent(g.faturamentoCent, g.contas) && g.ticketCent - (k.ticket ?? 0) === 1 ? { explicacao: EXPL_MEIO } : {}) })
    comparar(loja.rotulo, tela, `${L} itens vendidos`, String(g.itens), String(k.itens), { print: pr })
    comparar(loja.rotulo, tela, `${L} mesas atendidas`, String(g.mesasAtendidas), String(k.mesas), { print: pr })
    comparar(loja.rotulo, tela, `${L} taxa de serviço`, brl(g.taxaCent), brl(k.taxa), { print: pr })
    comparar(loja.rotulo, tela, `${L} cortesias`, brl(g.cortesiaCent), brl(k.cortesia), { print: pr })
    comparar(loja.rotulo, tela, `${L} maior conta`, brl(g.maiorContaCent), brl(k.maior), { print: pr })
    comparar(loja.rotulo, tela, `${L} itens cancelados`, String(g.canceladosQtd), String(k.canceladosQtd), { print: pr })
    comparar(loja.rotulo, tela, `${L} valor cancelado`, brl(g.canceladosCent), brl(k.canceladosValor), { print: pr })
    // formas
    const gf = G.porForma(dd.contas, j)
    const tf = T.lerFormas(t)
    const difF: string[] = []
    for (const [metodo, v] of gf) { const rot = FORMA_ROTULO[metodo] ?? metodo; const l = tf.find((x) => x.rotulo === rot); if (!l || l.centavos !== v.valorCent || l.contas !== v.contas) difF.push(`${rot}: esperado ${brl(v.valorCent)} em ${v.contas} contas, tela ${l ? `${brl(l.centavos)} em ${l.contas}` : '—'}`) }
    for (const l of tf) if (![...gf.keys()].some((mt) => (FORMA_ROTULO[mt] ?? mt) === l.rotulo)) difF.push(`${l.rotulo}: a tela mostra ${brl(l.centavos)} e o gabarito não tem`)
    comparar(loja.rotulo, tela, `${L} formas de pagamento (valor e contas)`, '0 formas diferentes', `${difF.length} diferentes`, { print: pr, decomp: lista(difF) })
    const mb = T.lerMesasBalcao(t)
    const vs = G.vendidas(dd.contas, j)
    const gM = vs.filter((c) => c.tipo !== 'counter'), gB = vs.filter((c) => c.tipo === 'counter')
    if (gM.length === 0 || gB.length === 0) comparar(loja.rotulo, tela, `${L} mesas x balcão (o bloco só aparece com mesa e balcão no período)`, 'bloco oculto', mb.mesa || mb.balcao ? 'bloco aparece' : 'bloco oculto', { print: pr })
    else comparar(loja.rotulo, tela, `${L} mesas x balcão`, `mesas ${gM.length} contas ${brl(gM.reduce((s, c) => s + c.valorCent, 0))}; balcão ${gB.length} contas ${brl(gB.reduce((s, c) => s + c.valorCent, 0))}`,
      `mesas ${mb.mesa?.contas ?? 0} contas ${brl(mb.mesa?.centavos ?? 0)}; balcão ${mb.balcao?.contas ?? 0} contas ${brl(mb.balcao?.centavos ?? 0)}`, { print: pr })
    // produtos
    try {
      await a.page.getByRole('tab', { name: /^Produtos/ }).click(); await sleep(500)
      const ver = a.page.getByRole('button', { name: /^Ver todos os \d+ produtos/ })
      let tp = await estavel(a.page, (x) => /Todos os produtos/.test(x))
      if (await ver.count()) { await ver.click(); await sleep(500); tp = await estavel(a.page, (x) => /Mostrar menos/.test(x)) }
      const gp = G.porProduto(dd.contas, j)
      const prods = lerProdutosTela(tp)
      const difP: string[] = []
      const gpn = new Map<string, { qtd: number; valorCent: number }>(); for (const [n, x] of gp) { const k = chaveNome(n); const cur = gpn.get(k) ?? { qtd: 0, valorCent: 0 }; cur.qtd += x.qtd; cur.valorCent += x.valorCent; gpn.set(k, cur) }
      const tm = new Map<string, { qtd: number; v: number }>(); for (const r of prods) { const k = chaveNome(r.nome); const cur = tm.get(k) ?? { qtd: 0, v: 0 }; cur.qtd += r.qtd; cur.v += r.centavos; tm.set(k, cur) }
      for (const n of new Set([...gpn.keys(), ...tm.keys()])) { const x = gpn.get(n), y = tm.get(n); if (!x || !y || x.qtd !== y.qtd || x.valorCent !== y.v) difP.push(`${n}: esperado ${x ? `${x.qtd} un. ${brl(x.valorCent)}` : '—'}, tela ${y ? `${y.qtd} un. ${brl(y.v)}` : '—'}`) }
      comparar(loja.rotulo, tela, `${L} produtos (${gp.size} no gabarito, ${tm.size} na tela): quantidade e valor de cada um`, '0 produtos diferentes', `${difP.length} diferentes`, { print: pr, decomp: lista(difP, 6) })
      await a.page.getByRole('tab', { name: /^Visão geral/ }).click(); await sleep(400)
    } catch (e) { erros.push(`${loja.rotulo} Relatórios Produtos ${m}: ${(e as Error).message.split('\n')[0]}`) }
    // por quem lançou (filtro; valores = soma dos itens da pessoa, sem taxa)
    try {
      const sel = a.page.getByLabel('Quem lançou')
      const opcoes = (await sel.locator('option').allTextContents()).filter((o) => o.trim() !== '' && o !== 'Todos')
      const gg = G.porGarcom(dd.contas, j, false)
      const difG: string[] = []
      for (const o of opcoes) {
        await sel.selectOption({ label: o })
        const tt = await estavel(a.page, (x) => /VENDIDO \(FILTRO\)|Vendido \(filtro\)/i.test(x))
        const kk = T.lerKpisRelatorio(tt)
        const x = gg.get(o.trim())
        if (!x || x.valorCent !== kk.faturamento || x.itens !== kk.itens || x.contas !== kk.contas) difG.push(`${o}: esperado ${x ? `${brl(x.valorCent)}, ${x.itens} itens, ${x.contas} contas` : '—'}, tela ${brl(kk.faturamento)}, ${kk.itens} itens, ${kk.contas} contas`)
      }
      await sel.selectOption({ value: '' })
      for (const [n, x] of gg) if (!opcoes.some((o) => o.trim() === n) && x.valorCent > 0) difG.push(`${n}: ${brl(x.valorCent)} no gabarito e a pessoa não está no filtro da tela`)
      comparar(loja.rotulo, tela, `${L} por quem lançou (${opcoes.length} pessoas no filtro: valor, itens e contas de cada uma)`, '0 pessoas diferentes', `${difG.length} diferentes`, { print: pr, decomp: lista(difG, 6) })
    } catch (e) { erros.push(`${loja.rotulo} Relatórios Quem lançou ${m}: ${(e as Error).message.split('\n')[0]}`) }
  }
}
/** Produtos do ranking "Todos os produtos": "1[SEMENTE] Prato · [SEMENTE] Pratos\nR$ 84,00\n2 un." (o número da posição vem colado no nome). */
function lerProdutosTela(texto: string): { nome: string; qtd: number; centavos: number }[] {
  const i = texto.indexOf('Todos os produtos')
  const linhas = texto.slice(i).split('\n').map((l) => l.trim()).filter((l) => l !== '')
  const out: { nome: string; qtd: number; centavos: number }[] = []
  let pos = 1
  for (let k = 0; k < linhas.length; k++) {
    const pref = String(pos)
    if (!linhas[k].startsWith(pref) || !linhas[k].includes(' · ')) continue
    const resto = linhas.slice(k + 1, k + 3)
    const v = resto.find((l) => /^R\$/.test(l)), q = resto.find((l) => /^\d+ un\.$/.test(l))
    if (!v || !q) continue
    const nome = linhas[k].slice(pref.length).replace(/ · [^·]+$/, '').trim()
    out.push({ nome, qtd: Number(q.replace(/\D/g, '')), centavos: T.cent(v)! })
    pos++
  }
  return out
}

// ---------------------------------------------------------------- FASE dias ----
async function faseDias(a: Ap, loja: { rotulo: string }, dd: Dados) {
  const tela = 'Administração › Vendas › Relatórios (um dia)'
  await abrirAba(a, 'Relatórios')
  await estavel(a.page, (t) => /Relatório de vendas/.test(t))
  const ds = G.diasEntre(dd.contas.map((c) => c.dia).sort()[0], HOJE)
  const errados = G.contasNoDiaErrado(dd.contas)
  let ok = 0
  const dif: string[] = []
  for (const dia of ds) {
    try {
      let t = await periodo(a, dia, dia)
      let k = T.lerKpisRelatorio(t)
      const g = G.totais(dd.contas, { de: dia, ate: dia })
      const bate = () => g.faturamentoCent === (k.faturamento ?? 0) && g.contas === (k.contas ?? 0) && g.taxaCent === (k.taxa ?? 0)
      if (!bate()) { await sleep(2500); t = await estavel(a.page, (x) => x.includes(dataBR(dia)) && /FATURAMENTO|VENDIDO/.test(x)); k = T.lerKpisRelatorio(t) } // reconfirma: a tela pode ainda estar atualizando
      const mesmo = bate()
      if (mesmo) { ok++; continue }
      const culp = errados.filter((c) => c.dia === dia || c.diaCriacao === dia).map((c) => `${descConta(c)} aberta em ${dataBR(c.diaCriacao)}, paga em ${dataBR(c.dia)}`)
      for (const c of atravessaDias(dd)) if (c.pedidoIds.some((id) => G.diaSP(dd.pedidos.find((p) => p.id === id)!.criadoEm) === dia)) culp.push(`conta que atravessa dias: ${descAtravessa(dd, c)}`)
      comparar(loja.rotulo, tela, `Dia ${dataBR(dia)}: faturamento, contas e taxa de serviço`, `${brl(g.faturamentoCent)}, ${g.contas} contas, taxa ${brl(g.taxaCent)}`, `${brl(k.faturamento)}, ${k.contas ?? 0} contas, taxa ${brl(k.taxa)}`,
        { print: await print(a, `${loja.rotulo}-dia-${dia}`), decomp: `diferença ${brl((k.faturamento ?? 0) - g.faturamentoCent)} e ${(k.contas ?? 0) - g.contas} contas${culp.length ? `; vendas no dia errado: ${culp.join('; ')}` : '; sem venda no dia errado que explique'}` })
      dif.push(dia)
    } catch (e) { erros.push(`${loja.rotulo} dia ${dia}: ${(e as Error).message.split('\n')[0]}`) }
  }
  passos.push({ loja: loja.rotulo, tela, passo: `Faturamento por dia na tela (${ds.length} dias, do primeiro ao último dia com venda)`, esperado: `${ds.length} dias iguais`, mostrado: `${ok} iguais`, ok: ok === ds.length })
}

// ---------------------------------------------------------------- FASE resumo ----
async function faseResumo(a: Ap, loja: { rotulo: string }, dd: Dados) {
  const tela = 'Administração › Vendas › Resumo'
  await abrirAba(a, 'Resumo')
  const t = await estavel(a.page, (x) => /Total no período/.test(x))
  const r = T.lerResumo(t)
  const pr = await print(a, `${loja.rotulo}-resumo`)
  const bloco = (nome: string, j: G.Janela, b?: T.BlocoResumo) => {
    const g = G.totais(dd.contas, j)
    const mesa = G.vendidas(dd.contas, j).filter((c) => c.tipo !== 'counter').length
    const fora = G.contasNoDiaErrado(dd.contas).filter((c) => c.dia >= j.de! && c.dia <= j.ate! && (c.diaCriacao < j.de! || c.diaCriacao > j.ate!))
    const dFora = fora.length ? { decomp: `${fora.length} contas pagas neste período mas criadas antes (pedido pending reaproveitado; a tela usa o dia da criação): ${lista(fora.map((c) => `${descConta(c)} criada em ${dataBR(c.diaCriacao)}`), 4)}` } : {}
    comparar(loja.rotulo, tela, `${nome}: faturamento bruto`, brl(g.faturamentoCent), brl(b?.faturamento), { print: pr, ...dFora })
    comparar(loja.rotulo, tela, `${nome}: pedidos (contas pagas)`, String(g.contas), String(b?.pedidos), { print: pr, ...dFora })
    comparar(loja.rotulo, tela, `${nome}: ticket médio`, brl(g.ticketCent), brl(b?.ticket), { print: pr, ...dFora })
    const zer = dd.contas.filter((c) => !c.vendida && c.tipo !== 'counter' && c.dia >= j.de! && c.dia <= j.ate!).length
    comparar(loja.rotulo, tela, `${nome}: pedidos de mesa`, String(mesa), String(b?.pedidosMesa), { print: pr, decomp: zer ? `a tela conta todo pedido de mesa (inclusive ${zer} contas zeradas no período: cortesia ou tudo cancelado), enquanto "Pedidos" conta só as com valor${(b?.pedidosMesa ?? 0) - mesa === zer ? '; a diferença é exatamente essas contas' : ''}` : undefined })
  }
  bloco('Hoje', G.janelaDoResumo(HOJE, 'hoje'), r.hoje)
  bloco('Esta semana', G.janelaDoResumo(HOJE, 'semana'), r.semana)
  bloco('Este mês', G.janelaDoResumo(HOJE, 'mes'), r.mes)
  // Por período: últimos 90 dias (padrão da tela): vendas com created_at depois de agora - 90 dias
  const corte = Date.now() - 90 * 86_400_000
  const ult = dd.contas.filter((c) => c.vendida && new Date(c.abertoEm).getTime() > corte)
  const tot = ult.reduce((s, c) => s + c.valorCent, 0)
  comparar(loja.rotulo, tela, 'Últimos 90 dias: total no período', brl(tot), brl(r.periodo?.total), { print: pr })
  comparar(loja.rotulo, tela, 'Últimos 90 dias: número de pedidos', String(ult.length), String(r.periodo?.pedidos), { print: pr })
  comparar(loja.rotulo, tela, 'Últimos 90 dias: ticket médio', brl(ult.length ? Math.round(tot / ult.length) : 0), brl(r.periodo?.ticket), { print: pr })
}

// ---------------------------------------------------------------- FASE exc ----
const ROTULO_EXC: Record<string, string> = { item_cancelado: 'Itens cancelados', taxa_editada: 'Taxa editada', taxa_removida: 'Taxa removida', pagamento_estornado: 'Pagamentos estornados', sangria_grande: 'Sangrias grandes', tolerancia_excedida: 'Diferença de caixa acima da tolerância', item_transferido: 'Itens transferidos de mesa', nota_cancelada: 'Notas canceladas' }
async function faseExcecoes(a: Ap, loja: { rotulo: string }, dd: Dados, db: D.Banco) {
  const tela = 'Administração › Vendas › Exceções'
  await abrirAba(a, 'Exceções')
  await estavel(a.page, (t) => /Exceções por operador/.test(t))
  for (const [rot, n] of [['Hoje', 1], ['7 dias', 7], ['30 dias', 30]] as const) {
    await a.page.getByRole('tab', { name: rot, exact: true }).click()
    await sleep(500)
    const t = await estavel(a.page, (x) => /Exceções por operador/.test(x) && (/Nenhuma exceção|Operador\t/.test(x)))
    const pr = await print(a, `${loja.rotulo}-excecoes-${n}`)
    const de = G.somarDias(HOJE, -(n - 1))
    const ev = await D.lerEventos(db, dd.lojaDb.id, `${de}T00:00:00-03:00`, new Date(Date.now() + 120_000).toISOString())
    const esp = new Map<string, Map<string, { qtd: number; v: number }>>()
    for (const e of ev) { const m = esp.get(e.operador) ?? esp.set(e.operador, new Map()).get(e.operador)!; const c = m.get(ROTULO_EXC[e.tipo] ?? e.tipo) ?? { qtd: 0, v: 0 }; c.qtd++; c.v += e.valorCent; m.set(ROTULO_EXC[e.tipo] ?? e.tipo, c) }
    const tela2 = T.lerExcecoes(t)
    const dif: string[] = []
    for (const [op, cel] of esp) {
      const l = tela2.porOperador.find((x) => x.operador === op)
      for (const [tipo, c] of cel) { const y = l?.celulas[tipo]; if (!y || y.qtd !== c.qtd || y.centavos !== c.v) dif.push(`${op} / ${tipo}: esperado ${c.qtd} · ${brl(c.v)}, tela ${y ? `${y.qtd} · ${brl(y.centavos)}` : '—'}`) }
    }
    for (const l of tela2.porOperador) if (!esp.has(l.operador)) dif.push(`${l.operador}: aparece na tela e não tem evento no banco`)
    comparar(loja.rotulo, tela, `${rot}: ocorrências por operador e tipo (${ev.length} eventos no banco)`, '0 diferenças', `${dif.length} diferenças`, { print: pr, decomp: lista(dif) })
    const nc = dd.notas.filter((x) => x.status === 'cancelada' && x.canceladaEm && x.canceladaEm >= `${de}T03:00:00Z`)
    comparar(loja.rotulo, tela, `${rot}: notas fiscais canceladas no período`, `${nc.length} (${brl(nc.reduce((s, x) => s + x.valorCent, 0))})`, tela2.notasCanceladas ? `${tela2.notasCanceladas.qtd} (${brl(tela2.notasCanceladas.centavos)})` : '0 (R$ 0,00)', { print: pr })
  }
  // consistência: itens cancelados nas Exceções x itens cancelados nas vendas (mesmo dia)
}

// ---------------------------------------------------------------- FASE notas ----
async function faseNotas(a: Ap, loja: { rotulo: string }, dd: Dados) {
  const tela = 'Administração › Vendas › Notas fiscais'
  await abrirAba(a, 'Notas fiscais')
  const t = await estavel(a.page, (x) => /Todas \d+/.test(x))
  const pr = await print(a, `${loja.rotulo}-notas`)
  const c = T.lerContagemNotas(t)
  const n = (st: string[]) => dd.notas.filter((x) => st.includes(x.status)).length
  comparar(loja.rotulo, tela, 'Notas: todas', String(dd.notas.length), String(c.todas), { print: pr })
  comparar(loja.rotulo, tela, 'Notas: autorizadas', String(n(['autorizada'])), String(c.autorizadas), { print: pr })
  comparar(loja.rotulo, tela, 'Notas: canceladas', String(n(['cancelada'])), String(c.canceladas), { print: pr })
  comparar(loja.rotulo, tela, 'Notas: em contingência', String(n(['contingencia'])), String(c.contingencia), { print: pr })
  comparar(loja.rotulo, tela, 'Notas: com erro, rejeitadas ou pendentes (não emitidas)', String(n(['erro', 'rejeitada', 'pendente'])), String(c.erro), { print: pr })
  // vendas com nota: o gabarito conta as vendas (contas pagas) ligadas a alguma nota autorizada; a tela de Notas lista notas (uma venda pode ter 2) e o Histórico filtra por "emitir_nota"
  const comNotaOk = new Set(dd.notas.filter((x) => x.status === 'autorizada' && x.orderId).map((x) => x.orderId!))
  const contasComNota = dd.contas.filter((cc) => cc.pedidoIds.some((id) => comNotaOk.has(id)))
  const notasAut = n(['autorizada'])
  comparar(loja.rotulo, tela, 'Vendas com nota autorizada (gabarito) x notas autorizadas na tela', String(contasComNota.length), String(c.autorizadas), {
    print: pr, ...(contasComNota.length !== notasAut ? { decomp: `o gabarito conta ${notasAut} notas autorizadas em ${comNotaOk.size} pedidos e ${contasComNota.length} vendas (uma venda pode ter mais de uma nota; uma nota por pessoa)` } : {}) })
  // nota bloqueada = "não emitida" com o motivo
  const bloqueadas = dd.notas.filter((x) => x.status === 'erro' && /bloqueada neste ambiente/.test(x.motivo ?? ''))
  if (bloqueadas.length) {
    const tt = await txt(a.page)
    comparar(loja.rotulo, tela, `Nota bloqueada pela trava (${bloqueadas.length}): o cartão "Com erro ou pendentes" conta as não emitidas`, String(n(['erro', 'rejeitada', 'pendente'])), String(c.erro), { print: pr })
    void tt
    await a.page.getByText(/Com erro ou pendentes/).first().click().catch(() => {})
    await sleep(800)
    const te = await estavel(a.page)
    const achou = bloqueadas.every((b) => te.includes(G.brl(b.valorCent)))
    comparar(loja.rotulo, tela, 'Filtro "Com erro ou pendentes" lista a nota bloqueada (valor) com o motivo "bloqueada neste ambiente"', 'valor e motivo listados', `${achou ? 'valor listado' : 'valor ausente'} e motivo ${/bloqueada neste ambiente/.test(te) ? 'listado' : 'não aparece na lista'}`.replace('valor listado e motivo listado', 'valor e motivo listados'), { print: pr })
  }
  // Histórico: filtro "Nota fiscal: Com nota" (olha o marcador emitir_nota do pagamento, não a nota de fato)
  await abrirAba(a, 'Histórico')
  await estavel(a.page, (x) => /Faturamento total/.test(x))
  try {
    const selNota = a.page.locator('main label:text-is("Nota fiscal") + select')
    if (!(await selNota.isVisible().catch(() => false))) { await a.page.getByText('Filtros', { exact: true }).click(); await sleep(400) }
    await selNota.selectOption({ value: 'with' })
    const th = await estavel(a.page, (x) => /Faturamento total/.test(x))
    const k = T.lerKpisHistorico(th)
    const marcadasNota = dd.contas.filter((cc) => dd.pedidos.some((p) => cc.pedidoIds.includes(p.id) && p.pagamento?.emitirNota)).length
    const marcadasSemNota = dd.contas.filter((cc) => dd.pedidos.some((p) => cc.pedidoIds.includes(p.id) && p.pagamento?.emitirNota) && !cc.pedidoIds.some((id) => comNotaOk.has(id))).length
    comparar(loja.rotulo, tela, 'Histórico, filtro "Com nota": vendas com nota autorizada (gabarito) x vendas listadas', `${contasComNota.length}`, `${k.vendas}`, { print: pr, decomp: `o filtro da tela usa o marcador "emitir_nota" do pagamento, não a nota de fato: ${marcadasNota} vendas marcadas no banco${marcadasNota === k.vendas ? ' (bate com a tela)' : ''}, ${contasComNota.length} com nota autorizada; marcadas sem nota autorizada: ${marcadasSemNota}` })
    await selNota.selectOption({ value: 'all' })
  } catch (e) { erros.push(`${loja.rotulo} Histórico filtro Nota fiscal: ${(e as Error).message.split('\n')[0]}`) }
}

// ---------------------------------------------------------------- FASE arq (Excel e PDF) ----
type Linhas = (string | number | Date | null)[][]
const cel = (v: any) => (v && typeof v === 'object' && !(v instanceof Date) && 'result' in v ? v.result : v)
async function lerXlsx(arquivo: string) {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(arquivo)
  const abas = new Map<string, Linhas>()
  for (const ws of wb.worksheets) { const ls: Linhas = []; ws.eachRow((row) => ls.push((row.values as any[]).slice(1).map(cel))); abas.set(ws.name, ls) }
  return abas
}
/** Número que vem logo abaixo do rótulo na aba Painel (rótulo numa linha, valor na linha seguinte, mesma coluna). */
function painelValor(painel: Linhas, rotulo: string): number | null {
  for (let i = 0; i < painel.length - 1; i++) { const j = painel[i].findIndex((c) => c === rotulo); if (j >= 0) { const v = painel[i + 1][j]; return typeof v === 'number' ? v : null } }
  return null
}
const c100 = (v: number | null) => (v == null ? null : Math.round(v * 100))
function textoDoPdf(html: string, nome: string, ctxPage: Page): Promise<string> {
  return (async () => {
    await ctxPage.setContent(html)
    const pdf = path.join(SAIDA, 'arquivos', `${nome}.pdf`)
    await ctxPage.pdf({ path: pdf, format: 'A4' })
    const bin = fs.readFileSync(pdf)
    if (bin.slice(0, 4).toString() !== '%PDF') throw new Error('PDF inválido')
    try { return execFileSync('/opt/homebrew/bin/pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8' }) } catch { return '' }
  })()
}
async function faseArquivos(a: Ap, loja: { rotulo: string }, dd: Dados, browser: Awaited<ReturnType<typeof chromium.launch>>) {
  const tela = 'Excel e PDF'
  const slug = slugArq(loja.rotulo)
  // ---- A) Histórico (todo o histórico) > Relatório > Excel e PDF
  await abrirAba(a, 'Histórico')
  await estavel(a.page, (x) => /Faturamento total/.test(x))
  const todas = dd.contas
  const gTot = todas.reduce((s, c) => s + c.valorCent, 0)
  await a.page.getByRole('button', { name: 'Relatório' }).click(); await sleep(500)
  const [dl] = await Promise.all([a.page.waitForEvent('download', { timeout: 120000 }), a.page.getByRole('menuitem', { name: /Excel/ }).click()])
  const arq = path.join(SAIDA, 'arquivos', `${slug}-historico.xlsx`)
  await dl.saveAs(arq)
  const abas = await lerXlsx(arq)
  comparar(loja.rotulo, `${tela} (Histórico)`, 'Excel traz as abas Painel, Formas de pagamento, Cartões, Vendas e Itens', 'Painel, Formas de pagamento, Cartões, Vendas, Itens', ['Painel', 'Formas de pagamento', 'Cartões', 'Vendas', 'Itens'].filter((n) => abas.has(n)).join(', '))
  const painel = abas.get('Painel') ?? []
  const vendasX = (abas.get('Vendas') ?? []).slice(1)
  const itensX = (abas.get('Itens') ?? []).slice(1)
  const T1 = `${tela} (Histórico, todo o período)`
  const semFormas = todas.filter((c) => c.valorCent > 0 && Object.keys(c.formas).length === 0)
  const decSem = (ctas: G.Conta[]) => { const sf = ctas.filter((c) => c.valorCent > 0 && Object.keys(c.formas).length === 0); return sf.length ? `${sf.length} contas sem formas de pagamento registradas (valor vem dos itens: ${brl(sf.reduce((s, c) => s + c.valorCent, 0))}): ${lista(sf.map(descConta), 4)}` : undefined }
  void semFormas
  comparar(loja.rotulo, T1, 'Painel: total recebido', brl(gTot), brl(c100(painelValor(painel, 'Total recebido'))), { decomp: decSem(todas) })
  comparar(loja.rotulo, T1, 'Painel: contas pagas (com valor)', String(todas.filter((c) => c.vendida).length), String(painelValor(painel, 'Contas pagas')), { decomp: decSem(todas) })
  comparar(loja.rotulo, T1, 'Painel: itens vendidos', String(G.totais(todas).itens), String(painelValor(painel, 'Itens vendidos')), { decomp: decZeradas(todas) })
  comparar(loja.rotulo, T1, 'Painel: taxa de serviço', brl(G.totais(todas).taxaCent), brl(c100(painelValor(painel, 'Taxa de serviço'))))
  const formasX = new Map((abas.get('Formas de pagamento') ?? []).slice(1).map((r) => [String(r[0]), Number(r[1])]))
  const difFormas: string[] = []
  for (const [metodo, v] of G.porForma(todas)) { const rot = FORMA_ROTULO[metodo] ?? metodo; const x = formasX.get(rot); if (x == null || Math.round(x * 100) !== v.valorCent) difFormas.push(`${rot}: esperado ${brl(v.valorCent)}, planilha ${x == null ? '—' : brl(Math.round(x * 100))}`) }
  const cortG = todas.reduce((s, c) => s + c.cortesiaCent, 0)
  if (cortG > 0 || formasX.has('Cortesia')) { const x = formasX.get('Cortesia'); if (x == null || Math.round(x * 100) !== cortG) difFormas.push(`Cortesia: esperado ${brl(cortG)}, planilha ${x == null ? '—' : brl(Math.round(x * 100))}`) }
  comparar(loja.rotulo, T1, 'Aba Formas de pagamento (cada forma e a cortesia)', '0 diferenças', `${difFormas.length} diferenças`, { decomp: lista(difFormas) })
  // aba Vendas: uma linha por conta
  comparar(loja.rotulo, T1, 'Aba Vendas: uma linha por conta paga', String(todas.length), String(vendasX.length))
  const somaRec = vendasX.reduce((s, r) => s + Math.round(Number(r[12] ?? 0) * 100), 0)
  comparar(loja.rotulo, T1, 'Aba Vendas: soma da coluna Recebido', brl(gTot), brl(somaRec))
  // por venda: Mesa/Balcão + Total dos itens + Recebido
  const rotuloLocal = (c: G.Conta) => (c.tipo === 'counter' ? 'Balcão' : `Mesa ${c.mesaNumero ?? '?'}`)
  const kx = (c: G.Conta) => `${rotuloLocal(c)}|${c.itensCent}|${c.valorCent}`
  const kv = (r: any[]) => `${r[1]}|${Math.round(Number(r[6] ?? 0) * 100)}|${Math.round(Number(r[12] ?? 0) * 100)}`
  const gmv = multiset(todas, kx), xmv = multiset(vendasX, kv)
  const difV: string[] = []
  for (const [k, cs] of gmv) { const n = xmv.get(k)?.length ?? 0; if (cs.length > n) for (const c of cs.slice(0, cs.length - n)) { const base = c.itensCent; const l = vendasX.find((r: any[]) => r[1] === rotuloLocal(c) && Math.round(Number(r[12] ?? 0) * 100) === c.valorCent); difV.push(`${descConta(c)}: gabarito total dos itens ${brl(base)}, planilha ${l ? brl(Math.round(Number(l[6] ?? 0) * 100)) : 'sem linha com o mesmo local e recebido'}${c.cancelados.length ? `; a conta tem ${c.cancelados.length} item(ns) cancelado(s) (${brl(c.cancelados.reduce((s, i) => s + i.precoCent * i.qtd, 0))})` : ''}`) } }
  comparar(loja.rotulo, T1, 'Aba Vendas: cada conta (local, total dos itens sem cancelados, recebido) bate com o gabarito', '0 contas diferentes', `${difV.length} contas diferentes`, { decomp: lista(difV, 6) })
  // item cancelado não pode entrar no total do pedido (achado do portão de 04/10: 131,60 contra 111,70)
  const comCanc = todas.filter((c) => c.cancelados.length > 0 && c.vendida)
  let somaCancEntrou = 0
  const amostraCanc: string[] = []
  const vx = multiset(vendasX, (r: any[]) => `${r[1]}|${Math.round(Number(r[12] ?? 0) * 100)}`)
  for (const c of comCanc) {
    const l = vx.get(`${rotuloLocal(c)}|${c.valorCent}`)?.[0] as any[] | undefined
    if (!l) continue
    const tot = Math.round(Number(l[6] ?? 0) * 100)
    const base = c.itensCent
    if (tot !== base) { somaCancEntrou++; if (amostraCanc.length < 4) amostraCanc.push(`${descConta(c)}: planilha ${brl(tot)}, itens não cancelados ${brl(base)}`) }
  }
  comparar(loja.rotulo, T1, `Excel: item cancelado não soma no total dos itens (${comCanc.length} contas com item cancelado)`, '0 contas com total inflado', `${somaCancEntrou} contas com total inflado`, { decomp: lista(amostraCanc) })
  // aba Itens: soma = soma dos itens ativos
  const somaIt = itensX.reduce((s, r) => s + Math.round(Number(r[5] ?? 0) * 100), 0)
  const gIt = todas.reduce((s, c) => s + c.itensCent + c.itensTaxa.reduce((q, i) => q + i.precoCent * i.qtd, 0), 0)
  comparar(loja.rotulo, T1, 'Aba Itens: soma dos subtotais = itens não cancelados do gabarito', brl(gIt), brl(somaIt), { decomp: `${itensX.length} linhas na aba; o gabarito tem ${todas.reduce((s, c) => s + c.nItensAtivos, 0)} itens ativos` })
  // hora/dia da coluna Data (o Histórico mostra hora local; o Excel mostra o relógio de que fuso?)
  let utc = 0, loc = 0, nTest = 0
  const amostraData: string[] = []
  const porChave = multiset(todas, (c) => `${rotuloLocal(c)}|${c.valorCent}`)
  for (const r of vendasX.slice(0, 400)) {
    const cs = porChave.get(`${r[1]}|${Math.round(Number(r[12] ?? 0) * 100)}`)
    if (!cs || cs.length !== 1 || !(r[0] instanceof Date || typeof r[0] === 'string')) continue
    const d = r[0] instanceof Date ? r[0] : new Date(String(r[0]))
    const real = new Date(cs[0].abertoEm)
    nTest++
    if (Math.abs(d.getTime() - real.getTime()) < 90_000) utc++
    else if (Math.abs(d.getTime() - (real.getTime() - 3 * 3_600_000)) < 90_000) { loc++; if (amostraData.length < 3) amostraData.push(`${descConta(cs[0])}: planilha mostra ${d.toISOString().slice(0, 16).replace('T', ' ')}`) }
  }
  comparar(loja.rotulo, T1, `Aba Vendas: coluna Data mostra a hora local da venda (${nTest} vendas testadas)`, `${nTest} com a hora local`, `${loc} com a hora local`, { decomp: `${utc} com a hora em UTC (3 h adiantada); ${lista(amostraData)}` })
  // PDF do Histórico
  const marca = a.d.marcaDocs()
  await a.page.getByRole('button', { name: 'Relatório' }).click(); await sleep(400)
  await a.page.getByRole('menuitem', { name: /PDF/ }).click()
  let doc: any
  for (let i = 0; i < 60 && !doc; i++) { await sleep(500); doc = a.d.docsDesde(marca).find((x: any) => x.html) }
  if (!doc) { erros.push(`${loja.rotulo}: o PDF do Histórico não abriu`) } else {
    const pg = await a.d.ctx.newPage()
    const pdfTxt = await textoDoPdf(doc.html, `${slug}-historico`, pg)
    await pg.close()
    const base = pdfTxt || doc.texto
    const p = T.lerPdfPainel(base)
    const g = G.totais(todas)
    comparar(loja.rotulo, `${tela} (PDF do Histórico)`, 'PDF: total recebido', brl(gTot), brl(p.recebido ?? null), { decomp: decSem(todas) })
    comparar(loja.rotulo, `${tela} (PDF do Histórico)`, 'PDF: contas pagas', String(todas.filter((c) => c.vendida).length), String(p.contas), { decomp: decSem(todas) })
    comparar(loja.rotulo, `${tela} (PDF do Histórico)`, 'PDF: taxa de serviço', brl(g.taxaCent), brl(p.taxa ?? null))
    comparar(loja.rotulo, `${tela} (PDF do Histórico)`, 'PDF: itens vendidos', String(g.itens), String(p.itens), { decomp: decZeradas(todas) })
    const gf = G.porForma(todas)
    const difP: string[] = []
    for (const [mt, k] of [['CREDIT', 'CREDIT'], ['DEBIT', 'DEBIT'], ['PIX', 'PIX'], ['CASH', 'CASH']] as const) { const e = gf.get(mt)?.valorCent ?? 0; const m = p.formas[k]; if (e && m !== e) difP.push(`${FORMA_ROTULO[mt]}: esperado ${brl(e)}, PDF ${brl(m ?? null)}`) }
    comparar(loja.rotulo, `${tela} (PDF do Histórico)`, 'PDF: valor de cada forma de pagamento', '0 diferenças', `${difP.length} diferenças`, { decomp: lista(difP) })
  }
  // ---- B) Relatórios: um mês, Excel e PDF completo
  const ms = meses(dd.contas).filter((m) => G.totais(dd.contas, { de: `${m}-01`, ate: `${m}-31` }).contas > 0)
  const m = ms[ms.length - 1]
  if (m) {
    const de = `${m}-01`, ate = ultimoDiaDoMes(m) > HOJE ? HOJE : ultimoDiaDoMes(m)
    const j = { de, ate }
    await abrirAba(a, 'Relatórios')
    await estavel(a.page, (t) => /Relatório de vendas/.test(t))
    await periodo(a, de, ate)
    const gm = G.totais(dd.contas, j)
    const [dl2] = await Promise.all([a.page.waitForEvent('download', { timeout: 120000 }), a.page.getByRole('button', { name: 'Excel' }).first().click()])
    const arq2 = path.join(SAIDA, 'arquivos', `${slug}-relatorios-${m}.xlsx`)
    await dl2.saveAs(arq2)
    const ab2 = await lerXlsx(arq2)
    const T2 = `${tela} (Relatórios, ${m})`
    const p2 = ab2.get('Painel') ?? []
    const dsM = G.vendidas(dd.contas, j)
    const contasMesTodas = dd.contas.filter((c) => c.dia >= de && c.dia <= ate)
    comparar(loja.rotulo, T2, 'Excel: total recebido', brl(gm.faturamentoCent), brl(c100(painelValor(p2, 'Total recebido'))), { decomp: decSem(dsM) })
    comparar(loja.rotulo, T2, 'Excel: contas pagas', String(gm.contas), String(painelValor(p2, 'Contas pagas')), { decomp: decSem(dsM) })
    comparar(loja.rotulo, T2, 'Excel: itens vendidos', String(gm.itens), String(painelValor(p2, 'Itens vendidos')), { decomp: decZeradas(contasMesTodas) })
    comparar(loja.rotulo, T2, 'Excel: taxa de serviço', brl(gm.taxaCent), brl(c100(painelValor(p2, 'Taxa de serviço'))))
    const v2 = (ab2.get('Vendas') ?? []).slice(1)
    const contasMes = dd.contas.filter((c) => c.dia.startsWith(m) && c.dia >= de && c.dia <= ate)
    const kLinha = (r: any[]) => `${r[1]}|${Math.round(Number(r[12] ?? 0) * 100)}`
    const kConta = (c: G.Conta) => `${c.tipo === 'counter' ? 'Balcão' : `Mesa ${c.mesaNumero ?? '?'}`}|${c.valorCent}`
    const mg = multiset(contasMes, kConta), mx = multiset(v2, kLinha)
    const sobramX: string[] = [], faltamX: string[] = []
    for (const [k, xs] of mx) { const n = mg.get(k)?.length ?? 0; if (xs.length > n) sobramX.push(`${k.replace('|', ' ')}`) }
    for (const [k, cs] of mg) { const n = mx.get(k)?.length ?? 0; if (cs.length > n) faltamX.push(...cs.slice(0, cs.length - n).map(descConta)) }
    comparar(loja.rotulo, T2, 'Excel: linhas da aba Vendas (contas pagas, inclusive zeradas) do mês', String(contasMes.length), String(v2.length), { decomp: `linhas da planilha sem conta no gabarito: ${lista(sobramX, 4) || 'nenhuma'}; contas do gabarito sem linha: ${lista(faltamX, 4) || 'nenhuma'}` })
    comparar(loja.rotulo, T2, 'Excel: soma da coluna Recebido', brl(gm.faturamentoCent), brl(v2.reduce((s, r) => s + Math.round(Number(r[12] ?? 0) * 100), 0)))
    // PDF completo (Relatórios)
    const marca2 = a.d.marcaDocs()
    await a.page.getByRole('button', { name: 'PDF completo' }).click()
    let doc2: any
    for (let i = 0; i < 60 && !doc2; i++) { await sleep(500); doc2 = a.d.docsDesde(marca2).find((x: any) => x.html) }
    if (!doc2) erros.push(`${loja.rotulo}: o PDF completo dos Relatórios não abriu`)
    else {
      const pg = await a.d.ctx.newPage()
      const t2 = await textoDoPdf(doc2.html, `${slug}-relatorios-${m}`, pg)
      await pg.close()
      const base = (t2 || doc2.texto).replace(/\s+/g, ' ')
      const tem = (v: number) => base.includes(G.brl(v))
      const T3 = `${tela} (PDF completo, ${m})`
      comparar(loja.rotulo, T3, 'PDF completo: faturamento do período aparece', `R$ ${G.brl(gm.faturamentoCent)}`, tem(gm.faturamentoCent) ? `R$ ${G.brl(gm.faturamentoCent)}` : 'valor ausente')
      comparar(loja.rotulo, T3, 'PDF completo: taxa de serviço aparece', `R$ ${G.brl(gm.taxaCent)}`, tem(gm.taxaCent) ? `R$ ${G.brl(gm.taxaCent)}` : 'valor ausente')
      const ausentes: string[] = []
      for (const [mt, v] of G.porForma(dd.contas, j)) if (!tem(v.valorCent)) ausentes.push(`${FORMA_ROTULO[mt] ?? mt} ${brl(v.valorCent)}`)
      comparar(loja.rotulo, T3, 'PDF completo: valor de cada forma de pagamento aparece', '0 ausentes', `${ausentes.length} ausentes`, { decomp: lista(ausentes) })
    }
    // ---- C) Fechamento do dia (Excel pela aba Relatórios, "Baixar Excel"): o dia mais forte do mês
    const porDia = [...G.faturamentoPorDia(dd.contas, j).values()].sort((x, y) => y.valorCent - x.valorCent)[0]
    if (porDia) {
      const ins = a.page.locator('main input[type=date]')
      await ins.nth(2).fill(porDia.dia)
      await sleep(400)
      const [dl3] = await Promise.all([a.page.waitForEvent('download', { timeout: 120000 }), a.page.getByRole('button', { name: 'Baixar Excel' }).click()])
      const arq3 = path.join(SAIDA, 'arquivos', `${slug}-fechamento-${porDia.dia}.xlsx`)
      await dl3.saveAs(arq3)
      const ab3 = await lerXlsx(arq3)
      const p3 = ab3.get('Painel') ?? []
      const gd = G.totais(dd.contas, { de: porDia.dia, ate: porDia.dia })
      const T4 = `${tela} (Fechamento do dia ${dataBR(porDia.dia)})`
      const turnoDe = (c: G.Conta) => dd.pedidos.find((x) => x.id === c.principalId)?.pagamento?.turnoId ?? null
      const doDia = G.vendidas(dd.contas, { de: porDia.dia, ate: porDia.dia })
      const semTurno = doDia.filter((c) => !turnoDe(c))
      const decT = semTurno.length ? `${semTurno.length} contas do dia sem turno de caixa no pagamento (${brl(semTurno.reduce((s, c) => s + c.valorCent, 0))}): ${lista(semTurno.map(descConta), 4)}` : decSem(doDia)
      comparar(loja.rotulo, T4, 'Excel do fechamento: total recebido do dia', brl(gd.faturamentoCent), brl(c100(painelValor(p3, 'Total recebido'))), { decomp: decT })
      comparar(loja.rotulo, T4, 'Excel do fechamento: contas pagas do dia', String(gd.contas), String(painelValor(p3, 'Contas pagas')), { decomp: decT })
      const v3 = (ab3.get('Vendas') ?? []).slice(1)
      const foraDia = G.contasNoDiaErrado(dd.contas).filter((c) => c.dia === porDia.dia && c.diaCriacao !== porDia.dia)
      comparar(loja.rotulo, T4, 'Excel do fechamento: soma da coluna Recebido das vendas do dia', brl(gd.faturamentoCent), brl(v3.reduce((s, r) => s + Math.round(Number(r[12] ?? 0) * 100), 0)), { decomp: foraDia.length ? `${foraDia.length} contas pagas no dia mas criadas antes (pedido pending reaproveitado; o fechamento usa o dia da criação): ${lista(foraDia.map((c) => `${descConta(c)} criada em ${dataBR(c.diaCriacao)}`), 4)}` : undefined })
    }
  }
  void browser
}

// ---------------------------------------------------------------- execução ----
const t0 = Date.now()
function gravarSaidas() {
  const lista2 = ordenarFalhas(falhas)
  fs.writeFileSync(path.join(SAIDA, 'falhas-faturamento.md'), formatarListaFalhas(lista2, { visitas: passos.length, telas: new Set(passos.map((p) => `${p.loja}/${p.tela}`)).size, logins: lojasAlvo.length }).replace('# Falhas do robô do Vendas (passeio por todas as telas)', '# Falhas do robô de relatórios e faturamento do Vendas (ticket 20)'))
  fs.writeFileSync(path.join(SAIDA, 'passos-faturamento.json'), JSON.stringify(passos, null, 1))
  fs.writeFileSync(path.join(SAIDA, 'passos-faturamento.md'), ['# Conferências de relatórios e faturamento (cada linha: gabarito x tela/arquivo)', '', '| Loja | Tela | Passo | Esperado | Mostrado | Resultado |', '|---|---|---|---|---|---|',
    ...passos.map((p) => `| ${p.loja} | ${p.tela} | ${p.passo} | ${p.esperado} | ${p.mostrado} | ${p.ok ? 'ok' : p.explicacao ? 'REGRA' : 'DIVERGE'} |`), '', '## Diferenças explicadas por regra', '', ...regras.map((r) => `- ${r}`), '', '## Erros do robô / ambiente', '', ...erros.map((e) => `- ${e}`), ''].join('\n'))
  const resumo = { rodada: ID_RODADA, conferencias: passos.length, ok: passos.filter((p) => p.ok).length, divergencias: falhas.filter((f) => f.gravidade === 1).length, regras: regras.length, errosDoRobo: erros.length, segundos: Math.round((Date.now() - t0) / 1000),
    sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(SAIDA, 'falhas-faturamento.md'))).digest('hex') }
  fs.writeFileSync(path.join(SAIDA, 'resumo-faturamento.json'), JSON.stringify(resumo, null, 1))
  return resumo
}

const db = await D.conectar(RAIZ)
if (!MARCA) {
  const t = (await db.query('select limpa_em from ntb_local.copia_limpa where id = 1')).rows[0]?.limpa_em as Date | undefined
  if (!t) sair('sem ROBO_MARCA e sem a hora do restore (ntb_local.copia_limpa): rode "scripts/local/local.sh resetar" ou passe ROBO_MARCA=<ISO>')
  MARCA = t!.toISOString()
}
progresso(`MARCA (a partir daqui o que mudou no banco foi feito pelos robôs): ${MARCA}`)
const browser = await chromium.launch(process.env.ROBO_CANAL ? { channel: process.env.ROBO_CANAL } : undefined)
const lojasDados = new Map<string, Dados>()
try {
  if (FASES.has('cenario')) for (const loja of lojasAlvo) { try { await cenario(loja) } catch (e) { erros.push(`cenário ${loja.rotulo}: ${(e as Error).message.split('\n')[0]}`) } }
  async function unidade(loja: { slug: string; rotulo: string }) {
    const dd = await carregar(db, loja.slug)
    lojasDados.set(loja.rotulo, dd)
    fs.writeFileSync(path.join(SAIDA, `gabarito-${slugArq(loja.rotulo)}.json`), JSON.stringify({ loja: loja.rotulo, totais: G.totais(dd.contas), porDia: [...G.faturamentoPorDia(dd.contas).values()], porMes: [...G.faturamentoPorMes(G.faturamentoPorDia(dd.contas)).values()], contasNoDiaErrado: G.contasNoDiaErrado(dd.contas).map((c) => ({ ...c, itens: undefined, itensTaxa: undefined, cancelados: undefined })) }, null, 1))
    progresso(`=== ${loja.rotulo}: ${dd.pedidos.length} pedidos, ${dd.contas.length} contas, gabarito ${brl(G.totais(dd.contas).faturamentoCent)} ===`)
    const a = await aparelho(browser, `fat-${loja.slug}`)
    try {
      await entrar(a, donoDe(loja.slug))
      const fase = async (nome: string, f: () => Promise<void>) => { if (!FASES.has(nome)) return; try { await f() } catch (e) { erros.push(`${loja.rotulo} fase ${nome}: ${(e as Error).message.split('\n')[0]}`); await print(a, `${loja.rotulo}-erro-${nome}`) } }
      await fase('hist', () => faseHistorico(a, loja, dd))
      await fase('rel', () => faseRelatorios(a, loja, dd))
      await fase('dias', () => faseDias(a, loja, dd))
      await fase('resumo', () => faseResumo(a, loja, dd))
      await fase('exc', () => faseExcecoes(a, loja, dd, db))
      await fase('notas', () => faseNotas(a, loja, dd))
      await fase('arq', () => faseArquivos(a, loja, dd, browser))
    } catch (e) { erros.push(`${loja.rotulo}: ${(e as Error).message.split('\n')[0]}`) }
    a.prot.salvar(`fat-${loja.slug}`)
    await a.d.fechar()
  }
  const par = Number(process.env.ROBO_PARALELO ?? 3)
  const fila = [...lojasAlvo]
  await Promise.all(Array.from({ length: Math.min(par, fila.length) }, async () => { while (fila.length) await unidade(fila.shift()!) }))
} finally {
  await browser.close()
  await db.end()
  const r = gravarSaidas()
  console.log(JSON.stringify(r))
  process.exitCode = falhas.length || erros.length ? 1 : 0
}
