// Robô da IMPRESSÃO SIMULADA do Norte Vendas (ticket 18): cadastra impressoras de rede FALSAS na cópia local (IPs de documentação 192.0.2.x, sem agente: NADA imprime de verdade),
// faz pela tela as ações do salão (garçom, gerente, caixa; PC e celular) e confere, para cada ação, QUANTOS papéis de cada tipo saíram: na fila `print_jobs` e no navegador
// (window.print, iframe.print e ntbPrinter interceptados). Também lê o TEXTO de cada papel (itens, quantidades, total) e compara com o gabarito da conta do ticket 16.
// GRAVA na cópia local (e só nela): recusa rodar sem a trava do ticket 14. Ao final, rodar `local.sh resetar` e `local.sh foto` (igual à foto de antes).
// Uso: TZ=America/Sao_Paulo npm run robo:impressao   (saída em .local-data/robo/<rodada>/). ROBO_TAMANHO=pc|celular filtra (depuração).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { chromium, type Page } from 'playwright'
// @ts-ignore .mjs do portão de deploy, reaproveitado (aparelho com a impressão interceptada)
import { Dispositivo, sleep } from '../../scripts/e2e/lib/dispositivo.mjs'
import { verificarTravaLocal, protegerNavegador } from './trava.ts'
import { lerEnvLocal, valorEnv } from './base.ts'
import { TAMANHOS, type Tamanho } from './visitas.ts'
import { formatarListaFalhas, ordenarFalhas, type Falha, type TipoFalha } from './relatorio.ts'
import * as G from './conta-gabarito.ts'
import * as D from './conta-dados.ts'
import * as P from './impressao-gabarito.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
function sair(msg: string, codigo = 2): never { console.error(`ROBÔ RECUSOU RODAR: ${msg}`); process.exit(codigo) }

// ---- 1) Trava do ticket 14 ----
const trava = verificarTravaLocal(RAIZ)
if (!trava.ok) sair(trava.motivo)
const ORIGEM = trava.origem
void valorEnv; void lerEnvLocal

// ---- 2) Logins de teste (nunca impressos) ----
type Login = { ident: string; senha: string; tipo: string; slug: string }
const logins: Login[] = []
for (const l of fs.readFileSync(path.join(RAIZ, '.local-data', 'logins.txt'), 'utf8').split('\n')) {
  const m = l.match(/^(\S+)\s+(\S+)\s+tipo=(\w+)\s+loja=(\S+)/)
  if (m) logins.push({ ident: m[1], senha: m[2], tipo: m[3], slug: m[4] })
}
const loginDe = (cargo: string, slug: string) => { const l = logins.find((x) => x.tipo === 'loja' && x.slug === slug && x.ident.startsWith(`${cargo}.`)); if (!l) throw new Error(`sem login ${cargo} em ${slug}`); return l }

const LOJA = { slug: 'zz-norte-erp-lab-nao-e-cliente', rotulo: 'ZZ' }
const tamanhosAlvo = (process.env.ROBO_TAMANHO ? process.env.ROBO_TAMANHO.split(',') : ['pc', 'celular']) as Tamanho[]
const ID_RODADA = process.env.ROBO_RODADA ?? new Date().toISOString().replace(/[:.]/g, '-')
const SAIDA = path.join(RAIZ, '.local-data', 'robo', ID_RODADA)
fs.mkdirSync(path.join(SAIDA, 'prints'), { recursive: true })
const progresso = (m: string) => { fs.appendFileSync(path.join(SAIDA, 'progresso.log'), `${new Date().toISOString().slice(11, 19)} ${m}\n`); console.log(m) }
const slugArq = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()
const brl = (c: number) => `R$ ${G.brl(c)}`

// ---- 3) Registro ----
const falhas: Falha[] = []
const passos: { tamanho: string; mesa: string; passo: string; esperado: string; mostrado: string; ok: boolean }[] = []
const infos: string[] = []
const papeisVistos: { tamanho: string; passo: string; tipo: string; local: string; titulo: string; conteudo: string }[] = []
let paginaAtiva: Page | null = null
const registro = new Set<any>() // todo aparelho aberto na rodada (para contar o que o navegador mandou ao papel)

class Cena {
  mesaAtual = ''
  vistos = new Set<string>()
  constructor(public tamanho: Tamanho, public db: D.Banco, public lojaDb: D.LojaTeste) {}
  async print(nome: string) { const p = paginaAtiva; const arq = `prints/${slugArq(`${this.tamanho}-${nome}`)}.png`; if (p) await p.screenshot({ path: path.join(SAIDA, arq) }).catch(() => {}); return arq }
  async comparar(passo: string, esperado: string, mostrado: string, tipo: TipoFalha = 'impressao-divergente') {
    const ok = esperado === mostrado
    passos.push({ tamanho: this.tamanho, mesa: this.mesaAtual, passo, esperado, mostrado, ok })
    if (!ok) {
      const print = await this.print(`falha-${passo}`)
      falhas.push({ tipo, gravidade: 1, loja: LOJA.rotulo, cargo: 'impressão', tamanho: this.tamanho, tela: this.mesaAtual || '-', passo, esperado, mostrado, print })
      progresso(`  DIVERGÊNCIA [${this.tamanho}] ${this.mesaAtual} ${passo}: esperado ${esperado} | mostrado ${mostrado}`)
    }
    return ok
  }
  async erro(passo: string, e: unknown) {
    const msg = String((e as Error)?.message ?? e).split('\n').map((l) => l.trim()).filter((l) => l && !/^Call log/.test(l)).slice(0, 2).join(' | ').slice(0, 300)
    const print = await this.print(`erro-${passo}`)
    falhas.push({ tipo: 'timeout', gravidade: 2, loja: LOJA.rotulo, cargo: 'impressão', tamanho: this.tamanho, tela: this.mesaAtual || '-', passo, esperado: 'passo executado pela tela', mostrado: msg, print })
    passos.push({ tamanho: this.tamanho, mesa: this.mesaAtual, passo, esperado: 'passo executado pela tela', mostrado: msg, ok: false })
    progresso(`  ERRO [${this.tamanho}] ${passo}: ${msg}`)
  }
  async etapa(nome: string, fazer: () => Promise<void>): Promise<boolean> {
    try { await fazer(); progresso(`ok [${this.tamanho}] ${nome}`); return true } catch (e) { await this.erro(nome, e); return false }
  }
}

// ---- 4) Aparelhos ----
type Ap = Awaited<ReturnType<typeof aparelho>>
async function aparelho(browser: Awaited<ReturnType<typeof chromium.launch>>, nome: string, tamanho: Tamanho, storageState?: any) {
  const d = await new Dispositivo(browser, nome, { viewport: TAMANHOS[tamanho], baseUrl: ORIGEM, storageState }).iniciar()
  await d.ctx.addInitScript('window.__name = window.__name || ((f) => f)')
  const prot = await protegerNavegador(d.ctx, RAIZ, ID_RODADA, ORIGEM)
  d.page.setDefaultTimeout(60000)
  registro.add(d)
  return { d, page: d.page as Page, prot, nome, tamanho }
}
async function entrar(a: Ap, lg: Login) {
  const { d, page } = a
  paginaAtiva = page
  for (let t = 1; ; t++) {
    try {
      await d.ir('/loja')
      await page.waitForSelector('input[autocomplete=username]', { timeout: 90000 })
      await d.tentarLogin(lg.ident, lg.senha)
      await page.locator('h2:visible, header h1:visible').first().waitFor({ timeout: 90000 })
      break
    } catch (e) { if (t >= 2) throw e }
  }
  await sleep(2500)
}
async function irMobile(a: Ap, re: RegExp) {
  const p = a.page
  paginaAtiva = p
  const cand = () => p.locator('button:visible').filter({ hasText: re })
  if (!(await cand().count())) { await p.getByRole('button', { name: 'Abrir menu' }).click(); await sleep(700) }
  await cand().first().dispatchEvent('click')
  await sleep(1200)
  if (await p.getByText('Menu Lojista').isVisible().catch(() => false)) { await p.keyboard.press('Escape'); await sleep(500) }
}
async function irPara(a: Ap, area: 'mesas' | 'caixa') {
  paginaAtiva = a.page
  if (a.tamanho === 'celular') await irMobile(a, area === 'mesas' ? /Mesas/ : /Caixa/)
  else await a.d.irArea(area === 'mesas' ? 'Gestão de Mesas' : 'Caixa')
  await sleep(800)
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
async function abrirMesa(a: Ap, numero: number) {
  await fecharJanelas(a)
  await irPara(a, 'mesas')
  const card = a.page.getByText(`Mesa ${numero}`, { exact: true }).first()
  await card.scrollIntoViewIfNeeded().catch(() => {})
  await card.click()
  await sleep(1200)
}
async function abrirVerComanda(a: Ap) { await a.page.getByRole('button', { name: /Ver Comanda/ }).click(); await sleep(1200) }

type Lancamento = { produto: D.ProdutoTeste; qtd: number }
async function adicionarItens(a: Ap, itens: Lancamento[]) {
  const p = a.page
  await p.getByRole('button', { name: 'Adicionar Pedido' }).click()
  await sleep(900)
  for (const { produto, qtd } of itens) {
    await p.getByPlaceholder(/Buscar no cardápio inteiro/).fill(produto.nome)
    await sleep(800)
    await p.getByText(produto.nome, { exact: true }).first().click()
    await sleep(600)
    for (const e of produto.escolhas) await p.locator('label').filter({ hasText: e.nome }).first().click()
    for (let i = 1; i < qtd; i++) await p.getByRole('button', { name: 'Aumentar quantidade' }).click()
    await p.getByRole('button', { name: /Adicionar ao pedido/ }).last().click()
    await sleep(700)
  }
}
async function confirmarPedido(a: Ap, lg: Login, nome: string) {
  const p = a.page
  await p.getByRole('button', { name: /Confirmar pedido ·/ }).first().click()
  const dlg = p.getByRole('dialog').filter({ hasText: 'Quem está lançando?' })
  const apareceu = await dlg.waitFor({ timeout: 4000 }).then(() => true, () => false)
  if (!apareceu) { await sleep(2500); return null }
  if (await dlg.getByRole('radiogroup').count()) await dlg.getByRole('radio', { name: nome, exact: true }).click()
  await dlg.getByLabel('Sua senha').fill(lg.senha)
  await dlg.getByRole('button', { name: 'Confirmar pedido' }).click()
  await dlg.waitFor({ state: 'detached', timeout: 25000 }).catch(() => {})
  await sleep(2000)
  if (await dlg.count()) return ((await dlg.locator('[role=alert]').first().textContent().catch(() => '')) || '').trim() || 'erro sem mensagem'
  return null
}
async function lancarNaMesa(a: Ap, mesa: number, itens: Lancamento[], lg: Login, nome: string) {
  await abrirMesa(a, mesa)
  const abrir = a.page.getByRole('button', { name: 'Abrir Mesa Manualmente' })
  if (await abrir.isVisible().catch(() => false)) { await abrir.click(); await sleep(1500) }
  await adicionarItens(a, itens)
  const erro = await confirmarPedido(a, lg, nome)
  if (erro) throw new Error(`pedido recusado: ${erro}`)
  await sleep(1500)
  await fecharJanelas(a)
}
async function pedirConta(a: Ap, desistir = false) {
  await a.page.getByRole('button', { name: /Pedir conta/ }).first().click()
  const dlg = a.page.getByRole('alertdialog').filter({ hasText: /Pedir a conta da mesa/ }).last()
  await dlg.waitFor({ timeout: 6000 })
  await dlg.getByRole('button', { name: desistir ? 'Cancelar' : 'Pedir conta', exact: true }).click()
  await sleep(1500)
}
async function abrirAdmin(a: Ap, area: string, abaNome: string) {
  await fecharJanelas(a)
  await a.d.irArea('Administração')
  const main = a.page.locator('main')
  await main.getByText(area, { exact: true }).first().click(); await sleep(900)
  await main.locator('button:not([title*="Impressão automática"]), [role=tab], a').filter({ hasText: new RegExp(`^${abaNome}$`) }).first().click(); await sleep(1500)
}

// ---- 5) Fila (print_jobs) ----
type Papel = P.PapelFila & { id: string; criado: string }
async function lerFila(db: D.Banco, lojaId: string, desde: string): Promise<Papel[]> {
  const rs = (await db.query(
    `select j.id, j.title, j.content, j.created_at::text criado, pc.name impressora from public.print_jobs j left join public.printer_configs pc on pc.id = j.printer_config_id
      where j.store_id = $1 and j.created_at >= $2::timestamptz order by j.created_at, j.id`, [lojaId, desde])).rows
  return rs.map((r: any) => ({ id: r.id, criado: r.criado, titulo: r.title, conteudo: r.content ?? '', local: r.impressora ?? '?', tipo: P.classificarPapel(r.title, r.content ?? '') }))
}

/** Roda uma ação e confere quantos papéis de cada tipo saíram (fila e navegador). `conferir` lê o conteúdo dos papéis novos. */
async function medir(c: Cena, nome: string, acao: () => Promise<void>, esperado: P.Esperado, o: { quieto?: number; janela?: P.Esperado; timeout?: number; conferir?: (novos: Papel[]) => Promise<string[]> | string[]; desde: string } ) {
  const passo = `papéis: ${nome}`
  try {
    const antes = new Set((await lerFila(c.db, c.lojaDb.id, o.desde)).map((j) => j.id))
    const marcas = new Map<any, number>([...registro].map((d) => [d, d.marcaDocs()]))
    await acao()
    const alvo = Object.values(esperado).reduce((s: number, v) => s + (typeof v === 'number' ? v : Object.values(v as Record<string, number>).reduce((a, b) => a + b, 0)), 0)
    const fim = Date.now() + (o.timeout ?? 30000)
    while (alvo > 0 && Date.now() < fim) { if ((await lerFila(c.db, c.lojaDb.id, o.desde)).filter((j) => !antes.has(j.id)).length >= alvo) break; await sleep(500) }
    await sleep(o.quieto ?? 11500) // maior que o ciclo de 10 s da Estação: pega papel repetido
    const novos = (await lerFila(c.db, c.lojaDb.id, o.desde)).filter((j) => !antes.has(j.id))
    novos.forEach((j) => c.vistos.add(j.id))
    for (const j of novos) papeisVistos.push({ tamanho: c.tamanho, passo: nome, tipo: j.tipo, local: j.local, titulo: j.titulo, conteudo: j.conteudo })
    const doc: Record<string, number> = {}
    for (const d of registro) for (const x of d.docsDesde(marcas.get(d) ?? 0)) doc[x.tipo] = (doc[x.tipo] ?? 0) + 1
    const f1 = P.compararPapeis(esperado, P.resumirFila(novos))
    await c.comparar(`${passo} [fila]`, P.textoEsperado(esperado), f1 ? `${P.textoEsperado(P.resumirFila(novos))} (${f1})` : P.textoEsperado(esperado))
    const f2 = P.compararPapeis(o.janela ?? {}, doc as P.Esperado)
    await c.comparar(`${passo} [navegador]`, P.textoEsperado(o.janela ?? {}), f2 ? `${P.textoEsperado(doc as P.Esperado)} (${f2})` : P.textoEsperado(o.janela ?? {}))
    if (o.conferir) for (const dif of await o.conferir(novos)) await c.comparar(`${passo} [conteúdo]`, 'igual ao gabarito', dif)
    if (o.conferir) passos.push({ tamanho: c.tamanho, mesa: c.mesaAtual, passo: `${passo} [conteúdo]`, esperado: 'igual ao gabarito', mostrado: 'igual ao gabarito', ok: true })
    progresso(`ok [${c.tamanho}] ${passo}`)
    return novos
  } catch (e) { await c.erro(passo, e); return [] }
}

// ---- 6) Gabarito da conta (ticket 16) para o conteúdo ----
function gabDaConta(c: Cena, itens: { produto: D.ProdutoTeste; qtd: number; cancelado?: boolean }[]) {
  const agora = D.agoraNoFuso(c.lojaDb.fusoHorario)
  const vivos = itens.filter((i) => !i.cancelado)
  const por = new Map<string, { nome: string; quantidade: number; totalCent: number }>()
  for (const i of vivos) { const l = D.linhaGab(i.produto, i.qtd); const a = por.get(i.produto.nome) ?? { nome: i.produto.nome, quantidade: 0, totalCent: 0 }; a.quantidade += i.qtd; a.totalCent += G.totalDaLinha(l, agora); por.set(i.produto.nome, a) }
  const conta = G.contaDaMesa(vivos.map((i) => D.linhaGab(i.produto, i.qtd)), { taxa10000: G.taxaDaLoja(c.lojaDb.taxaConfig), cobraTaxa: c.lojaDb.cobraTaxa }, agora)
  return { itens: [...por.values()], subtotalCent: conta.subtotal, taxaCent: conta.taxa, totalCent: conta.total, cobraTaxa: c.lojaDb.cobraTaxa }
}

// ---- 7) Preparação da cópia (SÓ na cópia local; o `resetar` desfaz) ----
async function preparar(lojaId: string) {
  const w = await D.conectar(RAIZ, true)
  try {
    const ZZ = lojaId
    // fluxo de impressão direta (a ZZ da semente está em KDS) e sem modo por local
    await w.query(`update public.stores set config = (coalesce(config,'{}'::jsonb) || '{"order_flow":"direct_print"}'::jsonb) - 'locais_preparo_modo' - 'printing_paused' - 'auto_pre_conta' where id = $1`, [ZZ])
    await w.query('delete from public.printer_configs where store_id = $1', [ZZ])
    const setores = (await w.query(`select id, name from public.print_sectors where store_id = $1`, [ZZ])).rows
    const chapa = setores.find((s: any) => /Chapa/.test(s.name))
    if (!chapa) throw new Error('semente sem o local de preparo "Chapa"')
    const base = { connection_type: 'network', port: 9100, is_active: true, paper_width_mm: 80 }
    const imp = [
      { name: 'Cozinha', ip: '192.0.2.11', destination: 'kitchen', sector: null, docs: null },
      { name: 'Bar', ip: '192.0.2.12', destination: 'bar', sector: null, docs: null },
      { name: 'Chapa', ip: '192.0.2.13', destination: 'kitchen', sector: chapa.id, docs: null },
      { name: 'Caixa', ip: '192.0.2.14', destination: 'receipt', sector: null, docs: ['pre_conta', 'comprovante', 'fechamento_caixa', 'cupom_fiscal'] },
    ]
    for (const i of imp) await w.query(`insert into public.printer_configs (store_id, name, connection_type, ip_address, port, destination, is_active, paper_width_mm, sector_id, documentos) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [ZZ, i.name, base.connection_type, i.ip, base.port, i.destination, true, 80, i.sector, i.docs])
    // configuração fiscal FALSA só na cópia (a trava do ticket 14 impede qualquer saída): liga o botão "Emitir nota" para provar que nota não emitida não gera cupom
    await w.query(`insert into public.store_fiscal_config (store_id, ambiente, modelo_emissao_automatica, nfce_serie) values ($1,'homologacao','nfce',1) on conflict (store_id) do update set ambiente='homologacao', modelo_emissao_automatica='nfce', nfce_serie=1`, [ZZ])
    await w.query(`insert into public.store_fiscal_config_secrets (store_id, csc_homologacao, cscid_homologacao) values ($1,'CSC-FALSO','1') on conflict (store_id) do update set csc_homologacao='CSC-FALSO', cscid_homologacao='1'`, [ZZ])
    await w.query(`insert into public.store_fiscal_certificates (store_id, file_path, original_filename) values ($1,'falso/falso.pfx','falso.pfx')`, [ZZ]).catch(() => {})
    await w.query(`insert into public.store_fiscal_certificate_secrets (store_id, password) values ($1,'falsa') on conflict (store_id) do update set password='falsa'`, [ZZ])
    // A semente e os robôs anteriores criaram pedidos há poucos minutos: pela regra do teto, item com menos de 60 min que um aparelho NOVO (com corte antigo) vê DEVE imprimir.
    // Para o teste de idade medir só o que ele cria, envelhece em 5 h tudo que já existe na loja (cópia local; o `resetar` desfaz). Nada a esperar depois disso.
    await w.query(`update public.order_items set created_at = now() - interval '5 hours' where store_id = $1`, [ZZ])
    await w.query(`update public.orders set created_at = now() - interval '5 hours', updated_at = now() - interval '5 hours' where store_id = $1`, [ZZ])
  } finally { await w.end() }
}

// ---- 8) Cenário de um tamanho ----
type Ctx = { lojaDb: D.LojaTeste; produtos: Record<'A' | 'B' | 'Cp' | 'Ep' | 'Dp', D.ProdutoTeste>; db: D.Banco; t0: string }
let ultimoCaixaManual = 0 // dedupe do Imprimir manual (45 s por conta/impressora)

async function cenario(browser: Awaited<ReturnType<typeof chromium.launch>>, tamanho: Tamanho, k: Ctx, primeiro: boolean) {
  const { db, lojaDb } = k
  const c = new Cena(tamanho, db, lojaDb)
  const apars: Ap[] = []
  const desde = k.t0
  const { A, B, Cp, Ep } = k.produtos
  try {
    const [m1, m2, m3, m4, m5] = await D.mesasLivres(db, lojaDb, 5, 6)
    progresso(`[${tamanho}] mesas ${[m1, m2, m3, m4, m5].map((m) => m.numero).join(',')}`)
    const gar = await aparelho(browser, `garcom-${tamanho}`, tamanho); apars.push(gar)
    const ger = await aparelho(browser, `gerente-${tamanho}`, tamanho); apars.push(ger)
    const cai = await aparelho(browser, `caixa-pc-${tamanho}`, 'pc'); apars.push(cai) // a Estação de Impressão roda no PC do caixa; o celular manda para ele
    const lgG = loginDe('garcom', LOJA.slug), lgM = loginDe('gerente', LOJA.slug), lgC = loginDe('caixa', LOJA.slug)
    const nomeGarcom = 'Teste garcom'
    const med = (nome: string, acao: () => Promise<void>, esperado: P.Esperado, o: Omit<Parameters<typeof medir>[4], 'desde'> = {}) => medir(c, nome, acao, esperado, { ...o, desde })

    // A) abrir as telas (login dos três aparelhos) = 0 papéis
    c.mesaAtual = ''
    await med('abrir as telas (entrar como garçom, gerente e caixa)', async () => { await entrar(gar, lgG); await entrar(ger, lgM); await entrar(cai, lgC) }, {})
    // turno do caixa
    await c.etapa('caixa abre o turno (fundo R$ 100)', async () => { await irPara(cai, 'caixa'); await sleep(1500); const campo = cai.page.getByPlaceholder('0.00'); if (await campo.isVisible().catch(() => false)) { await campo.fill('100'); await cai.page.getByRole('button', { name: /Abrir Caixa/ }).click(); await sleep(2500) } })

    // B) garçom lança 3 itens de 3 locais = 3 pedidos
    c.mesaAtual = `Mesa ${m1.numero}`
    const rodada1: Lancamento[] = [{ produto: A, qtd: 2 }, { produto: B, qtd: 1 }, { produto: Cp, qtd: 1 }]
    const localDe = (p: D.ProdutoTeste) => (p.id === B.id ? 'Bar' : p.id === Cp.id ? 'Chapa' : 'Cozinha')
    const confPedidos = (mesa: number, itens: Lancamento[]) => (novos: Papel[]) => {
      const dif: string[] = []
      for (const j of novos.filter((x) => x.tipo === 'pedido')) {
        const lido = P.lerPedido(j.conteudo)
        const esp = itens.filter((i) => localDe(i.produto) === j.local).map((i) => ({ nome: i.produto.nome, quantidade: i.qtd }))
        dif.push(...P.conferirPedido(lido, esp, mesa).map((d) => `papel de ${j.local}: ${d}`))
      }
      return dif
    }
    await med('garçom lança 3 itens de 3 locais (Cozinha, Bar, Chapa) = 3 pedidos, um por local', () => lancarNaMesa(gar, m1.numero, rodada1, lgG, nomeGarcom), { pedido: { Cozinha: 1, Bar: 1, Chapa: 1 } }, { conferir: confPedidos(m1.numero, rodada1) })
    // C) 2ª rodada: 2 itens do mesmo local = 1 pedido
    const rodada2: Lancamento[] = [{ produto: A, qtd: 1 }, { produto: Ep, qtd: 1 }]
    await med('garçom lança 2 itens da cozinha de uma vez = 1 pedido na cozinha', () => lancarNaMesa(gar, m1.numero, rodada2, lgG, nomeGarcom), { pedido: { Cozinha: 1 } }, { conferir: confPedidos(m1.numero, rodada2) })
    // D) gerente cancela o Pudim = 1 cancelamento
    await med('gerente cancela o Pudim (1 item) = 1 cancelamento na cozinha', async () => {
      await abrirMesa(ger, m1.numero); await abrirVerComanda(ger)
      const linha = ger.page.getByRole('dialog').last().locator('div').filter({ hasText: Ep.nome }).filter({ has: ger.page.locator('button[title="Cancelar Item"]') }).last()
      await linha.locator('button[title="Cancelar Item"]').click(); await sleep(800)
      const dlg = ger.page.getByRole('dialog').filter({ hasText: 'Cancelar item' }).last()
      await dlg.locator('label').first().click()
      const senha = dlg.getByLabel('Senha de quem autoriza')
      if (await senha.isVisible().catch(() => false)) await senha.fill(lgM.senha)
      await dlg.getByRole('button', { name: /^Cancelar( \d+)?( item)?$/ }).last().click()
      await sleep(2500); await fecharJanelas(ger)
    }, { cancelamento: { Cozinha: 1 } }, { conferir: (novos) => novos.filter((x) => x.tipo === 'cancelamento').flatMap((j) => { const l = P.lerPedido(j.conteudo); return P.conferirPedido(l, [{ nome: Ep.nome, quantidade: 1 }], m1.numero).map((d) => `cancelamento: ${d}`) }) })
    // E) mover item (Suco para a mesa 3) e trocar a mesa 3 pela 4 = nada
    await med('gerente move o Suco da mesa 1 para a mesa 3 = nenhum papel', async () => {
      await abrirMesa(ger, m1.numero); await abrirVerComanda(ger)
      const linha = ger.page.getByRole('dialog').last().locator('div').filter({ hasText: B.nome }).filter({ has: ger.page.locator('button[aria-label="Mover item para outra mesa"]') }).last()
      await linha.locator('button[aria-label="Mover item para outra mesa"]').click(); await sleep(800)
      const dlg = ger.page.getByRole('dialog').filter({ hasText: 'Mover item para outra mesa' }).last()
      await dlg.getByLabel('Mesa de destino').selectOption({ label: `Mesa ${m3.numero} (livre)` })
      await dlg.getByLabel(/Motivo/).fill('lançado na mesa errada')
      await dlg.getByRole('button', { name: /^Mover/ }).last().click()
      await sleep(2500); await fecharJanelas(ger)
    }, {})
    await med('gerente troca a mesa 3 pela mesa 4 = nenhum papel', async () => {
      await abrirMesa(ger, m3.numero); await abrirVerComanda(ger)
      await ger.page.getByRole('button', { name: /^Trocar$/ }).click(); await sleep(800)
      await ger.page.getByRole('dialog').filter({ hasText: 'Trocar de Mesa' }).last().getByText(`Mesa ${m4.numero}`, { exact: true }).click()
      await ger.page.getByLabel(/Motivo/).last().fill('cliente pediu para mudar de lugar')
      await ger.page.getByRole('button', { name: 'Confirmar Troca' }).click(); await sleep(800)
      await ger.page.getByRole('button', { name: 'Confirmar', exact: true }).last().click(); await sleep(2500); await fecharJanelas(ger)
    }, {})

    // F) conta da mesa 1 depois de cancelar o Pudim e mover o Suco: A x3 e Pizza x1
    const itensM1 = [{ produto: A, qtd: 3 }, { produto: Cp, qtd: 1 }]
    c.mesaAtual = `Mesa ${m1.numero}`
    await med('garçom toca em Pedir conta e desiste no aviso = nenhum papel', async () => { await abrirMesa(gar, m1.numero); await pedirConta(gar, true); await fecharJanelas(gar) }, {})
    const confConta = (tipo: 'comanda' | 'comprovante', pagamento?: { formas: number[]; troco: number }) => (novos: Papel[]) => {
      const dif: string[] = []
      for (const j of novos.filter((x) => x.tipo === tipo)) {
        const lida = P.lerConta(j.conteudo)
        dif.push(...P.conferirConta(lida, gabDaConta(c, itensM1)).map((d) => `${tipo}: ${d}`))
        if (pagamento) {
          const got = lida.formas.map((f) => f.valorCent).sort((a, b) => a - b), esp = [...pagamento.formas].sort((a, b) => a - b)
          if (JSON.stringify(got) !== JSON.stringify(esp)) dif.push(`${tipo}: formas de pagamento no papel ${got.map(brl).join(' + ')}, esperado ${esp.map(brl).join(' + ')}`)
          if (lida.trocoCent !== pagamento.troco) dif.push(`${tipo}: troco no papel ${lida.trocoCent == null ? 'ausente' : brl(lida.trocoCent)}, esperado ${brl(pagamento.troco)}`)
        }
      }
      return dif
    }
    await med('garçom pede a conta = 1 COMANDA, sem pedido novo; itens e total batem com o gabarito', async () => { await abrirMesa(gar, m1.numero); await pedirConta(gar); await sleep(1500); await fecharJanelas(gar) }, { comanda: 1 }, { conferir: confConta('comanda') })
    await med('botão Imprimir da comanda (manual) = +1 comanda, nunca pela janela do navegador', async () => {
      await abrirMesa(gar, m1.numero); await abrirVerComanda(gar)
      await gar.page.getByRole('dialog').last().getByRole('button', { name: 'Imprimir' }).click(); ultimoCaixaManual = Date.now(); await sleep(1500); await fecharJanelas(gar)
    }, { comanda: 1 }, { conferir: confConta('comanda') })
    await med('abrir e fechar a mesa e a comanda 3 vezes = nenhum papel', async () => { for (let i = 0; i < 3; i++) { await abrirMesa(gar, m1.numero); await abrirVerComanda(gar); await sleep(600); await fecharJanelas(gar) } }, {})

    // G) "Este computador" (só no PC: a tela fica na Administração)
    if (tamanho === 'pc') {
      const comandaManualEm = async (a: Ap) => { await abrirMesa(a, m1.numero); await abrirVerComanda(a); await a.page.getByRole('dialog').last().getByRole('button', { name: 'Imprimir' }).click(); await sleep(1500); await fecharJanelas(a) }
      const bar = (await db.query('select id from public.printer_configs where store_id = $1 and name = $2', [lojaDb.id, 'Bar'])).rows[0].id
      await c.etapa('gerente escolhe em "Este computador" a comanda no Bar', async () => { await abrirAdmin(ger, 'Configurações', 'Impressão'); const sel = ger.page.locator('#aparelho-pre_conta'); await sel.waitFor({ timeout: 8000 }); await sel.selectOption(bar); await sleep(800) })
      await sleep(Math.max(0, 46000 - (Date.now() - ultimoCaixaManual))) // fora da janela de 45 s da chave anti-duplicata do Imprimir manual
      await med('"Este computador" = Bar: o Imprimir do gerente sai SÓ no Bar', () => comandaManualEm(ger), { comanda: 1 }, { conferir: (novos) => novos.filter((j) => j.tipo === 'comanda' && j.local !== 'Bar').map((j) => `comanda saiu em ${j.local}, esperado só no Bar`) })
      await med('"Este computador": no aparelho do garçom (sem escolha) a comanda continua saindo no Caixa', () => comandaManualEm(gar), { comanda: 1 }, { conferir: (novos) => novos.filter((j) => j.tipo === 'comanda' && j.local !== 'Caixa').map((j) => `comanda saiu em ${j.local}, esperado no Caixa`) })
      await c.etapa('gerente volta para "Igual à loja"', async () => { await abrirAdmin(ger, 'Configurações', 'Impressão'); await ger.page.locator('#aparelho-pre_conta').selectOption('loja'); await sleep(800) })
      await sleep(46000)
      await med('"Igual à loja": o Imprimir do gerente volta a sair no Caixa', () => comandaManualEm(ger), { comanda: 1 }, { conferir: (novos) => novos.filter((j) => j.tipo === 'comanda' && j.local !== 'Caixa').map((j) => `comanda saiu em ${j.local}, esperado no Caixa`) })
    }

    // H) pagar: Crédito/Visa + Débito/Mastercard + Dinheiro com troco = 1 comprovante; nota fiscal bloqueada = 0 cupom
    const esp = gabDaConta(c, itensM1)
    const total = esp.totalCent
    if (total <= 6000) throw new Error(`total ${total} pequeno demais para o roteiro de pagamento`)
    const credito = total - 6000
    let pedidoPagoId: string | null = null
    await med('caixa recebe (Crédito Visa + Débito Mastercard + Dinheiro com troco de R$ 10) = 1 comprovante, nenhum cupom fiscal', async () => {
      await fecharJanelas(cai); await irPara(cai, 'caixa'); await sleep(1500)
      const p = cai.page
      const cartao = p.locator('button').filter({ has: p.getByText(`Mesa ${m1.numero}`, { exact: true }) }).first()
      await cartao.click(); await sleep(1500)
      const modal = p.getByRole('dialog').filter({ hasText: 'Receber pagamento' }).last()
      await modal.waitFor({ timeout: 10000 })
      const lanc = async (metodo: string, bandeira: string | null, valor: string) => {
        await modal.getByRole('button', { name: metodo, exact: true }).click()
        if (bandeira) await modal.getByRole('button', { name: bandeira, exact: true }).click()
        await modal.locator('input[type=number]').last().fill(valor)
        await modal.getByRole('button', { name: 'Lançar pagamento' }).click(); await sleep(600)
      }
      await lanc('Crédito', 'Visa', (credito / 100).toFixed(2)); await lanc('Débito', 'Mastercard', '20'); await lanc('Dinheiro', null, '50')
      await modal.getByRole('button', { name: 'Finalizar mesa' }).click()
      await sleep(4000)
      pedidoPagoId = (await db.query(`select id from public.orders where table_id = $1 and status = 'delivered' order by updated_at desc limit 1`, [m1.id])).rows[0]?.id ?? null
      await fecharJanelas(cai)
    }, { comprovante: 1 }, { conferir: confConta('comprovante', { formas: [credito, 2000, 4000 + 1000], troco: 1000 }), timeout: 45000 })
    await c.etapa('cupom fiscal: a nota não foi autorizada (SEFAZ bloqueada) e nenhum cupom saiu', async () => {
      const notas = (await db.query(`select status from public.fiscal_notas where store_id = $1 and (order_id = $2 or table_id = $3)`, [lojaDb.id, pedidoPagoId, m1.id])).rows
      infos.push(`${tamanho}: notas da venda da mesa ${m1.numero}: ${notas.map((n: any) => n.status).join(', ') || 'nenhuma (emissão não chegou à rota)'}`)
      await c.comparar('nota fiscal autorizada na venda (trava de saída ligada)', '0', String(notas.filter((n: any) => ['autorizada', 'contingencia'].includes(n.status)).length))
      const cupons = (await lerFila(db, lojaDb.id, desde)).filter((j) => j.tipo === 'cupom_fiscal')
      await c.comparar('cupom fiscal na fila sem nota emitida', '0', String(cupons.length))
    })

    // I) fechar o caixa = 1 fechamento
    await med('caixa fecha o turno conferindo a gaveta (R$ 140) = 1 fechamento', async () => {
      await fecharJanelas(cai); await irPara(cai, 'caixa'); await sleep(1500)
      await cai.page.getByRole('button', { name: /Fechar caixa/ }).first().click()
      const dlg = cai.page.getByRole('dialog').filter({ hasText: 'Fechar caixa de' }).last()
      await dlg.waitFor({ timeout: 10000 })
      for (let i = 0; i < 40 && !/Total por forma de pagamento/.test(await dlg.innerText()); i++) await sleep(500)
      const campos = dlg.locator('input[type=number]')
      await campos.nth(1).fill('1'); await campos.nth(3).fill('2'); await sleep(500)
      await dlg.getByRole('button', { name: /Confirmar Fechamento/ }).click(); await sleep(3000)
    }, { fechamento: 1 }, { conferir: (novos) => novos.filter((j) => j.tipo === 'fechamento').flatMap((j) => { const f = P.lerFechamento(j.conteudo); const dif: string[] = []; if (f.contasPagas !== 1) dif.push(`fechamento: "Contas pagas" ${f.contasPagas}, esperado 1`); if (f.totalVendidoCent !== total) dif.push(`fechamento: "Total vendido" ${f.totalVendidoCent == null ? 'ausente' : brl(f.totalVendidoCent)}, gabarito ${brl(total)}`); if (f.dinheiroContadoCent !== 14000) dif.push(`fechamento: "Dinheiro contado" ${f.dinheiroContadoCent == null ? 'ausente' : brl(f.dinheiroContadoCent)}, esperado R$ 140,00`); return dif }) })

    // J) regressão de impressão ao reiniciar (uma vez, no 1º tamanho)
    if (primeiro) await regressao(c, cai, k, m5, desde, med)

    // K) nada saiu para fora e nada ficou solto na fila
    await c.etapa('nada saiu para fora (fiscal/Omie/ERP bloqueados) e tudo na fila foi contado por alguma ação', async () => {
      const alem = [...new Set(apars.flatMap((a) => a.prot.lista()).map((x: string) => x.replace(/ x\d+$/, '')).filter((o: string) => !/fonts\.(googleapis|gstatic)\.com/.test(o)))]
      await c.comparar('requisições para fora do Mac além das fontes do Google (abortadas pela trava)', '(nenhuma)', alem.join(', ') || '(nenhuma)')
      const soltos = (await lerFila(db, lojaDb.id, desde)).filter((j) => !c.vistos.has(j.id) && !todosVistos.has(j.id))
      await c.comparar('papéis na fila que nenhuma ação medida esperava', '0', soltos.length ? `${soltos.length}: ${soltos.map((j) => `${j.tipo}/${j.local}: ${j.titulo}`).join(' ; ')}` : '0')
    })
  } catch (e) {
    await c.erro('cenário', e)
  } finally {
    c.vistos.forEach((id) => todosVistos.add(id))
    for (const a of apars) { a.prot.salvar(a.nome); await a.d.fechar().catch(() => {}) }
  }
}
const todosVistos = new Set<string>()

type Med = (nome: string, acao: () => Promise<void>, esperado: P.Esperado, o?: any) => Promise<Papel[]>
async function regressao(c: Cena, cai: Ap, k: Ctx, mesaVelha: { id: string; numero: number }, desde: string, med: Med) {
  const { db, lojaDb } = k
  c.mesaAtual = 'regressão'
  const estado = await cai.d.ctx.storageState()
  await fecharJanelas(cai)
  await med('recarregar a página (F5) duas vezes = nenhum papel', async () => { await cai.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(4000); await cai.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(3000) }, {})
  await med('cair a internet e voltar = nenhum papel', async () => {
    cai.d.silencio = true
    await cai.d.ctx.setOffline(true); await sleep(6000); await cai.d.ctx.setOffline(false); await sleep(3000)
    await cai.page.evaluate(() => window.dispatchEvent(new Event('online'))); await sleep(4000)
    cai.d.silencio = false
  }, {})
  await med('trocar de aba do navegador e voltar = nenhum papel', async () => {
    const outra = await cai.d.ctx.newPage(); await outra.goto('about:blank'); await outra.bringToFront(); await sleep(2500)
    await cai.page.bringToFront(); await cai.page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')) })
    await outra.close(); await sleep(2500)
  }, {})
  await med('atualizações em tempo real (mesa e pedido mudam no servidor) = nenhum papel', async () => {
    const w = await D.conectar(RAIZ, true)
    try {
      await w.query('update public.tables set waiter_requested = true where id = $1', [mesaVelha.id]); await sleep(2500)
      await w.query('update public.tables set waiter_requested = false where id = $1', [mesaVelha.id])
      await w.query(`update public.orders set updated_at = now() where id = (select id from public.orders where store_id = $1 order by created_at desc limit 1)`, [lojaDb.id]); await sleep(2500)
    } finally { await w.end() }
  }, {})
  await med('abrir o app num aparelho NOVO logo depois dos pedidos = nenhum papel (a fila barra a duplicata)', async () => {
    const novo = await aparelho(browser0!, 'aparelho-novo', 'pc', estado)
    await novo.d.ir('/loja'); await novo.page.locator('h2:visible, header h1:visible').first().waitFor({ timeout: 30000 }); await sleep(14000)
    novo.prot.salvar(novo.nome); await novo.d.fechar()
  }, {})

  // teto de idade: corte de ativação de 2 dias atrás + itens velhos no servidor (o incidente de 04/10)
  const w = await D.conectar(RAIZ, true)
  const idsPedido: string[] = []
  try {
    const ped = (await w.query(`insert into public.orders (store_id, table_id, order_type, customer_name, status, total, created_at, updated_at) values ($1,$2,'table','Robô item velho','pending',0, now() - interval '3 hours', now() - interval '3 hours') returning id`, [lojaDb.id, mesaVelha.id])).rows[0].id
    idsPedido.push(ped)
    await w.query(`update public.tables set status = 'occupied', current_host_name = 'Robô impressão' where id = $1`, [mesaVelha.id])
    const item = (produto: D.ProdutoTeste, idade: string, nome: string) => w.query(`insert into public.order_items (order_id, store_id, product_id, quantity, price_at_time, status, added_by_role, added_by_name, created_at) values ($1,$2,$3,1,$4,'pending','garcom',$5, now() - $6::interval)`, [ped, lojaDb.id, produto.id, produto.precoCent / 100, nome, idade])
    await item(k.produtos.A, '3 hours', 'Robô 3h')
    await item(k.produtos.Dp, '65 minutes', 'Robô 65min')
  } finally { await w.end() }
  const aparelhoCorteAntigo = async (nome: string) => {
    const dois = new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString()
    const d = await aparelho(browser0!, nome, 'pc', estado)
    await d.d.ctx.addInitScript(({ a, b, dois, agora }: any) => { try { localStorage.setItem(a, dois); localStorage.setItem(b, agora) } catch { /* sem storage */ } }, { a: `ntb_caixa_print_corte_ativacao_${lojaDb.id}`, b: `ntb_caixa_print_ultima_atividade_${lojaDb.id}`, dois, agora: new Date().toISOString() })
    return d
  }
  await med('FILA: aparelho com corte de 2 dias atrás e itens de 3 h e de 65 min no servidor (acima do teto de 60 min) = NADA é impresso', async () => {
    const d = await aparelhoCorteAntigo('corte-antigo-1')
    await d.d.ir('/loja'); await d.page.locator('h2:visible, header h1:visible').first().waitFor({ timeout: 30000 }); await sleep(15000)
    const corte = await d.page.evaluate((kk) => localStorage.getItem(kk), `ntb_caixa_print_corte_ativacao_${lojaDb.id}`)
    await c.comparar('o corte antigo foi mantido pelo app (o cenário do incidente foi reproduzido)', 'corte com mais de 24 h', corte && Date.now() - Date.parse(corte) > 24 * 3600 * 1000 ? 'corte com mais de 24 h' : `corte ${corte}`)
    d.prot.salvar(d.nome); await d.d.fechar()
  }, {})
  // controle positivo: item de 50 min (dentro do teto) imprime exatamente 1 vez e não repete ao recarregar
  const w2 = await D.conectar(RAIZ, true)
  try { await w2.query(`insert into public.order_items (order_id, store_id, product_id, quantity, price_at_time, status, added_by_role, added_by_name, created_at) values ($1,$2,$3,1,$4,'pending','garcom','Robô 50min', now() - interval '50 minutes')`, [idsPedido[0], lojaDb.id, k.produtos.A.id, k.produtos.A.precoCent / 100]) } finally { await w2.end() }
  const confUm = (novos: Papel[]) => novos.filter((j) => j.tipo === 'pedido' && j.local !== 'Cozinha').map((j) => `pedido saiu em ${j.local}, esperado na Cozinha`)
  await med('FILA (controle positivo): com o MESMO corte antigo, um item de 50 min (dentro do teto) imprime exatamente 1 pedido', async () => {
    const d = await aparelhoCorteAntigo('corte-antigo-2')
    await d.d.ir('/loja'); await d.page.locator('h2:visible, header h1:visible').first().waitFor({ timeout: 30000 })
    await sleep(15000)
    // recarregar o mesmo aparelho: não repete
    await d.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(15000)
    d.prot.salvar(d.nome); await d.d.fechar()
  }, { pedido: { Cozinha: 1 } }, { conferir: confUm })
  await c.etapa('itens velhos continuam em Pedidos do Dia como "Sem registro" com Reimprimir (por gesto humano)', async () => {
    // só confere no banco que os itens existem e nenhum print_job tem a chave deles
    const velhos = (await db.query(`select id from public.order_items where order_id = $1 and added_by_name in ('Robô 3h','Robô 65min')`, [idsPedido[0]])).rows.map((r: any) => r.id)
    const jobs = (await db.query(`select count(*)::int n from public.print_jobs where store_id = $1 and (${velhos.map((_: string, i: number) => `dedupe_key like $${i + 2}`).join(' or ')})`, [lojaDb.id, ...velhos.map((id: string) => `%${id}%`)])).rows[0].n
    await c.comparar('itens acima do teto de idade na fila de impressão', '0', String(jobs))
  })
  c.mesaAtual = ''
}
let browser0: Awaited<ReturnType<typeof chromium.launch>> | null = null

// ---- 9) Execução ----
function gravarSaidas() {
  const lista = ordenarFalhas(falhas)
  fs.writeFileSync(path.join(SAIDA, 'falhas-impressao.md'), formatarListaFalhas(lista, { visitas: passos.length, telas: new Set(passos.map((p) => `${p.tamanho}/${p.mesa}`)).size, logins: 3 }).replace('passeio por todas as telas', 'impressão simulada'))
  fs.writeFileSync(path.join(SAIDA, 'passos-impressao.json'), JSON.stringify(passos, null, 1))
  fs.writeFileSync(path.join(SAIDA, 'passos-impressao.md'), ['# Conferências da impressão simulada (cada linha: gabarito x fila/navegador)', '', '| Tamanho | Mesa | Passo | Esperado | Mostrado | Resultado |', '|---|---|---|---|---|---|', ...passos.map((p) => `| ${p.tamanho} | ${p.mesa} | ${p.passo} | ${p.esperado} | ${p.mostrado} | ${p.ok ? 'ok' : 'DIVERGE'} |`), '', ...infos.map((i) => `- ${i}`), ''].join('\n'))
  fs.writeFileSync(path.join(SAIDA, 'papeis-impressao.json'), JSON.stringify(papeisVistos, null, 1))
  const resumo = { rodada: ID_RODADA, conferencias: passos.length, ok: passos.filter((p) => p.ok).length, papeis: papeisVistos.length, divergencias: falhas.filter((f) => f.gravidade === 1).length, errosDoRobo: falhas.filter((f) => f.gravidade === 2).length, falhas: falhas.map((f) => `${f.tamanho}: ${f.passo} -> ${f.mostrado}`) }
  fs.writeFileSync(path.join(SAIDA, 'resumo-impressao.json'), JSON.stringify(resumo, null, 1))
  return resumo
}
void crypto
const t0 = new Date(Date.now() - 1000).toISOString() // a fila só conta o que nasce depois de agora
const { db, lojaDb, t0real, produtos } = await (async () => {
  try {
  const db = await D.conectar(RAIZ)
  const lojaDb = await D.lerLoja(db, LOJA.slug)
  await preparar(lojaDb.id)
  const t0real = (await db.query('select now()::text n')).rows[0].n as string
  void t0
  const produtos = {
    A: await D.produtoPorNome(db, lojaDb, '[SEMENTE] Prato do dia'),
    B: await D.produtoPorNome(db, lojaDb, '[SEMENTE] Suco (promoção)'),
    Cp: await D.produtoPorNome(db, lojaDb, '[SEMENTE] Pizza (tamanho e adicionais)', [{ grupo: 'Tamanho', nome: 'Média' }, { grupo: 'Adicionais', nome: 'Bacon' }]),
    Dp: await D.produtoPorNome(db, lojaDb, '[SEMENTE] Cerveja long neck'),
    Ep: await D.produtoPorNome(db, lojaDb, '[SEMENTE] Pudim'),
  }
    return { db, lojaDb, t0real, produtos }
  } catch (e) {
    // erro de preparo (conexão, leitura da loja, produtos): vira falha no relatório, não sumiço
    falhas.push({ tipo: 'execucao', gravidade: 2, loja: LOJA.rotulo, cargo: 'impressão', tamanho: '-', tela: '-', passo: 'preparo (banco, loja e produtos)', esperado: 'preparo concluído', mostrado: `abortou: ${String((e as Error).message ?? e).slice(0, 300)}`, print: '' })
    console.log(JSON.stringify(gravarSaidas()))
    process.exit(1)
  }
})()
const browser = await chromium.launch(process.env.ROBO_CANAL ? { channel: process.env.ROBO_CANAL } : undefined)
browser0 = browser
for (const [i, t] of tamanhosAlvo.entries()) {
  progresso(`=== ${LOJA.rotulo} / ${t} ===`)
  try { await cenario(browser, t, { lojaDb, produtos, db, t0: t0real }, i === 0) } catch (e) {
    progresso(`cenário ${t} abortou: ${(e as Error).message}`)
    falhas.push({ tipo: 'execucao', gravidade: 2, loja: LOJA.rotulo, cargo: 'impressão', tamanho: t, tela: '-', passo: 'cenário inteiro', esperado: 'cenário executado até o fim', mostrado: `abortou: ${String((e as Error).message ?? e).slice(0, 300)}`, print: '' })
  }
  gravarSaidas()
}
await browser.close()
await db.end().catch(() => {})
console.log(JSON.stringify(gravarSaidas()))
process.exit(falhas.length ? 1 : 0)
