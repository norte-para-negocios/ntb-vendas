// Robô da CONTA DO SALÃO do Norte Vendas (ticket 16): faz pela tela, como garçom, gerente e caixa, o ciclo da mesa (abrir, lançar, cancelar, mover, trocar,
// pedir conta, dividir, receber, fechar) nas lojas ODARA, ZZ e Sertão, no PC (1366x768) e no celular (390 px), e compara cada total mostrado com o
// GABARITO (conta-gabarito.ts, conta independente que não usa lib/calc.ts nem RPC). Diferenças NÃO são corrigidas: vão para a lista de falhas (ticket 25).
// GRAVA na cópia local (e só nela): recusa rodar sem a trava do ticket 14. Ao final, rodar `local.sh foto` antes e depois de `local.sh resetar`.
// Uso: npm run robo:conta   (saída em .local-data/robo/<rodada>/). ROBO_LOJA=zz|odara|sertao e ROBO_TAMANHO=pc|celular filtram (depuração).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chromium, type Page } from 'playwright'
// @ts-ignore .mjs do portão de deploy, reaproveitado
import { Dispositivo, sleep } from '../../scripts/e2e/lib/dispositivo.mjs'
import { verificarTravaLocal, protegerNavegador } from './trava.ts'
import { lerEnvLocal, valorEnv, ORIGEM_API_LOCAL } from './base.ts'
import { TAMANHOS, type Tamanho } from './visitas.ts'
import { formatarListaFalhas, ordenarFalhas, type Falha, type TipoFalha } from './relatorio.ts'
import * as G from './conta-gabarito.ts'
import * as D from './conta-dados.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
function sair(msg: string, codigo = 2): never { console.error(`ROBÔ RECUSOU RODAR: ${msg}`); process.exit(codigo) }

// ---- 1) Trava do ticket 14 ----
const trava = verificarTravaLocal(RAIZ)
if (!trava.ok) sair(trava.motivo)
const ORIGEM = trava.origem

// ---- 2) Logins de teste (lidos aqui dentro, nunca impressos) ----
type Login = { ident: string; senha: string; tipo: string; slug: string }
const logins: Login[] = []
for (const l of fs.readFileSync(path.join(RAIZ, '.local-data', 'logins.txt'), 'utf8').split('\n')) {
  const m = l.match(/^(\S+)\s+(\S+)\s+tipo=(\w+)\s+loja=(\S+)/)
  if (m) logins.push({ ident: m[1], senha: m[2], tipo: m[3], slug: m[4] })
}
const loginDe = (cargo: string, slug: string) => { const l = logins.find((x) => x.tipo === 'loja' && x.slug === slug && x.ident.startsWith(`${cargo}.`)); if (!l) throw new Error(`sem login ${cargo} em ${slug}`); return l }
const ANON = valorEnv(lerEnvLocal(RAIZ) ?? '', 'NEXT_PUBLIC_SUPABASE_ANON_KEY') ?? sair('.env.local sem NEXT_PUBLIC_SUPABASE_ANON_KEY')

const LOJAS: Record<string, { slug: string; rotulo: string }> = {
  odara: { slug: 'odara-beach', rotulo: 'ODARA' },
  zz: { slug: 'zz-norte-erp-lab-nao-e-cliente', rotulo: 'ZZ' },
  sertao: { slug: 'sertao-vai-virar-mar', rotulo: 'Sertão' },
}
const lojasAlvo = (process.env.ROBO_LOJA ? process.env.ROBO_LOJA.split(',') : Object.keys(LOJAS)).map((k) => LOJAS[k] ?? sair(`loja desconhecida: ${k}`))
const tamanhosAlvo = (process.env.ROBO_TAMANHO ? process.env.ROBO_TAMANHO.split(',') : ['pc', 'celular']) as Tamanho[]

const ID_RODADA = process.env.ROBO_RODADA ?? new Date().toISOString().replace(/[:.]/g, '-')
const SAIDA = path.join(RAIZ, '.local-data', 'robo', ID_RODADA)
fs.mkdirSync(path.join(SAIDA, 'prints'), { recursive: true })
const progresso = (m: string) => { fs.appendFileSync(path.join(SAIDA, 'progresso.log'), `${new Date().toISOString().slice(11, 19)} ${m}\n`); console.log(m) }
const slugArq = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()

// ---- 3) Registro de passos e falhas ----
const falhas: Falha[] = []
const passos: { loja: string; tamanho: string; mesa: string; passo: string; esperado: string; mostrado: string; ok: boolean }[] = []
const ambiente: string[] = []
const infos: string[] = []

let paginaAtiva: Page | null = null
class Cena {
  mesaAtual = ''
  constructor(public loja: string, public tamanho: Tamanho, public db: D.Banco, public lojaDb: D.LojaTeste) {}
  async print(nome: string) { const p = paginaAtiva; const arq = `prints/${slugArq(`${this.loja}-${this.tamanho}-${nome}`)}.png`; if (p) await p.screenshot({ path: path.join(SAIDA, arq) }).catch(() => {}); return arq }
  /** Compara esperado (gabarito) e mostrado. Diferente = falha de conta (gravidade 1) com mesa, passo, esperado e mostrado. */
  async comparar(passo: string, esperado: string, mostrado: string, tipo: TipoFalha = 'conta-divergente') {
    const ok = esperado === mostrado
    passos.push({ loja: this.loja, tamanho: this.tamanho, mesa: this.mesaAtual, passo, esperado, mostrado, ok })
    if (!ok) {
      const print = await this.print(`falha-${passo}`)
      falhas.push({ tipo, gravidade: tipo === 'conta-divergente' ? 1 : 2, loja: this.loja, cargo: 'conta', tamanho: this.tamanho, tela: this.mesaAtual || '-', passo, esperado, mostrado, print })
      progresso(`  DIVERGÊNCIA [${this.loja}/${this.tamanho}] ${this.mesaAtual} ${passo}: esperado ${esperado} | mostrado ${mostrado}`)
    }
    return ok
  }
  async erro(passo: string, e: unknown) {
    const msg = String((e as Error)?.message ?? e).split('\n').map((l) => l.trim()).filter((l) => l && !/^Call log/.test(l)).slice(0, 2).join(' | ').slice(0, 300)
    const print = await this.print(`erro-${passo}`)
    falhas.push({ tipo: 'timeout', gravidade: 2, loja: this.loja, cargo: 'conta', tamanho: this.tamanho, tela: this.mesaAtual || '-', passo, esperado: 'passo executado pela tela', mostrado: msg, print })
    passos.push({ loja: this.loja, tamanho: this.tamanho, mesa: this.mesaAtual, passo, esperado: 'passo executado pela tela', mostrado: msg, ok: false })
    progresso(`  ERRO [${this.loja}/${this.tamanho}] ${passo}: ${msg}`)
  }
  /** Executa um passo; erro do robô (seletor, tempo) vira falha de gravidade 2 e devolve false. */
  async etapa(nome: string, fazer: () => Promise<void>): Promise<boolean> {
    try { await fazer(); progresso(`ok [${this.loja}/${this.tamanho}] ${nome}`); return true } catch (e) { await this.erro(nome, e); return false }
  }
}

const brl = (c: number) => `R$ ${G.brl(c)}`

// ---- 4) Aparelhos ----
type Ap = Awaited<ReturnType<typeof aparelho>>
async function aparelho(browser: Awaited<ReturnType<typeof chromium.launch>>, nome: string, tamanho: Tamanho) {
  const d = await new Dispositivo(browser, nome, { viewport: TAMANHOS[tamanho], baseUrl: ORIGEM }).iniciar()
  await d.ctx.addInitScript('window.__name = window.__name || ((f) => f)')
  const prot = await protegerNavegador(d.ctx, RAIZ, ID_RODADA, ORIGEM)
  d.page.setDefaultTimeout(60000)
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
/** Celular: botão da barra de baixo (ou do menu). O indicador do modo dev (N) cobre o 1º botão: o toque vai por evento, não por coordenada. */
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
  const { d } = a
  paginaAtiva = a.page
  if (a.tamanho === 'celular') await irMobile(a, area === 'mesas' ? /Mesas/ : /Caixa/)
  else await d.irArea(area === 'mesas' ? 'Gestão de Mesas' : 'Caixa')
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
const dinheiroNoTexto = (t: string, re: RegExp): number | null => { const m = t.match(re); return m ? G.centavosDeTexto(m[1]) : null }

/** Painel "Pedidos da mesa" (modal da mesa): total e taxa como o garçom vê. */
async function lerPainelMesa(a: Ap) { return estavel(() => lerPainelMesaUmaVez(a)) }
async function lerPainelMesaUmaVez(a: Ap) {
  const t = await a.page.locator('[aria-label="Pedidos da mesa"]').first().innerText({ timeout: 8000 })
  return { texto: t, total: dinheiroNoTexto(t, /Total\s*R\$\s*([\d.,]+)\s*$/m) ?? dinheiroNoTexto(t, /\nTotal\s*\n?\s*R\$\s*([\d.,]+)/), taxa: dinheiroNoTexto(t, /Taxa de Servi[cç]o[^\n]*?R\$\s*([\d.,]+)/) ?? dinheiroNoTexto(t, /Taxa de Servi[cç]o[^\n]*\n\s*R\$\s*([\d.,]+)/) }
}


/** Lê de novo até o valor ficar igual 3 vezes seguidas (0,35 s): os números do app animam ao mudar e a tela de uma máquina carregada demora a atualizar. */
async function estavel<T>(ler: () => Promise<T>, ms = 15000): Promise<T> {
  let ult = JSON.stringify(await ler()), iguais = 0
  const fim = Date.now() + ms
  while (Date.now() < fim && iguais < 3) {
    await sleep(350)
    const a = JSON.stringify(await ler())
    if (a === ult) iguais++; else { iguais = 0; ult = a }
  }
  return JSON.parse(ult)
}
type Modal = ReturnType<Page['getByRole']>
const campoModal = (modal: Modal, re: RegExp) => estavel(async () => { const t = await modal.innerText().catch(() => ''); const m = t.match(re); return m ? (G.centavosDeTexto(m[1]) ?? null) : null })
const totalNoModal = (modal: Modal) => campoModal(modal, /Total a receber\s*R\$\s*([\d.,]+)/)
const trocoNoModal = (modal: Modal) => campoModal(modal, /Troco[\s\S]{0,30}?R\$\s*([\d.,]+)/)
const txtCent = (c: number | null, vazio = 'ilegível') => (c != null ? brl(c) : vazio)

// ---- 5) Cardápio: lançar itens ----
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
/** Confirma o pedido (opcionalmente com duplo clique). Devolve a mensagem de erro, se houver. */
async function confirmarPedido(a: Ap, lg: Login, nome: string, duplo: boolean) {
  const p = a.page
  const btn = p.getByRole('button', { name: /Confirmar pedido ·/ })
  await btn.first().click()
  const dlg = p.getByRole('dialog').filter({ hasText: 'Quem está lançando?' })
  const apareceu = await dlg.waitFor({ timeout: 4000 }).then(() => true, () => false)
  if (!apareceu) { await sleep(2500); return null }
  if (await dlg.getByRole('radiogroup').count()) await dlg.getByRole('radio', { name: nome, exact: true }).click()
  await dlg.getByLabel('Sua senha').fill(lg.senha)
  const ok = dlg.getByRole('button', { name: 'Confirmar pedido' })
  if (duplo) await ok.dblclick().catch(() => {}); else await ok.click()
  // máquina carregada: a verificação da senha pode demorar; só vale como recusa se a janela continuar aberta depois de 25 s
  await dlg.waitFor({ state: 'detached', timeout: 25000 }).catch(() => {})
  await sleep(2000)
  if (await dlg.count()) return ((await dlg.locator('[role=alert]').first().textContent().catch(() => '')) || '').trim() || 'erro sem mensagem'
  return null
}

// ---- 6) Conferências de banco ----
async function conferirItensGravados(c: Cena, passo: string, mesaId: string, esperados: { produto: D.ProdutoTeste; qtd: number; cancelado?: boolean }[], agora: { antes: G.Agora; depois: G.Agora }) {
  const itens = (await D.itensDaMesa(c.db, mesaId)).filter((i) => i.status !== 'canceled' || esperados.some((e) => e.cancelado && e.produto.id === i.productId))
  // qtd por produto
  const mostrado = itens.map((i) => `${i.nome} x${i.quantidade}${i.status === 'canceled' ? ' (cancelado)' : ''}`).sort().join('; ')
  const esperado = esperados.map((e) => `${e.produto.nome} x${e.qtd}${e.cancelado ? ' (cancelado)' : ''}`).sort().join('; ')
  await c.comparar(`${passo}: itens gravados no banco (sem duplicar)`, esperado, mostrado)
  // preço gravado = preço do servidor/gabarito (aceita o preço de antes ou de depois do envio: a hora pode virar o horário)
  for (const e of esperados) {
    const it = itens.find((i) => i.productId === e.produto.id)
    if (!it) continue
    const gab = (ag: G.Agora) => G.precoUnitarioDaLinha(D.linhaGab(e.produto, e.qtd), ag)
    const ok = it.precoCent === gab(agora.antes) || it.precoCent === gab(agora.depois)
    await c.comparar(`${passo}: preço gravado de ${e.produto.nome}`, brl(gab(agora.antes)), ok ? brl(gab(agora.antes)) : brl(it.precoCent))
  }
}

function regrasDa(c: Cena, taxaRetirada = false): G.RegrasConta {
  return { taxa10000: G.taxaDaLoja(c.lojaDb.taxaConfig), cobraTaxa: c.lojaDb.cobraTaxa, taxaRetirada }
}
const contaDe = (c: Cena, itens: { produto: D.ProdutoTeste; qtd: number; cancelado?: boolean }[], agora: G.Agora, taxaRetirada = false) =>
  G.contaDaMesa(itens.map((i) => D.linhaGab(i.produto, i.qtd, i.cancelado)), regrasDa(c, taxaRetirada), agora)

// ---- 7) Cenário de uma loja num tamanho ----
async function cenario(browser: Awaited<ReturnType<typeof chromium.launch>>, loja: { slug: string; rotulo: string }, tamanho: Tamanho) {
  const db = await D.conectar(RAIZ)
  const lojaDb = await D.lerLoja(db, loja.slug)
  const c = new Cena(loja.rotulo, tamanho, db, lojaDb)
  const apars: Ap[] = []
  try {
    // produtos e mesas
    const ehZZ = loja.slug.startsWith('zz-')
    const A = ehZZ ? await D.produtoPorNome(db, lojaDb, '[SEMENTE] Prato do dia') : await D.produtoSimples(db, lojaDb, 'kitchen', 4)
    const B = ehZZ ? await D.produtoPorNome(db, lojaDb, '[SEMENTE] Suco (promoção)') : await D.produtoSimples(db, lojaDb, 'bar', 4)
    const Cp = ehZZ ? await D.produtoPorNome(db, lojaDb, '[SEMENTE] Pizza (tamanho e adicionais)', [{ grupo: 'Tamanho', nome: 'Média' }, { grupo: 'Adicionais', nome: 'Bacon' }]) : await D.produtoComOpcional(db, lojaDb)
    const Dp = ehZZ ? await D.produtoPorNome(db, lojaDb, '[SEMENTE] Cerveja long neck') : await D.produtoSimples(db, lojaDb, 'bar', 9)
    const Ep = ehZZ ? await D.produtoPorNome(db, lojaDb, '[SEMENTE] Pudim') : await D.produtoSimples(db, lojaDb, 'kitchen', 9)
    const [m1, m2, m3, m4] = await D.mesasLivres(db, lojaDb, 4, ehZZ ? 6 : 31)
    progresso(`[${c.loja}/${tamanho}] mesas ${[m1, m2, m3, m4].map((m) => m.numero).join(',')}; produtos: ${[A, B, Cp, Dp, Ep].map((p) => p.nome).join(' | ')}`)

    // aparelhos: garçom, gerente (cancelar, mover, trocar, liberar) e caixa (receber)
    const gar = await aparelho(browser, `garcom-${loja.rotulo}-${tamanho}`, tamanho); apars.push(gar)
    const ger = await aparelho(browser, `gerente-${loja.rotulo}-${tamanho}`, tamanho); apars.push(ger)
    const cai = await aparelho(browser, `caixa-${loja.rotulo}-${tamanho}`, tamanho); apars.push(cai)
    const lgG = loginDe('garcom', loja.slug), lgM = loginDe('gerente', loja.slug), lgC = loginDe('caixa', loja.slug)
    const nomeGarcom = 'Teste garcom'
    if (!(await c.etapa('entrar (garçom)', () => entrar(gar, lgG)))) return
    if (!(await c.etapa('entrar (gerente)', () => entrar(ger, lgM)))) return
    if (!(await c.etapa('entrar (caixa)', () => entrar(cai, lgC)))) return

    const notasAntes = await D.contarNotas(db, lojaDb.id)

    // ---- A) garçom lança a 1ª rodada na mesa 1 (3 locais/itens; duplo clique no Confirmar) ----
    c.mesaAtual = `Mesa ${m1.numero}`
    const rodada1: Lancamento[] = [{ produto: A, qtd: 2 }, { produto: B, qtd: 1 }, { produto: Cp, qtd: 1 }]
    let agora0 = D.agoraNoFuso(lojaDb.fusoHorario)
    const lancou1 = await c.etapa('garçom lança 1ª rodada (2x A, B, C com opcional pago; duplo clique)', async () => {
      await abrirMesa(gar, m1.numero)
      const abrir = gar.page.getByRole('button', { name: 'Abrir Mesa Manualmente' })
      if (await abrir.isVisible().catch(() => false)) { await abrir.click(); await sleep(1500) }
      agora0 = D.agoraNoFuso(lojaDb.fusoHorario)
      await adicionarItens(gar, rodada1)
      const erro = await confirmarPedido(gar, lgG, nomeGarcom, true)
      if (erro) throw new Error(`pedido recusado: ${erro}`)
      await sleep(1500)
    })
    if (!lancou1) return
    await c.etapa('conferir 1ª rodada (itens, preço do servidor, duplo clique)', async () => {
      await conferirItensGravados(c, '1ª rodada', m1.id, rodada1, { antes: agora0, depois: D.agoraNoFuso(lojaDb.fusoHorario) })
    })
    await c.etapa('conferir total da mesa na tela do garçom (1ª rodada)', async () => {
      await fecharJanelas(gar); await abrirMesa(gar, m1.numero)
      const esp = contaDe(c, rodada1, D.agoraNoFuso(lojaDb.fusoHorario))
      const l = await lerPainelMesa(gar)
      await c.comparar('total da mesa no painel do garçom', brl(esp.total), l.total != null ? brl(l.total) : `ilegível: ${l.texto.slice(-80).replace(/\n/g, ' ')}`)
      if (c.lojaDb.cobraTaxa) await c.comparar('taxa de serviço no painel do garçom', brl(esp.taxa), l.taxa != null ? brl(l.taxa) : 'sem linha de taxa')
      await fecharJanelas(gar)
    })

    // ---- B) 2ª rodada na mesma mesa, de outros locais ----
    const rodada2: Lancamento[] = [{ produto: Dp, qtd: 3 }, { produto: Ep, qtd: 1 }]
    await c.etapa('garçom lança 2ª rodada (D x3 e E)', async () => {
      await abrirMesa(gar, m1.numero)
      await adicionarItens(gar, rodada2)
      const erro = await confirmarPedido(gar, lgG, nomeGarcom, false)
      if (erro) throw new Error(`pedido recusado: ${erro}`)
      await sleep(1500)
      await fecharJanelas(gar)
    })
    const todos1 = [...rodada1, ...rodada2]
    await c.etapa('conferir 2ª rodada (itens e total)', async () => {
      const itens = await D.itensDaMesa(db, m1.id)
      await c.comparar('2ª rodada: nº de linhas de item gravadas', String(todos1.length), String(itens.filter((i) => i.status !== 'canceled').length))
      await abrirMesa(gar, m1.numero)
      const esp = contaDe(c, todos1, D.agoraNoFuso(lojaDb.fusoHorario))
      const l = await lerPainelMesa(gar)
      await c.comparar('total da mesa depois da 2ª rodada', brl(esp.total), l.total != null ? brl(l.total) : 'ilegível')
      await fecharJanelas(gar)
    })

    // ---- C) mesa 2: pedido separado (alvo da conta aguardando) ----
    c.mesaAtual = `Mesa ${m2.numero}`
    const pedM2: Lancamento[] = [{ produto: B, qtd: 2 }, { produto: Ep, qtd: 1 }]
    await c.etapa('garçom lança pedido na mesa 2', async () => {
      await abrirMesa(gar, m2.numero)
      const abrir = gar.page.getByRole('button', { name: 'Abrir Mesa Manualmente' })
      if (await abrir.isVisible().catch(() => false)) { await abrir.click(); await sleep(1500) }
      await adicionarItens(gar, pedM2)
      const erro = await confirmarPedido(gar, lgG, nomeGarcom, false)
      if (erro) throw new Error(`pedido recusado: ${erro}`)
      await sleep(1500); await fecharJanelas(gar)
    })

    // ---- D) gerente cancela o item D (3 unidades) na mesa 1 e move o item E para a mesa 3 ----
    c.mesaAtual = `Mesa ${m1.numero}`
    let m1Itens = [{ produto: A, qtd: 2 }, { produto: B, qtd: 1 }, { produto: Cp, qtd: 1 }, { produto: Ep, qtd: 1 }]
    await c.etapa('gerente cancela o item D da mesa 1 (com motivo e senha)', async () => {
      await abrirMesa(ger, m1.numero)
      await ger.page.getByRole('button', { name: /Ver Comanda/ }).click(); await sleep(1200)
      const linha = ger.page.getByRole('dialog').last().locator('div').filter({ hasText: Dp.nome }).filter({ has: ger.page.locator('button[title="Cancelar Item"]') }).last()
      await linha.locator('button[title="Cancelar Item"]').click(); await sleep(800)
      const dlg = ger.page.getByRole('dialog').filter({ hasText: 'Cancelar item' }).last()
      await dlg.locator('label').first().click()
      const senha = dlg.getByLabel('Senha de quem autoriza')
      if (await senha.isVisible().catch(() => false)) await senha.fill(lgM.senha)
      const quantos = dlg.getByRole('button', { name: 'Cancelar mais' })
      for (let i = 0; i < 5 && (await quantos.isEnabled().catch(() => false)); i++) await quantos.click()
      await dlg.getByRole('button', { name: /^Cancelar( \d+)?( item)?$/ }).last().click()
      await sleep(2500)
      await fecharJanelas(ger)
    })
    await c.etapa('conferir cancelamento (banco e tela)', async () => {
      const it = (await D.itensDaMesa(db, m1.id)).find((i) => i.productId === Dp.id)
      await c.comparar('item D cancelado no banco', 'canceled', it?.status ?? 'sumiu')
      await abrirMesa(ger, m1.numero)
      const esp = contaDe(c, [...m1Itens, { produto: Dp, qtd: 3, cancelado: true }], D.agoraNoFuso(lojaDb.fusoHorario))
      const l = await lerPainelMesa(ger)
      await c.comparar('total da mesa sem o item cancelado', brl(esp.total), l.total != null ? brl(l.total) : 'ilegível')
      await fecharJanelas(ger)
    })
    await c.etapa('gerente move o item E da mesa 1 para a mesa 3', async () => {
      await abrirMesa(ger, m1.numero)
      await ger.page.getByRole('button', { name: /Ver Comanda/ }).click(); await sleep(1200)
      const linha = ger.page.getByRole('dialog').last().locator('div').filter({ hasText: Ep.nome }).filter({ has: ger.page.locator('button[aria-label="Mover item para outra mesa"]') }).last()
      await linha.locator('button[aria-label="Mover item para outra mesa"]').click(); await sleep(800)
      const dlg = ger.page.getByRole('dialog').filter({ hasText: 'Mover item para outra mesa' }).last()
      await dlg.getByLabel('Mesa de destino').selectOption({ label: `Mesa ${m3.numero} (livre)` })
      await dlg.getByLabel(/Motivo/).fill('lançado na mesa errada')
      await dlg.getByRole('button', { name: /^Mover/ }).last().click()
      await sleep(2500)
      await fecharJanelas(ger)
    })
    m1Itens = m1Itens.filter((i) => i.produto.id !== Ep.id)
    await c.etapa('conferir move item (mesa 1 e mesa 3)', async () => {
      await abrirMesa(ger, m1.numero)
      const e1 = contaDe(c, m1Itens, D.agoraNoFuso(lojaDb.fusoHorario))
      const l1 = await lerPainelMesa(ger)
      await c.comparar('mesa 1 depois de mover o item E', brl(e1.total), l1.total != null ? brl(l1.total) : 'ilegível')
      await fecharJanelas(ger)
      c.mesaAtual = `Mesa ${m3.numero}`
      await abrirMesa(ger, m3.numero)
      const e3 = contaDe(c, [{ produto: Ep, qtd: 1 }], D.agoraNoFuso(lojaDb.fusoHorario))
      const l3 = await lerPainelMesa(ger)
      await c.comparar('mesa 3 recebeu o item E', brl(e3.total), l3.total != null ? brl(l3.total) : 'ilegível')
      await fecharJanelas(ger)
      c.mesaAtual = `Mesa ${m1.numero}`
    })

    // ---- E) trocar de mesa: mesa 3 inteira vai para a mesa 4 ----
    await c.etapa('gerente troca a mesa 3 para a mesa 4', async () => {
      await abrirMesa(ger, m3.numero)
      await ger.page.getByRole('button', { name: /Ver Comanda/ }).click(); await sleep(1200)
      await ger.page.getByRole('button', { name: /^Trocar$/ }).click(); await sleep(800)
      await ger.page.getByRole('dialog').filter({ hasText: 'Trocar de Mesa' }).last().getByText(`Mesa ${m4.numero}`, { exact: true }).click()
      await ger.page.getByLabel(/Motivo/).last().fill('cliente pediu para mudar de lugar')
      await ger.page.getByRole('button', { name: 'Confirmar Troca' }).click(); await sleep(800)
      await ger.page.getByRole('button', { name: 'Confirmar', exact: true }).last().click(); await sleep(2500)
      await fecharJanelas(ger)
    })
    await c.etapa('conferir troca de mesa', async () => {
      const l3 = await D.linhaDaMesa(db, m3.id); const l4 = await D.linhaDaMesa(db, m4.id)
      await c.comparar('troca: mesa de origem volta a livre', 'available', l3.status)
      await c.comparar('troca: mesa de destino ocupada', 'occupied', l4.status)
      c.mesaAtual = `Mesa ${m4.numero}`
      await abrirMesa(ger, m4.numero)
      const e = contaDe(c, [{ produto: Ep, qtd: 1 }], D.agoraNoFuso(lojaDb.fusoHorario))
      const l = await lerPainelMesa(ger)
      await c.comparar('conta da mesa 4 depois da troca', brl(e.total), l.total != null ? brl(l.total) : 'ilegível')
      await fecharJanelas(ger)
      c.mesaAtual = `Mesa ${m1.numero}`
    })

    await c.etapa('gerente entrega os itens das mesas 1 e 2 na Produção', async () => {
      for (let t = 1; t <= 3; t++) {
        await entregarNaProducao(ger, [m1.numero, m2.numero]).catch(() => {})
        let faltam = 0
        for (const m of [m1, m2]) faltam += (await D.itensDaMesa(db, m.id)).filter((i) => !['delivered', 'canceled'].includes(i.status)).length
        if (faltam === 0) return
      }
      throw new Error('itens das mesas 1 e 2 não chegaram a "entregue" na Produção depois de 3 tentativas')
    })
    // ---- F) caixa: abre turno e recebe a mesa 1 (divisões, só a parte de uma pessoa, troco, vários meios) ----
    await recebimentos(c, cai, lgC, m1, m1Itens, A, B, Cp)

    // ---- F2) mesas da semente (ZZ): a conta mostrada no caixa bate com o gabarito feito dos itens gravados ----
    if (ehZZ) await c.etapa('mesas da semente da ZZ no caixa (itens cancelados, opcionais, preço promocional)', () => conferirSemente(c, cai))

    // ---- G) conta aguardando pagamento: mesa 2 ----
    c.mesaAtual = `Mesa ${m2.numero}`
    await contaAguardando(c, gar, ger, cai, m2, pedM2, lojaDb)

    // ---- H) mesas pagas voltam livres e nada saiu para fora ----
    await c.etapa('mesas pagas voltam a aparecer livres (banco e tela)', async () => {
      for (const m of [m1, m2, m3, m4]) {
        const rs = await D.contasDaMesaFisica(db, lojaDb.id, m.numero)
        const fis = rs.find((r: any) => !r.standby)
        c.mesaAtual = `Mesa ${m.numero}`
        if (m.id === m3.id || m.id === m4.id) continue // a 4 guarda o item E sem pagar; é a mesa da próxima etapa
        await c.comparar('mesa física livre depois de paga', 'available', fis?.status ?? 'sumiu')
      }
      await fecharJanelas(ger); await irPara(ger, 'mesas'); await sleep(1500)
      const txt = await ger.page.locator('main').innerText()
      c.mesaAtual = `Mesa ${m1.numero}`
      const idx = txt.search(new RegExp(`Mesa ${m1.numero}\\b`))
      const bloco = idx >= 0 ? txt.slice(idx, idx + 80).replace(/\n/g, ' ') : 'mesa não aparece na grade'
      await c.comparar('grade de mesas mostra a mesa 1 livre', 'Livre', /Livre|Dispon[ií]vel/i.test(bloco) ? 'Livre' : bloco)
    })
    await c.etapa('nada saiu para fora (NFC-e/Omie/ERP bloqueados)', async () => {
      const notasDepois = await D.contarNotas(db, lojaDb.id)
      const autorizadas = Number((await db.query(`select count(*) c from public.fiscal_notas where store_id = $1 and status in ('autorizada','cancelada')`, [lojaDb.id])).rows[0].c)
      infos.push(`${c.loja}/${tamanho}: fiscal_notas ${notasAntes} -> ${notasDepois}`)
      // Google Fonts é carregado pelo navegador e a trava o aborta (ticket 14); qualquer OUTRO host bloqueado seria saída indevida (NFC-e, Omie, ERP, Cloudinary).
      const alem = [...new Set(apars.flatMap((a) => a.prot.lista()).map((x) => x.replace(/ x\d+$/, '')).filter((o) => !/fonts\.(googleapis|gstatic)\.com/.test(o)))]
      infos.push(`${c.loja}/${tamanho}: requisições abortadas pela trava: ${apars.reduce((s, a) => s + a.prot.total(), 0)} (só fontes do Google: ${alem.length === 0 ? 'sim' : 'NÃO'})`)
      await c.comparar('requisições para fora do Mac além das fontes do Google (abortadas pela trava)', '(nenhuma)', alem.join(', ') || '(nenhuma)')
      c.mesaAtual = ''
      void autorizadas
    })
    // ---- I) chamadas diretas ao servidor (uma vez por loja): preço adulterado, envio duplicado, pedido pending antigo ----
    if (tamanho === tamanhosAlvo[0]) await testesDeServidor(c, A, ehZZ ? 1 : 71)
    // sobra da mesa 4 (item E): a cópia só volta ao estado inicial pelo `resetar`
  } catch (e) {
    await c.erro('cenário', e)
  } finally {
    for (const a of apars) { a.prot.salvar(a.nome); await a.d.fechar().catch(() => {}) }
    await db.end().catch(() => {})
  }
}


/** A conta só fecha com os itens entregues (regra do app em fluxo KDS): o gerente passa os itens das mesas pela Produção (Iniciar preparo, Marcar pronto, Entregar). */
async function entregarNaProducao(a: Ap, numeros: number[]) {
  paginaAtiva = a.page
  await fecharJanelas(a)
  if (a.tamanho === 'celular') await irMobile(a, /Produ/); else await a.d.irArea('Produção')
  await sleep(2500)
  const p = a.page
  const abas = await p.locator('main button').evaluateAll((bs) => bs.map((b, i) => ({ i, t: (b as HTMLElement).innerText.trim() })).filter((x) => /\(\d+\)\s*$/.test(x.t)).map((x) => x.t))
  const clicarUm = () => p.evaluate((nums) => {
    const bs = [...document.querySelectorAll('main button')].filter((b) => /^(Iniciar preparo|Marcar pronto|Entregar)$/.test((b as HTMLElement).innerText.trim()))
    for (const b of bs) {
      let el: HTMLElement | null = b.parentElement
      for (let i = 0; i < 8 && el; i++) {
        const m = el.innerText.trim().match(/^Mesa (\d+)/)
        if (m) { if (nums.includes(Number(m[1]))) { (b as HTMLElement).click(); return true } break }
        el = el.parentElement
      }
    }
    return false
  }, numeros)
  for (const rotulo of abas.length ? abas : ['']) {
    if (rotulo) await p.locator('main button').filter({ hasText: rotulo.replace(/\s*\(\d+\)\s*$/, '') }).first().click().catch(() => {})
    await sleep(900)
    for (let i = 0; i < 30; i++) { const clicou = await clicarUm().catch(() => 'recarregou' as const); if (clicou === 'recarregou') { await sleep(2500); continue } if (!clicou) break; await sleep(900) }
  }
}

// ---- recebimento no caixa ----
async function abrirTurno(cai: Ap) {
  await irPara(cai, 'caixa'); await sleep(1500)
  const campo = cai.page.getByPlaceholder('0.00')
  if (await campo.isVisible().catch(() => false)) {
    await campo.fill('100')
    await cai.page.getByRole('button', { name: /Abrir Caixa/ }).click()
    await sleep(2500)
  }
}
/** Cartão do Caixa: `{ mesa: N }` = mesa ocupada (o cartão traz "Mesa N" e depois um relógio "5 min" colado no texto: por isso casa pelo texto exato do título);
 *  `{ aguardando: N }` = conta aguardando pagamento da mesa N. */
async function abrirContaNoCaixa(cai: Ap, alvo: { mesa: number } | { aguardando: number }) {
  await fecharJanelas(cai); await irPara(cai, 'caixa'); await sleep(1500)
  const p = cai.page
  const cartao = 'mesa' in alvo
    ? p.locator('button').filter({ has: p.getByText(`Mesa ${alvo.mesa}`, { exact: true }) }).filter({ hasNotText: /aguardando/ }).first()
    : p.locator('button').filter({ hasText: new RegExp(`(?<!\\d)Mesa ${alvo.aguardando} ·`) }).first()
  await cartao.click(); await sleep(1500)
  const modal = cai.page.getByRole('dialog').filter({ hasText: 'Receber pagamento' }).last()
  await modal.waitFor({ timeout: 10000 })
  return modal
}
const aba = async (modal: ReturnType<Page['getByRole']>, nome: string, a: Ap) => { await modal.getByRole('button', { name: nome, exact: true }).first().click().catch(() => a.page.getByText(nome, { exact: true }).first().click()); await sleep(700) }
/** Loja com 2+ maquininhas: o app recusa o cartão sem a maquininha ("Escolha a maquininha antes de lançar o pagamento."). Aqui o robô tenta primeiro
 *  sem escolher (a tela tem de recusar), depois clica na maquininha da vez e lança. Devolve se a recusa apareceu (null = a loja não exige). */
async function lancarPagamento(modal: ReturnType<Page['getByRole']>, metodo: string, bandeira: string | null, valor: string, maq: ReturnType<typeof G.escolhaDeMaquininha> | null = null): Promise<boolean | null> {
  await modal.getByRole('button', { name: metodo, exact: true }).click()
  if (bandeira) await modal.getByRole('button', { name: bandeira, exact: true }).click()
  await modal.locator('input[type=number]').last().fill(valor)
  let recusou: boolean | null = null
  if (maq?.exigida) {
    await modal.getByRole('button', { name: 'Lançar pagamento' }).click()
    recusou = await modal.page().getByText('Escolha a maquininha antes de lançar o pagamento.').first().waitFor({ state: 'visible', timeout: 4000 }).then(() => true, () => false)
    await modal.getByRole('button', { name: G.rotuloMaquininha(maq.clicar!), exact: true }).click()
  }
  await modal.getByRole('button', { name: 'Lançar pagamento' }).click()
  await sleep(600)
  return recusou
}

async function recebimentos(c: Cena, cai: Ap, lgC: Login, m1: { id: string; numero: number }, itens: { produto: D.ProdutoTeste; qtd: number }[], A: D.ProdutoTeste, B: D.ProdutoTeste, Cp: D.ProdutoTeste) {
  const { db, lojaDb } = c
  const agora = () => D.agoraNoFuso(lojaDb.fusoHorario)
  c.mesaAtual = `Mesa ${m1.numero}`
  const regras = regrasDa(c)
  let modal: ReturnType<Page['getByRole']> | null = null
  const ok0 = await c.etapa('caixa abre turno e a conta da mesa 1', async () => { await abrirTurno(cai); modal = await abrirContaNoCaixa(cai, { mesa: m1.numero }) })
  if (!ok0 || !modal) return
  const esp = contaDe(c, itens, agora())
  await c.etapa('total no modal "Receber pagamento"', async () => {
    await c.comparar('total a receber no caixa', brl(esp.total), txtCent(await totalNoModal(modal!)))
  })
  // Tirar a taxa de serviço e voltar a cobrar (botão do modal de pagamento)
  await c.etapa('caixa tira a taxa de serviço e volta a cobrar', async () => {
    if (!c.lojaDb.cobraTaxa) return
    const sem = contaDe(c, itens, agora(), true)
    await modal!.getByRole('button', { name: /Tirar a taxa de/ }).click(); await sleep(2500)
    // o total só muda depois da resposta do servidor: espera o botão virar "Cobrar a taxa" e o valor parar
    await modal!.getByRole('button', { name: /Cobrar a taxa de/ }).waitFor({ timeout: 45000 })
    await c.comparar('total com a taxa de serviço tirada da mesa', brl(sem.total), txtCent(await totalNoModal(modal!)))
    await modal!.getByRole('button', { name: /Cobrar a taxa de/ }).click(); await sleep(2500)
    await modal!.getByRole('button', { name: /Tirar a taxa de/ }).waitFor({ timeout: 45000 })
    await c.comparar('total com a taxa de serviço cobrada de novo', brl(esp.total), txtCent(await totalNoModal(modal!)))
  })
  // Dividir igual
  await c.etapa('aba "Dividir igual" (3 pessoas)', async () => {
    await aba(modal!, 'Dividir igual', cai)
    const mais = modal!.getByRole('button', { name: 'Mais uma pessoa' })
    const pessoas = modal!.getByText('Pessoas', { exact: true })
    await pessoas.waitFor()
    const lerN = async () => Number((await modal!.innerText()).match(/(\d+)\s*\n?\s*Pessoas/)?.[1] ?? '0')
    // número de pessoas: o primeiro de 3, 7, 6, 4, 9 em que a divisão deixa centavo sobrando (se nenhum deixar, 3)
    const alvoN = [3, 7, 6, 4, 9].find((k) => esp.total % k !== 0) ?? 3
    for (let i = 0; i < 12 && (await lerN()) < alvoN; i++) { await mais.click().catch(() => {}); await sleep(250) }
    await sleep(400)
    const n = await lerN()
    const vpp = await campoModal(modal!, /Valor por pessoa\s*R\$\s*([\d.,]+)/)
    const mostrado = vpp ?? -1
    const partes = G.dividirIgual(esp.total, n || 1)
    await c.comparar(`divisão igual (${n} pessoas): valor por pessoa é uma das partes do gabarito`, [...new Set(partes)].map(brl).join(' ou '), partes.includes(mostrado) ? [...new Set(partes)].map(brl).join(' ou ') : brl(mostrado))
    // as partes mostradas (valor x n) têm de somar o total: se o centavo sobra, a tela não pode cobrar a mais
    // a tela mostra a parte base e, quando o centavo sobra, "As últimas K pessoas pagam R$ X": a soma usa as duas
    const txtModal = await modal!.innerText().catch(() => '')
    const ultimas = txtModal.match(/(?:últimas\s+(\d+)\s+pessoas\s+pagam|(última)\s+pessoa\s+paga)\s*R\$\s*([\d.,]+)/i)
    const qtdMaior = ultimas ? (ultimas[2] ? 1 : Number(ultimas[1])) : 0
    const maior = ultimas ? (G.centavosDeTexto(ultimas[3]) ?? mostrado) : mostrado
    const somaMostrada = mostrado * ((n || 1) - qtdMaior) + maior * qtdMaior
    await c.comparar(`divisão igual (${n} pessoas): soma das partes mostradas = total da conta`, brl(esp.total), brl(somaMostrada))
  })
  // Por pessoa: P1 = 1 A + B ; P2 = 1 A + C
  const subP1 = G.subtotal([D.linhaGab(A, 1), D.linhaGab(B, 1)], agora())
  const subP2 = G.subtotal([D.linhaGab(A, 1), D.linhaGab(Cp, 1)], agora())
  const porPessoa = G.dividirPorPessoa([subP1, subP2], regras)
  await c.etapa('aba "Por pessoa": cada um paga o que consumiu', async () => {
    await aba(modal!, 'Por pessoa', cai)
    await modal!.getByRole('button', { name: /Adicionar pessoa/ }).click(); await sleep(400)
    await modal!.getByRole('button', { name: /Adicionar pessoa/ }).click(); await sleep(400)
    const dar = async (nomeItem: string, pessoa: string, vezes = 1) => {
      for (let i = 0; i < vezes; i++) {
        const bloco = modal!.locator('div.space-y-1\\.5').filter({ hasText: nomeItem }).first()
        await bloco.getByRole('button', { name: pessoa, exact: true }).click(); await sleep(350)
      }
    }
    await dar(A.nome, 'Pessoa 1'); await dar(A.nome, 'Pessoa 2')
    await dar(B.nome, 'Pessoa 1'); await dar(Cp.nome, 'Pessoa 2')
    const p1 = await campoModal(modal!, /Pessoa 1\s*R\$\s*([\d.,]+)/), p2 = await campoModal(modal!, /Pessoa 2\s*R\$\s*([\d.,]+)/)
    await c.comparar('por pessoa: total da Pessoa 1', brl(porPessoa[0]), p1 != null ? brl(p1) : 'ilegível')
    await c.comparar('por pessoa: total da Pessoa 2', brl(porPessoa[1]), p2 != null ? brl(p2) : 'ilegível')
    await c.comparar('por pessoa: soma das partes = total da mesa', brl(esp.total), brl((p1 ?? 0) + (p2 ?? 0)))
  })
  // Receber só a parte da Pessoa 1 -> conta aguardando separada
  let standbyId: string | null = null
  await c.etapa('"Receber só a parte de Pessoa 1"', async () => {
    await modal!.getByRole('button', { name: /Receber só a parte de Pessoa 1/ }).click(); await sleep(1500)
    const conf = cai.page.getByRole('button', { name: 'Confirmar', exact: true }).last()
    if (await conf.isVisible().catch(() => false)) { await conf.click(); await sleep(2500) }
    await fecharJanelas(cai)
    const contas = await D.contasDaMesaFisica(db, lojaDb.id, m1.numero)
    const stb = contas.find((r: any) => r.standby && r.status !== 'closed') ?? contas.find((r: any) => r.standby)
    standbyId = stb?.id ?? null
    await c.comparar('só a parte: surge conta aguardando da mesma mesa', 'sim', stb ? 'sim' : 'não')
    if (stb) {
      const its = (await D.itensDaMesa(db, stb.id)).filter((i) => i.status !== 'canceled')
      const subDb = its.reduce((s, i) => s + i.precoCent * i.quantidade, 0)
      await c.comparar('só a parte: itens da conta separada somam o consumo da Pessoa 1', brl(subP1), brl(subDb))
    }
  })
  // Receber o resto da mesa 1 (Pessoa 2): vários meios e troco
  const resto = contaDe(c, [{ produto: A, qtd: 1 }, { produto: Cp, qtd: 1 }], agora())
  await c.etapa('caixa recebe o resto da mesa (Crédito Visa + PIX + Dinheiro com troco)', async () => {
    modal = await abrirContaNoCaixa(cai, { mesa: m1.numero })
    await c.comparar('conta restante da mesa 1 depois de separar a parte', brl(resto.total), txtCent(await totalNoModal(modal)))
    const credito = Math.floor(resto.total / 3), pix = Math.floor(resto.total / 3)
    const faltaDin = resto.total - credito - pix
    const entregue = Math.ceil(faltaDin / 1000) * 1000 + 1000 // arredonda para cima em R$ 10 e dá mais R$ 10
    const pagos: G.Pagamento[] = [{ forma: 'credito', valorCent: credito }, { forma: 'pix', valorCent: pix }, { forma: 'dinheiro', valorCent: entregue }]
    const maq = D.proximaMaquininha(lojaDb)
    const recusou = await lancarPagamento(modal, 'Crédito', 'Visa', (credito / 100).toFixed(2), maq)
    if (maq.exigida) await c.comparar('cartão sem maquininha escolhida é recusado (loja com 2+ maquininhas)', 'recusou', recusou ? 'recusou' : 'aceitou sem maquininha')
    await lancarPagamento(modal, 'PIX', null, (pix / 100).toFixed(2))
    await lancarPagamento(modal, 'Dinheiro', null, (entregue / 100).toFixed(2))
    await c.comparar('troco mostrado (dinheiro com crédito e PIX)', brl(G.troco(resto.total, pagos)), txtCent(await trocoNoModal(modal), 'sem troco na tela'))
    await modal.getByRole('button', { name: 'Finalizar mesa' }).click(); await sleep(4000)
    const peds = await D.pagamentoDaMesa(db, m1.id)
    const pd = peds[0]?.payment_details ?? {}
    await c.comparar('pagamento gravado: total da conta', brl(resto.total), pd.total != null ? brl(G.centavosDeReais(pd.total)) : 'sem total gravado')
    await c.comparar('pagamento gravado: maquininha do cartão', G.maquininhasDoPagamento({ methods: [{ method: 'CREDIT', acquirer: maq.esperada }] }).join(','), G.maquininhasDoPagamento(pd).join(','))
    const din = (pd.methods ?? []).filter((x: any) => x.method === 'CASH').reduce((s: number, x: any) => s + G.centavosDeReais(x.amount), 0)
    await c.comparar('pagamento gravado: dinheiro líquido (sem o troco)', brl(faltaDin), brl(din))
    const lm = await D.linhaDaMesa(db, m1.id)
    await c.comparar('mesa 1 livre depois de paga', 'available', lm.status)
    await fecharJanelas(cai)
  })
  // Pagar a conta separada (Pessoa 1) em dinheiro com troco
  if (standbyId) {
    await c.etapa('caixa recebe a conta separada da Pessoa 1 (Dinheiro com troco)', async () => {
      const contaP1 = G.contaDaMesa([D.linhaGab(A, 1), D.linhaGab(B, 1)], regras, agora())
      modal = await abrirContaNoCaixa(cai, { aguardando: m1.numero })
      await c.comparar('conta separada da Pessoa 1 no caixa', brl(contaP1.total), txtCent(await totalNoModal(modal)))
      const entregue = Math.ceil(contaP1.total / 1000) * 1000 + 500
      await lancarPagamento(modal, 'Dinheiro', null, (entregue / 100).toFixed(2))
      await c.comparar('troco da conta separada', brl(G.troco(contaP1.total, [{ forma: 'dinheiro', valorCent: entregue }])), txtCent(await trocoNoModal(modal), 'sem troco na tela'))
      await modal.getByRole('button', { name: 'Finalizar mesa' }).click(); await sleep(4000)
      const peds = await D.pagamentoDaMesa(db, standbyId!)
      const pd = peds[0]?.payment_details ?? {}
      await c.comparar('conta separada gravada: total', brl(contaP1.total), pd.total != null ? brl(G.centavosDeReais(pd.total)) : 'sem total gravado')
      await fecharJanelas(cai)
    })
  }
}

// ---- conta aguardando pagamento ----
async function contaAguardando(c: Cena, gar: Ap, ger: Ap, cai: Ap, m2: { id: string; numero: number }, itens: Lancamento[], lojaDb: D.LojaTeste) {
  const { db } = c
  const agora = () => D.agoraNoFuso(lojaDb.fusoHorario)
  await c.etapa('garçom pede a conta da mesa 2', async () => {
    await abrirMesa(gar, m2.numero)
    await gar.page.getByRole('button', { name: /Pedir conta/ }).first().click()
    const dlg = gar.page.getByRole('alertdialog').filter({ hasText: /Pedir a conta da mesa/ }).last()
    await dlg.waitFor({ timeout: 6000 })
    await dlg.getByRole('button', { name: 'Pedir conta', exact: true }).click(); await sleep(2500)
    await fecharJanelas(gar)
    await c.comparar('mesa 2 depois de pedir a conta', 'waiting_bill', (await D.linhaDaMesa(db, m2.id)).status)
  })
  await c.etapa('gerente libera a mesa 2 (conta fica aguardando pagamento)', async () => {
    await abrirMesa(ger, m2.numero)
    await ger.page.getByText('Liberar a mesa para novos clientes').click(); await sleep(3000)
    await fecharJanelas(ger)
    const contas = await D.contasDaMesaFisica(db, lojaDb.id, m2.numero)
    await c.comparar('mesa 2 física volta a livre com a conta aguardando', 'available + 1 conta aguardando', `${contas.find((r: any) => !r.standby)?.status} + ${contas.filter((r: any) => r.standby && r.status !== 'closed').length} conta aguardando`)
  })
  await c.etapa('caixa recebe a conta aguardando da mesa 2 por PIX', async () => {
    const modal = await abrirContaNoCaixa(cai, { aguardando: m2.numero })
    const esp = contaDe(c, itens, agora())
    await c.comparar('conta aguardando da mesa 2 no caixa', brl(esp.total), txtCent(await totalNoModal(modal)))
    await lancarPagamento(modal, 'PIX', null, (esp.total / 100).toFixed(2))
    await modal.getByRole('button', { name: 'Finalizar mesa' }).click(); await sleep(4000)
    const contas = await D.contasDaMesaFisica(db, lojaDb.id, m2.numero)
    await c.comparar('mesa 2: conta aguardando recebida e fechada', 'closed', contas.find((r: any) => r.standby)?.status ?? 'sumiu')
    await c.comparar('mesa 2: física continua livre', 'available', contas.find((r: any) => !r.standby)?.status ?? 'sumiu')
    await fecharJanelas(cai)
  })
}


// ---- mesas da semente da ZZ ----
async function conferirSemente(c: Cena, cai: Ap) {
  const { db, lojaDb } = c
  paginaAtiva = cai.page
  await fecharJanelas(cai); await irPara(cai, 'caixa'); await sleep(2000)
  const texto = await cai.page.locator('main').innerText()
  for (const n of [1, 2, 5]) {
    c.mesaAtual = `Mesa ${n} (semente)`
    const t = (await db.query('select id, service_fee_removed from public.tables where store_id = $1 and number = $2 and not standby', [lojaDb.id, n])).rows[0]
    const its = (await db.query(
      `select i.quantity, i.price_at_time, i.status from public.orders o join public.order_items i on i.order_id = o.id where o.table_id = $1 and o.status in ('pending','accepted','preparing')`, [t.id])).rows
    const linhas = its.map((i: any) => ({ produto: { precoCent: G.centavosDeReais(i.price_at_time) }, quantidade: i.quantity, cancelado: i.status === 'canceled' }))
    const esp = G.contaDaMesa(linhas, { taxa10000: G.taxaDaLoja(lojaDb.taxaConfig), cobraTaxa: lojaDb.cobraTaxa, taxaRetirada: !!t.service_fee_removed }, D.agoraNoFuso(lojaDb.fusoHorario))
    const m = texto.match(new RegExp(`Mesa ${n}(?!\\d)\\s*R\\$\\s*([\\d.,]+)`))
    await c.comparar('conta da mesa da semente no caixa', brl(esp.total), m ? brl(G.centavosDeTexto(m[1])!) : 'mesa não aparece na fila do Caixa')
  }
  c.mesaAtual = ''
  infos.push(`${c.loja}/${c.tamanho}: mesas 3 (cupom) e 4 (sem taxa) da semente têm o pedido 'delivered' e por isso o app as mostra como "Sem pedidos" (R$ 0,00): a semente as deixa pagas, não é conta aberta; cupom não é conferido na tela (CUPOM_LIGADO = false no cardápio do cliente; o salão não tem desconto)`)
}

// ---- chamadas diretas ao servidor ----
async function rpc(nome: string, corpo: unknown) {
  const r = await fetch(`${ORIGEM_API_LOCAL}/rest/v1/rpc/${nome}`, { method: 'POST', headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })
  return { status: r.status, corpo: await r.json().catch(() => null) as any }
}
async function testesDeServidor(c: Cena, A: D.ProdutoTeste, desde: number) {
  const { db, lojaDb } = c
  const ms = await D.mesasLivres(db, lojaDb, 3, desde)
  const agora = () => D.agoraNoFuso(lojaDb.fusoHorario)
  const payload = (mesaId: string, itens: unknown[], extra: Record<string, unknown> = {}) => ({ p_table_id: mesaId, p_store_id: lojaDb.id, p_order_type: 'table', p_customer_name: null, p_items: itens, p_added_by_role: 'garcom', p_added_by_name: 'Robô conta (servidor)', ...extra })
  // 1) preço adulterado: o navegador manda price_at_time/price de R$ 0,01 dentro do item; o servidor tem de gravar o preço do produto
  c.mesaAtual = `Mesa ${ms[0].numero} (servidor)`
  await c.etapa('preço adulterado direto na create_order_secure', async () => {
    const a0 = agora()
    const r = await rpc('create_order_secure', payload(ms[0].id, [{ product_id: A.id, quantity: 1, notes: '', option_ids: [], price_at_time: 0.01, price: 0.01, unit_price: 0.01 }]))
    const it = (await D.itensDaMesa(db, ms[0].id))[0]
    const gab = (ag: G.Agora) => G.precoUnitarioDaLinha(D.linhaGab(A, 1), ag)
    const ok = it && (it.precoCent === gab(a0) || it.precoCent === gab(agora()))
    await c.comparar('preço gravado com preço adulterado no envio', brl(gab(a0)), ok ? brl(gab(a0)) : it ? brl(it.precoCent) : `nenhum item gravado (HTTP ${r.status})`)
    // inserir item direto na tabela com a chave pública, preço R$ 0,01: tem de ser recusado
    const ped = it?.orderId
    const direto = await fetch(`${ORIGEM_API_LOCAL}/rest/v1/order_items`, { method: 'POST', headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' }, body: JSON.stringify({ order_id: ped, product_id: A.id, quantity: 1, price_at_time: 0.01, status: 'pending' }) })
    await c.comparar('inserir item direto na tabela com preço R$ 0,01 (chave pública)', 'recusado (HTTP 401/403)', direto.status === 401 || direto.status === 403 ? 'recusado (HTTP 401/403)' : `HTTP ${direto.status}`)
  })
  // 2) envio duplicado do mesmo pedido (create_order_v3 com o mesmo id de pedido)
  c.mesaAtual = `Mesa ${ms[1].numero} (servidor)`
  await c.etapa('envio duplicado do mesmo pedido (mesmo id)', async () => {
    const id = crypto.randomUUID()
    const corpo = payload(ms[1].id, [{ product_id: A.id, quantity: 2, notes: '', option_ids: [] }], { p_client_request_id: id })
    const r1 = await rpc('create_order_v3', corpo)
    const r2 = await rpc('create_order_v3', corpo)
    const itens = (await D.itensDaMesa(db, ms[1].id)).filter((i) => i.status !== 'canceled')
    await c.comparar('mesmo pedido enviado 2 vezes: itens gravados', '1 linha(s), quantidade 2', `${itens.length} linha(s), quantidade ${itens.reduce((s, i) => s + i.quantidade, 0)}`)
    await c.comparar('segundo envio é reconhecido como duplicado', 'true', String(r2.corpo?.duplicado ?? r2.corpo?.duplicate ?? false))
    void r1
  })
  // 3) achado conhecido (AGENTS.md, portão de deploy): create_order_secure reaproveita pedido pending ANTIGO da mesa; a venda de hoje cai no dia errado
  c.mesaAtual = `Mesa ${ms[2].numero} (servidor)`
  await c.etapa('pedido pending antigo da mesa não pode receber o pedido de hoje', async () => {
    await rpc('create_order_secure', payload(ms[2].id, [{ product_id: A.id, quantity: 1, notes: '', option_ids: [] }]))
    const velho = (await D.itensDaMesa(db, ms[2].id))[0]
    const w = await D.conectar(RAIZ, true) // única escrita feita por SQL: envelhece o pedido que o PRÓPRIO robô criou (cópia local, desfeita pelo resetar)
    try { await w.query(`update public.orders set created_at = now() - interval '3 days' where id = $1`, [velho.orderId]) } finally { await w.end() }
    await rpc('create_order_secure', payload(ms[2].id, [{ product_id: A.id, quantity: 1, notes: '', option_ids: [] }]))
    const itens = await D.itensDaMesa(db, ms[2].id)
    const maisNovo = itens[itens.length - 1]
    const dias = Math.round((Date.now() - new Date(maisNovo.pedidoCriado).getTime()) / 86400000)
    await c.comparar('o item lançado hoje fica num pedido de hoje', 'pedido criado hoje (0 dia)', dias === 0 ? 'pedido criado hoje (0 dia)' : `pedido criado há ${dias} dia(s) (reaproveitou o pending antigo da mesa)`)
  })
  c.mesaAtual = ''
}

// ---- 8) Execução ----
const t0 = Date.now()
function gravarSaidas() {
  const lista = ordenarFalhas(falhas)
  fs.writeFileSync(path.join(SAIDA, 'falhas-conta.md'), formatarListaFalhas(lista, { visitas: passos.length, telas: new Set(passos.map((p) => `${p.loja}/${p.mesa}`)).size, logins: 3 }))
  fs.writeFileSync(path.join(SAIDA, 'passos-conta.json'), JSON.stringify(passos, null, 1))
  fs.writeFileSync(path.join(SAIDA, 'passos-conta.md'), ['# Conferências da conta do salão (cada linha: gabarito x tela/banco)', '', '| Loja | Tamanho | Mesa | Passo | Esperado | Mostrado | Resultado |', '|---|---|---|---|---|---|---|',
    ...passos.map((p) => `| ${p.loja} | ${p.tamanho} | ${p.mesa} | ${p.passo} | ${p.esperado} | ${p.mostrado} | ${p.ok ? 'ok' : 'DIVERGE'} |`), '', ...infos.map((i) => `- ${i}`), ''].join('\n'))
  const resumo = { rodada: ID_RODADA, conferencias: passos.length, ok: passos.filter((p) => p.ok).length, divergencias: falhas.filter((f) => f.gravidade === 1).length, errosDoRobo: falhas.filter((f) => f.gravidade === 2).length, falhas: falhas.length, sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(SAIDA, 'falhas-conta.md'))).digest('hex'), segundos: Math.round((Date.now() - t0) / 1000), ambiente }
  fs.writeFileSync(path.join(SAIDA, 'resumo-conta.json'), JSON.stringify(resumo, null, 1))
  return resumo
}
const browser = await chromium.launch(process.env.ROBO_CANAL ? { channel: process.env.ROBO_CANAL } : undefined)
for (const loja of lojasAlvo) for (const t of tamanhosAlvo) {
  progresso(`=== ${loja.rotulo} / ${t} ===`)
  try { await cenario(browser, loja, t) } catch (e) {
    progresso(`cenário ${loja.rotulo}/${t} abortou: ${(e as Error).message}`)
    falhas.push({ tipo: 'execucao', gravidade: 2, loja: loja.rotulo, cargo: 'conta', tamanho: t, tela: '-', passo: 'cenário inteiro', esperado: 'cenário executado até o fim', mostrado: `abortou: ${String((e as Error).message ?? e).slice(0, 300)}`, print: '' })
  }
  gravarSaidas()
}
await browser.close()
console.log(JSON.stringify(gravarSaidas()))
process.exit(falhas.length ? 1 : 0)
