// Robô do CAIXA E DO FECHAMENTO do Norte Vendas (ticket 19): abre o turno de caixa pela tela, faz vendas (salão, fluxo do ticket 16), sangria, suprimento e cancelamento com senha (ticket 17),
// fecha o caixa e confere o resumo da TELA, o PAPEL do fechamento (ticket 18) e o "fechamento destrinchado" contra o GABARITO (caixa-gabarito.ts, conta independente do app).
// Roda no PC (1366x768) e no celular (390 px) nas lojas ODARA, ZZ e Sertão. Num 2º turno derruba a internet do navegador (não o banco), fecha o caixa sem internet (cópia do aparelho + fila)
// e confere que, ao voltar a internet, nada duplicou nem sumiu. Divergências NÃO são corrigidas: vão para a lista final (ticket 25).
// GRAVA na cópia local (e só nela): recusa rodar sem a trava do ticket 14. Ao final, rodar `local.sh resetar` e `local.sh foto` (igual à foto de antes).
// Uso: TZ=America/Sao_Paulo npm run robo:caixa   (saída em .local-data/robo/<rodada>/). ROBO_LOJA=zz|odara|sertao, ROBO_TAMANHO=pc|celular e ROBO_SEM_OFFLINE=1 filtram (depuração).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { chromium, type Page } from 'playwright'
// @ts-ignore .mjs do portão de deploy, reaproveitado (aparelho com a impressão interceptada)
import { Dispositivo, sleep } from '../../scripts/e2e/lib/dispositivo.mjs'
import { verificarTravaLocal, protegerNavegador } from './trava.ts'
import { TAMANHOS, type Tamanho } from './visitas.ts'
import { formatarListaFalhas, ordenarFalhas, type Falha, type TipoFalha } from './relatorio.ts'
import * as G from './conta-gabarito.ts'
import * as D from './conta-dados.ts'
import * as C from './caixa-gabarito.ts'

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

const LOJAS: Record<string, { slug: string; rotulo: string }> = {
  odara: { slug: 'odara-beach', rotulo: 'ODARA' },
  zz: { slug: 'zz-norte-erp-lab-nao-e-cliente', rotulo: 'ZZ' },
  sertao: { slug: 'sertao-vai-virar-mar', rotulo: 'Sertão' },
}
const lojasAlvo = (process.env.ROBO_LOJA ? process.env.ROBO_LOJA.split(',') : Object.keys(LOJAS)).map((k) => LOJAS[k] ?? sair(`loja desconhecida: ${k}`))
const tamanhosAlvo = (process.env.ROBO_TAMANHO ? process.env.ROBO_TAMANHO.split(',') : ['pc', 'celular']) as Tamanho[]
const SEM_OFFLINE = process.env.ROBO_SEM_OFFLINE === '1'

const ID_RODADA = process.env.ROBO_RODADA ?? new Date().toISOString().replace(/[:.]/g, '-')
const SAIDA = path.join(RAIZ, '.local-data', 'robo', ID_RODADA)
fs.mkdirSync(path.join(SAIDA, 'prints'), { recursive: true })
const progresso = (m: string) => { fs.appendFileSync(path.join(SAIDA, 'progresso.log'), `${new Date().toISOString().slice(11, 19)} ${m}\n`); console.log(m) }
const slugArq = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()
const brl = (c: number) => `R$ ${G.brl(c)}`

// ---- 3) Registro de passos e falhas ----
const falhas: Falha[] = []
const passos: { loja: string; tamanho: string; turno: string; passo: string; esperado: string; mostrado: string; ok: boolean }[] = []
const infos: string[] = []
const ambiente: string[] = []
const papeis: { loja: string; tamanho: string; turno: string; origem: string; texto: string }[] = []
let paginaAtiva: Page | null = null

class Cena {
  turno = ''
  constructor(public loja: string, public tamanho: Tamanho, public db: D.Banco, public lojaDb: D.LojaTeste) {}
  async print(nome: string) { const p = paginaAtiva; const arq = `prints/${slugArq(`${this.loja}-${this.tamanho}-${nome}`)}.png`; if (p) await p.screenshot({ path: path.join(SAIDA, arq) }).catch(() => {}); return arq }
  /** Compara esperado (gabarito) e mostrado. Diferente = falha do caixa (gravidade 1) com turno, forma de pagamento (no passo), esperado e mostrado. */
  async comparar(passo: string, esperado: string, mostrado: string, tipo: TipoFalha = 'caixa-divergente') {
    const ok = esperado === mostrado
    passos.push({ loja: this.loja, tamanho: this.tamanho, turno: this.turno, passo, esperado, mostrado, ok })
    if (!ok) {
      const print = await this.print(`falha-${passo}`)
      falhas.push({ tipo, gravidade: tipo === 'caixa-divergente' ? 1 : 2, loja: this.loja, cargo: 'caixa', tamanho: this.tamanho, tela: this.turno || '-', passo, esperado, mostrado, print })
      progresso(`  DIVERGÊNCIA [${this.loja}/${this.tamanho}] ${this.turno} ${passo}: esperado ${esperado} | mostrado ${mostrado}`)
    }
    return ok
  }
  async erro(passo: string, e: unknown) {
    const msg = String((e as Error)?.message ?? e).split('\n').map((l) => l.trim()).filter((l) => l && !/^Call log/.test(l)).slice(0, 2).join(' | ').slice(0, 300)
    const print = await this.print(`erro-${passo}`)
    falhas.push({ tipo: 'timeout', gravidade: 2, loja: this.loja, cargo: 'caixa', tamanho: this.tamanho, tela: this.turno || '-', passo, esperado: 'passo executado pela tela', mostrado: msg, print })
    passos.push({ loja: this.loja, tamanho: this.tamanho, turno: this.turno, passo, esperado: 'passo executado pela tela', mostrado: msg, ok: false })
    progresso(`  ERRO [${this.loja}/${this.tamanho}] ${passo}: ${msg}`)
  }
  async etapa(nome: string, fazer: () => Promise<void>): Promise<boolean> {
    try { await fazer(); progresso(`ok [${this.loja}/${this.tamanho}] ${nome}`); return true } catch (e) { await this.erro(nome, e); return false }
  }
}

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
/** Gerente cancela UM item da mesa (com a senha de quem autoriza), como no ticket 17. */
async function cancelarItem(ger: Ap, lgM: Login, mesa: number, produto: D.ProdutoTeste) {
  await abrirMesa(ger, mesa); await abrirVerComanda(ger)
  const linha = ger.page.getByRole('dialog').last().locator('div').filter({ hasText: produto.nome }).filter({ has: ger.page.locator('button[title="Cancelar Item"]') }).last()
  await linha.locator('button[title="Cancelar Item"]').click(); await sleep(800)
  const dlg = ger.page.getByRole('dialog').filter({ hasText: 'Cancelar item' }).last()
  await dlg.locator('label').first().click()
  const senha = dlg.getByLabel('Senha de quem autoriza')
  if (await senha.isVisible().catch(() => false)) await senha.fill(lgM.senha)
  await dlg.getByRole('button', { name: /^Cancelar( \d+)?( item)?$/ }).last().click()
  await sleep(2500); await fecharJanelas(ger)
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

/** Passa os itens das mesas pela Produção até "entregue" (a conta só fecha assim). */
async function entregarMesas(c: Cena, ger: Ap, mesas: { id: string; numero: number }[]) {
  for (let t = 1; t <= 3; t++) {
    await entregarNaProducao(ger, mesas.map((m) => m.numero)).catch(() => {})
    let faltam = 0
    for (const m of mesas) faltam += (await D.itensDaMesa(c.db, m.id)).filter((i) => !['delivered', 'canceled'].includes(i.status)).length
    if (faltam === 0) return
  }
  throw new Error(`itens das mesas ${mesas.map((m) => m.numero).join(',')} não chegaram a "entregue" na Produção`)
}

// ---- 5) Caixa pela tela ----
/** Abre o turno com o fundo de troco (se já não houver turno aberto deste operador). Devolve true se abriu agora. */
async function abrirTurno(cx: Ap, fundo: number): Promise<boolean> {
  await irPara(cx, 'caixa'); await sleep(1500)
  const campo = cx.page.getByPlaceholder('0.00')
  if (!(await campo.isVisible().catch(() => false))) return false
  await campo.fill(String(fundo))
  await cx.page.getByRole('button', { name: /Abrir Caixa/ }).click()
  await sleep(2500)
  return true
}
async function abrirContaNoCaixa(cx: Ap, mesa: number) {
  await fecharJanelas(cx); await irPara(cx, 'caixa'); await sleep(1500)
  const p = cx.page
  const cartao = p.locator('button').filter({ has: p.getByText(`Mesa ${mesa}`, { exact: true }) }).filter({ hasNotText: /aguardando/ }).first()
  await cartao.click(); await sleep(1500)
  const modal = p.getByRole('dialog').filter({ hasText: 'Receber pagamento' }).last()
  await modal.waitFor({ timeout: 10000 })
  return modal
}
type Modal = ReturnType<Page['getByRole']>
const ROTULO_FORMA: Record<string, string> = { dinheiro: 'Dinheiro', credito: 'Crédito', debito: 'Débito', pix: 'PIX' }
const ROTULO_BANDEIRA: Record<string, string> = { visa: 'Visa', mastercard: 'Mastercard', elo: 'Elo' }
/** Loja com 2+ maquininhas: o cartão só lança depois de clicar numa maquininha (botões abaixo da bandeira). `maq` = a escolha da vez (null para dinheiro/PIX). */
async function lancarPagamento(modal: Modal, f: C.FormaCaixa, maq: ReturnType<typeof G.escolhaDeMaquininha> | null = null) {
  await modal.getByRole('button', { name: ROTULO_FORMA[f.forma], exact: true }).click()
  if (f.bandeira) await modal.getByRole('button', { name: ROTULO_BANDEIRA[f.bandeira], exact: true }).click()
  if (maq?.exigida) await modal.getByRole('button', { name: G.rotuloMaquininha(maq.clicar!), exact: true }).click()
  await modal.locator('input[type=number]').last().fill((f.valorCent / 100).toFixed(2))
  await modal.getByRole('button', { name: 'Lançar pagamento' }).click()
  await sleep(600)
}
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
const campoModal = (modal: Modal, re: RegExp) => estavel(async () => { const t = await modal.innerText().catch(() => ''); const m = t.match(re); return m ? (G.centavosDeTexto(m[1]) ?? null) : null })
const totalNoModal = (modal: Modal) => campoModal(modal, /Total a receber\s*R\$\s*([\d.,]+)/)

/** O que o robô sabe de um turno aberto: id no banco e tudo que lançou nele (o gabarito é feito daqui, nunca do que o app mostra). */
type TurnoRobo = { id: string; operador: string; fundoCent: number; contas: C.ContaPaga[]; movimentos: C.MovimentoCaixa[]; ap: Ap; lg: Login; nomeOperador: string }
async function turnoAbertoDe(c: Cena, email: string): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const r = (await c.db.query(`select s.id from public.cash_shifts s join public.store_users u on u.id = s.operator_user_id where u.email = $1 and s.store_id = $2 and s.status = 'open' order by s.opened_at desc limit 1`, [email, c.lojaDb.id])).rows[0]
    if (r) return r.id
    await sleep(500)
  }
  throw new Error(`sem turno aberto de ${email} no banco`)
}
async function abrirNoRobo(c: Cena, ap: Ap, lg: Login, nomeOperador: string, fundo: number): Promise<TurnoRobo> {
  await abrirTurno(ap, fundo)
  const id = await turnoAbertoDe(c, lg.ident)
  return { id, operador: nomeOperador, fundoCent: fundo * 100, contas: [], movimentos: [], ap, lg, nomeOperador }
}
const agora = (c: Cena) => D.agoraNoFuso(c.lojaDb.fusoHorario)
const regrasDa = (c: Cena): G.RegrasConta => ({ taxa10000: G.taxaDaLoja(c.lojaDb.taxaConfig), cobraTaxa: c.lojaDb.cobraTaxa })

/** Recebe a conta de uma mesa no turno `t` e anota no robô o que foi pago (gabarito). `cancelados` = itens cancelados antes de pagar. */
async function receber(c: Cena, t: TurnoRobo, mesa: { id: string; numero: number }, itens: Lancamento[], cancelados: Lancamento[], formasDe: (totalCent: number) => C.FormaCaixa[], opcoes: { offline?: boolean } = {}) {
  const ag = agora(c)
  const linhas = itens.map((i) => D.linhaGab(i.produto, i.qtd))
  const conta = G.contaDaMesa(linhas, regrasDa(c), ag)
  const formas = formasDe(conta.total)
  const modal = await abrirContaNoCaixa(t.ap, mesa.numero)
  await c.comparar(`${t.nomeOperador}: total a receber da mesa ${mesa.numero}`, brl(conta.total), (await totalNoModal(modal)) != null ? brl((await totalNoModal(modal))!) : 'ilegível')
  // Cartão: a maquininha da vez (alterna entre as da loja; loja sem maquininha lança como sempre)
  const escolhas = formas.map((f) => (f.forma === 'credito' || f.forma === 'debito') ? D.proximaMaquininha(c.lojaDb) : null)
  for (const [i, f] of formas.entries()) await lancarPagamento(modal, f, escolhas[i])
  await modal.getByRole('button', { name: 'Finalizar mesa' }).click()
  await sleep(opcoes.offline ? 2500 : 4000)
  await fecharJanelas(t.ap)
  if (!opcoes.offline) {
    const gravou = Number((await c.db.query(`select count(*) c from public.orders o where o.table_id = $1 and o.payment_details->>'cash_shift_id' = $2::text`, [mesa.id, t.id])).rows[0].c)
    if (!gravou) throw new Error(`pagamento da mesa ${mesa.numero} não foi gravado no turno`)
    // a maquininha de cada pagamento de cartão gravada em payment_details.methods[].acquirer
    const esperadas = escolhas.filter((e) => e != null).map((e) => e!.esperada ?? 'sem')
    if (esperadas.length) {
      const pd = (await D.pagamentoDaMesa(c.db, mesa.id))[0]?.payment_details
      await c.comparar(`${t.nomeOperador}: maquininha dos cartões da mesa ${mesa.numero}`, esperadas.join(','), G.maquininhasDoPagamento(pd).join(','))
    }
  }
  const canc = cancelados.map((i) => D.linhaGab(i.produto, i.qtd))
  const cancCent = canc.reduce((s, l) => s + G.precoUnitarioDaLinha(l, ag) * l.quantidade, 0)
  t.contas.push({
    id: mesa.id, turno: t.id, operador: t.nomeOperador, totalCent: conta.total, formas,
    itensCent: conta.subtotal, qtdItens: itens.reduce((s, i) => s + i.qtd, 0), taxaCent: conta.taxa, canceladoCent: cancCent, canceladoQtd: cancelados.reduce((s, i) => s + i.qtd, 0),
  })
  return conta
}
async function movimento(c: Cena, t: TurnoRobo, tipo: 'sangria' | 'suprimento', valorCent: number, motivo: string) {
  await fecharJanelas(t.ap); await irPara(t.ap, 'caixa'); await sleep(1200)
  await t.ap.page.getByRole('button', { name: tipo === 'sangria' ? /^Sangria$/ : /^Suprimento$/ }).first().click(); await sleep(800)
  const dlg = t.ap.page.getByRole('dialog').filter({ hasText: tipo === 'sangria' ? 'Registrar sangria' : 'Registrar suprimento' }).last()
  await dlg.locator('input[type=number]').fill((valorCent / 100).toFixed(2))
  await dlg.getByPlaceholder(/Ex\.:/).fill(motivo)
  await dlg.getByRole('button', { name: 'Confirmar', exact: true }).click()
  await sleep(2000)
  await fecharJanelas(t.ap)
  t.movimentos.push({ turno: t.id, tipo, valorCent })
}

// ---- 6) Fechamento: ler a tela ----
type Pares = Record<string, number>
type TelaFechamento = {
  texto: string; contas: number | null; vendidoCent: number | null; ticket: string | null
  formas: Pares; cartoes: Pares; sangriaCent: number | null; suprimentoCent: number | null; esperadoCent: number | null; semResumo: boolean
  itensCent: number | null; qtdItens: number | null; taxaCent: number | null; faturadoCent: number | null; canceladoCent: number | null; canceladoQtd: number | null
}
/** Lê pares "rótulo / R$ valor" (linhas seguidas no texto da tela) dentro de um trecho. */
function lerPares(trecho: string): Pares {
  const out: Pares = {}
  const ls = trecho.split('\n').map((l) => l.trim()).filter(Boolean)
  for (let i = 1; i < ls.length; i++) if (/^R\$\s*-?[\d.,]+$/.test(ls[i])) { const v = G.centavosDeTexto(ls[i].replace('-', '')); if (v != null) out[ls[i - 1]] = (ls[i].includes('-') ? -1 : 1) * v }
  return out
}
function lerTelaFechamento(texto: string): TelaFechamento {
  const entre = (de: RegExp, ate: RegExp) => { const i = texto.search(de); if (i < 0) return ''; const resto = texto.slice(i); const j = resto.slice(5).search(ate); return j < 0 ? resto : resto.slice(0, j + 5) }
  const cent = (re: RegExp) => { const m = texto.match(re); return m ? G.centavosDeTexto(m[1]) : null }
  const linhaFat = (re: RegExp) => { const m = texto.match(re); return m ? { qtd: m[1] != null && /^\d+$/.test(m[1]) ? Number(m[1]) : null, v: G.centavosDeTexto(m[2] ?? m[1]) } : null }
  const c = texto.match(/Contas pagas\s+(\d+)/)
  const tk = texto.match(/Ticket médio\s+(R\$\s*[\d.,]+|—)/)
  const it = linhaFat(/Itens vendidos \((\d+)\)\s+R\$\s*([\d.,]+)/)
  const tx = linhaFat(/Taxa de serviço \((\d+) contas?\)\s+\+ R\$\s*([\d.,]+)/)
  const cn = linhaFat(/Itens cancelados \((\d+)\)\s+R\$\s*([\d.,]+)/)
  return {
    texto, contas: c ? Number(c[1]) : null, vendidoCent: cent(/Total vendido\s+R\$\s*([\d.,]+)/), ticket: tk ? tk[1] : null,
    formas: lerPares(entre(/Total por forma de pagamento/, /Cartões: crédito e débito|Sangrias\s/)),
    cartoes: lerPares(entre(/Cartões: crédito e débito por bandeira/, /Sangrias\s/)),
    sangriaCent: cent(/Sangrias\s+R\$\s*([\d.,]+)/), suprimentoCent: cent(/Suprimentos\s+R\$\s*([\d.,]+)/), esperadoCent: cent(/Esperado em dinheiro na gaveta\s+R\$\s*([\d.,]+)/),
    semResumo: /Sem conexão — não foi possível carregar o resumo/.test(texto),
    itensCent: it?.v ?? null, qtdItens: it?.qtd ?? null, taxaCent: tx?.v ?? null, faturadoCent: cent(/Total faturado\s+R\$\s*([\d.,]+)/), canceladoCent: cn?.v ?? null, canceladoQtd: cn?.qtd ?? null,
  }
}
async function abrirFechamento(cx: Ap): Promise<Modal> {
  await fecharJanelas(cx); await irPara(cx, 'caixa'); await sleep(1500)
  await cx.page.getByRole('button', { name: /Fechar caixa/ }).first().click()
  const dlg = cx.page.getByRole('dialog').filter({ hasText: 'Fechar caixa de' }).last()
  await dlg.waitFor({ timeout: 10000 })
  for (let i = 0; i < 60 && !/Total por forma de pagamento|Sem conexão — não foi possível/.test(await dlg.innerText()); i++) await sleep(500)
  return dlg
}
/** Valor R$ (centavos) -> contagem por cédula/moeda (guloso), preenchida nos campos da gaveta na ordem da tela. */
const DENOMINACOES_CENT = [20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 25, 10, 5, 1]
async function contarGaveta(dlg: Modal, centavos: number) {
  const campos = dlg.locator('input[type=number]')
  let resto = centavos
  for (let i = 0; i < DENOMINACOES_CENT.length; i++) {
    const n = Math.floor(resto / DENOMINACOES_CENT[i]); resto -= n * DENOMINACOES_CENT[i]
    await campos.nth(i).fill(n > 0 ? String(n) : '')
  }
  await sleep(500)
}
const nomeForma = (k: string) => ROTULO_FORMA[k]
const rotuloCartao = (k: string): string => {
  const [f, b] = k.split('|')
  if (f === 'debito' && b === 'visa') return 'Electron (Visa débito)'
  if (f === 'debito' && b === 'mastercard') return 'Maestro (Master débito)'
  return `${ROTULO_BANDEIRA[b]} ${f === 'debito' ? 'débito' : 'crédito'}`
}
const LINHAS_CARTAO_FIXAS = ['Mastercard crédito', 'Elo crédito', 'Amex crédito', 'Visa crédito', 'Hipercard crédito', 'Electron (Visa débito)', 'Maestro (Master débito)', 'Elo débito', 'Alelo', 'Sodexo', 'Ticket', 'VR']

/** Confere o que a TELA do fechamento mostra contra o gabarito. */
async function conferirTela(c: Cena, rotulo: string, t: TurnoRobo, tela: TelaFechamento, opcoes: { semServidor?: boolean } = {}) {
  const turno: C.TurnoGab = { id: t.id, operador: t.operador, fundoCent: t.fundoCent }
  const g = C.resumoDoTurno(turno, t.contas, t.movimentos)
  const fat = C.faturamentoDoTurno(turno, t.contas)
  const p = `${rotulo} (tela)`
  if (tela.semResumo) { await c.comparar(`${p}: resumo do turno carregado`, 'resumo na tela', 'sem resumo (aviso de falta de conexão)'); return g }
  await c.comparar(`${p}: contas pagas`, String(g.contas), String(tela.contas))
  await c.comparar(`${p}: total vendido`, brl(g.vendidoCent), tela.vendidoCent != null ? brl(tela.vendidoCent) : 'ausente')
  await c.comparar(`${p}: ticket médio`, g.ticketMedioCent != null ? brl(g.ticketMedioCent) : '—', tela.ticket ? (tela.ticket === '—' ? '—' : brl(G.centavosDeTexto(tela.ticket) ?? -1)) : 'ausente')
  for (const f of ['dinheiro', 'credito', 'debito', 'pix']) await c.comparar(`${p}: forma ${nomeForma(f)}`, brl(g.porForma[f] ?? 0), tela.formas[nomeForma(f)] != null ? brl(tela.formas[nomeForma(f)]) : 'linha ausente')
  const esperadosCartao = new Map(Object.entries(g.porCartao).map(([k, v]) => [rotuloCartao(k), v]))
  for (const rot of new Set([...LINHAS_CARTAO_FIXAS, ...esperadosCartao.keys()])) {
    const esp = esperadosCartao.get(rot) ?? 0
    if (esp === 0 && tela.cartoes[rot] == null) continue
    await c.comparar(`${p}: cartão ${rot}`, brl(esp), tela.cartoes[rot] != null ? brl(tela.cartoes[rot]) : 'linha ausente')
  }
  await c.comparar(`${p}: sangrias`, brl(g.sangriaCent), tela.sangriaCent != null ? brl(tela.sangriaCent) : 'ausente')
  await c.comparar(`${p}: suprimentos`, brl(g.suprimentoCent), tela.suprimentoCent != null ? brl(tela.suprimentoCent) : 'ausente')
  if (tela.esperadoCent != null) await c.comparar(`${p}: esperado em dinheiro na gaveta (forma Dinheiro)`, brl(g.dinheiroEsperadoCent), brl(tela.esperadoCent))
  else infos.push(`${c.loja}/${c.tamanho} ${c.turno}: o cargo não vê o "Esperado em dinheiro" antes de contar (contagem cega); conferido depois do fechamento`)
  // fechamento destrinchado (FaturamentoDoTurno): só quando o servidor entrega (migration 173) e fora do modo sem internet
  if (!opcoes.semServidor) {
    await c.comparar(`${p}: faturamento, itens vendidos`, `${fat.qtdItens} itens, ${brl(fat.itensCent)}`, `${tela.qtdItens} itens, ${tela.itensCent != null ? brl(tela.itensCent) : 'ausente'}`)
    await c.comparar(`${p}: faturamento, taxa de serviço`, brl(fat.taxaCent), tela.taxaCent != null ? brl(tela.taxaCent) : 'ausente')
    await c.comparar(`${p}: faturamento, total faturado`, brl(fat.faturadoCent), tela.faturadoCent != null ? brl(tela.faturadoCent) : 'ausente')
    await c.comparar(`${p}: cancelamentos, itens cancelados`, fat.canceladoQtd > 0 ? `${fat.canceladoQtd}, ${brl(fat.canceladoCent)}` : 'nenhum', tela.canceladoQtd != null ? `${tela.canceladoQtd}, ${brl(tela.canceladoCent ?? 0)}` : 'nenhum')
  }
  return g
}

// ---- 7) Fechamento: ler o PAPEL ----
const valorDe = (sec: C.LinhaPapel[] | undefined, re: RegExp): number | null | undefined => sec?.find((l) => re.test(l.rotulo))?.valorCent
/** Confere o papel do fechamento contra o gabarito (formas, bandeiras, vendas, faturamento, movimentos e conferência). */
async function conferirPapel(c: Cena, rotulo: string, t: TurnoRobo, texto: string, contadoCent: number, opcoes: { semServidor?: boolean } = {}) {
  const turno: C.TurnoGab = { id: t.id, operador: t.operador, fundoCent: t.fundoCent }
  const g = C.resumoDoTurno(turno, t.contas, t.movimentos)
  const fat = C.faturamentoDoTurno(turno, t.contas)
  const s = C.lerSecoesDoPapel(texto)
  const p = `${rotulo} (papel)`
  const fmt = (v: number | null | undefined, vazio = 'ausente') => (v == null ? vazio : brl(v))
  for (const f of ['dinheiro', 'credito', 'debito', 'pix']) await c.comparar(`${p}: forma ${nomeForma(f)} em "Vendas do Dia"`, brl(g.porForma[f] ?? 0), fmt(valorDe(s['Vendas do Dia'], new RegExp(`^${nomeForma(f)}$`, 'i')), 'linha ausente'))
  await c.comparar(`${p}: contas pagas`, String(g.contas), String(valorDe(s['Resumo de Vendas'], /^Contas pagas$/) ?? 'ausente'))
  await c.comparar(`${p}: total vendido`, brl(g.vendidoCent), fmt(valorDe(s['Resumo de Vendas'], /^Total vendido$/)))
  const tk = s['Resumo de Vendas']?.find((l) => /^Ticket medio$/.test(l.rotulo))
  await c.comparar(`${p}: ticket médio`, g.ticketMedioCent != null ? brl(g.ticketMedioCent) : '-', tk ? (tk.valorCent == null ? '-' : brl(tk.valorCent)) : 'ausente')
  const cartoesPapel = new Map((s['Resumo dos Cartoes'] ?? []).map((l) => [l.rotulo, l.valorCent]))
  const norm = (x: string) => x.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  for (const [k, v] of Object.entries(g.porCartao)) {
    const rot = rotuloCartao(k)
    const achado = [...cartoesPapel.entries()].find(([r]) => norm(r) === norm(rot))
    await c.comparar(`${p}: cartão ${rot}`, brl(v), achado?.[1] != null ? brl(achado[1]!) : 'linha ausente')
  }
  const totalCartoes = [...cartoesPapel.entries()].filter(([r]) => r !== 'TOTAL').reduce((s2, [, v]) => s2 + (v ?? 0), 0)
  await c.comparar(`${p}: soma dos cartões`, brl(Object.values(g.porCartao).reduce((a, b) => a + b, 0)), brl(totalCartoes))
  const mov = s['Movimentos de Caixa']
  await c.comparar(`${p}: sangria`, brl(g.sangriaCent), mov ? fmt(Math.abs(valorDe(mov, /^Sangria$/) ?? 0)) : brl(0))
  await c.comparar(`${p}: suprimento`, brl(g.suprimentoCent), mov ? fmt(valorDe(mov, /^Suprimento$/) ?? 0) : brl(0))
  await c.comparar(`${p}: fundo de caixa`, brl(t.fundoCent), fmt(valorDe(s['Resumo do Caixa'], /^Fundo de Caixa$/)))
  await c.comparar(`${p}: dinheiro no caixa (esperado)`, brl(g.dinheiroEsperadoCent), fmt(valorDe(s['Conferencia'], /^Dinheiro no caixa$/)))
  await c.comparar(`${p}: dinheiro contado`, brl(contadoCent), fmt(valorDe(s['Conferencia'], /^Dinheiro contado$/)))
  await c.comparar(`${p}: diferença`, brl(C.diferencaDoCaixa(contadoCent, g.dinheiroEsperadoCent)), fmt(valorDe(s['Conferencia'], /^Diferen[cç]a$/)))
  if (!opcoes.semServidor) {
    const fatP = s['Faturamento']
    await c.comparar(`${p}: faturamento, itens vendidos`, brl(fat.itensCent), fmt(fatP?.find((l) => /^Itens vendidos/.test(l.rotulo))?.valorCent))
    await c.comparar(`${p}: faturamento, taxa de serviço`, brl(fat.taxaCent), fmt(fatP?.find((l) => /Taxa de servico/.test(l.rotulo))?.valorCent))
    await c.comparar(`${p}: faturamento, total faturado`, brl(fat.faturadoCent), fmt(fatP?.find((l) => /Total faturado/.test(l.rotulo))?.valorCent))
  }
}

/** Espera o papel do fechamento: aparelho (impressão do navegador) ou fila print_jobs. */
async function papelDoFechamento(c: Cena, ap: Ap, marca: number, desde: string, turnoId: string): Promise<{ origem: string; texto: string } | null> {
  const fim = Date.now() + 75000
  while (Date.now() < fim) {
    const doc = ap.d.docsDesde(marca).filter((d: any) => /POSICAO DO CAIXA/.test(d.texto || '')) // o papel com cancelamentos é classificado como "cancelamento" pelo aparelho: filtra pelo texto
    if (doc.length) return { origem: 'navegador', texto: doc[doc.length - 1].texto as string }
    const fila = (await c.db.query(`select j.content, j.title from public.print_jobs j where j.store_id = $1 and j.created_at >= $2::timestamptz and (j.title ilike 'Fechamento%' or j.content ilike '%POSICAO DO CAIXA%') order by j.created_at desc`, [c.lojaDb.id, desde])).rows
    if (fila.length) return { origem: 'fila', texto: String(fila[0].content ?? '') }
    await sleep(700)
  }
  void turnoId
  return null
}

// ---- 8) Conferência no servidor (RPC do resumo, SÓ LEITURA) ----
async function resumoDoServidor(c: Cena, shiftId: string): Promise<any> {
  return (await c.db.query('select public.fetch_cash_shift_summary_secure($1::uuid) as r', [shiftId])).rows[0].r
}
async function conferirServidor(c: Cena, rotulo: string, t: TurnoRobo, extra: { contadoCent?: number } = {}) {
  const r = await resumoDoServidor(c, t.id)
  const turno: C.TurnoGab = { id: t.id, operador: t.operador, fundoCent: t.fundoCent }
  const g = C.resumoDoTurno(turno, t.contas, t.movimentos)
  const fat = C.faturamentoDoTurno(turno, t.contas)
  const cent = (x: unknown) => G.centavosDeReais(Number(x ?? 0))
  const p = `${rotulo} (servidor)`
  await c.comparar(`${p}: contas pagas`, String(g.contas), String(r.payments_count))
  await c.comparar(`${p}: total vendido`, brl(g.vendidoCent), brl(cent(r.payments_total)))
  for (const [f, k] of [['dinheiro', 'CASH'], ['credito', 'CREDIT'], ['debito', 'DEBIT'], ['pix', 'PIX']] as const) await c.comparar(`${p}: forma ${nomeForma(f)}`, brl(g.porForma[f] ?? 0), brl(cent(r.totals_by_method?.[k])))
  for (const [k, v] of Object.entries(g.porCartao)) { const [f, b] = k.split('|'); await c.comparar(`${p}: cartão ${rotuloCartao(k)}`, brl(v), brl(cent(r.totals_by_card?.[`${f === 'debito' ? 'DEBIT' : 'CREDIT'}|${b}`]))) }
  await c.comparar(`${p}: sangria`, brl(g.sangriaCent), brl(cent(r.total_sangria)))
  await c.comparar(`${p}: suprimento`, brl(g.suprimentoCent), brl(cent(r.total_suprimento)))
  await c.comparar(`${p}: dinheiro esperado`, brl(g.dinheiroEsperadoCent), brl(cent(r.expected_cash)))
  await c.comparar(`${p}: itens, taxa e faturado`, `${brl(fat.itensCent)} / ${brl(fat.taxaCent)} / ${brl(fat.faturadoCent)}`, `${brl(cent(r.items_total))} / ${brl(cent(r.service_fee_total))} / ${brl(cent(r.payments_total))}`)
  await c.comparar(`${p}: itens cancelados`, `${fat.canceladoQtd} / ${brl(fat.canceladoCent)}`, `${Number(r.canceled_items_count)} / ${brl(cent(r.canceled_items_total))}`)
  // por operador: as contas do turno são só as de quem recebeu
  const porOp: Record<string, number> = {}
  for (const a of r.accounts ?? []) porOp[a.operador ?? '?'] = (porOp[a.operador ?? '?'] ?? 0) + 1
  const espOp = Object.fromEntries(Object.entries(g.porOperador).map(([k, v]) => [k, v.contas]))
  await c.comparar(`${p}: contas por operador (um turno só enxerga o próprio operador)`, JSON.stringify(espOp), JSON.stringify(porOp))
  if (extra.contadoCent != null) {
    const sh = (await c.db.query('select status, closing_counted_cash from public.cash_shifts where id = $1', [t.id])).rows[0]
    await c.comparar(`${p}: turno fechado com o contado`, `closed / ${brl(extra.contadoCent)}`, `${sh?.status} / ${sh?.closing_counted_cash != null ? brl(G.centavosDeReais(sh.closing_counted_cash)) : 'sem'}`)
    await c.comparar(`${p}: diferença gravada`, brl(C.diferencaDoCaixa(extra.contadoCent, g.dinheiroEsperadoCent)), r.difference != null ? brl(cent(r.difference)) : 'sem')
  }
}

// ---- 9) Fechar o caixa: tela + papel + servidor ----
async function fecharEConferir(c: Cena, t: TurnoRobo, rotulo: string, contadoCent: number, desde: string, opcoes: { semServidor?: boolean } = {}) {
  const cx = t.ap
  const dlg = await abrirFechamento(cx)
  const tela = lerTelaFechamento(await dlg.innerText())
  const g = await conferirTela(c, rotulo, t, tela, opcoes)
  await contarGaveta(dlg, contadoCent)
  // diferença ao vivo na tela (só quem vê o esperado)
  const ao = await dlg.innerText()
  const dif = ao.match(/(Confere certinho|Sobra|Falta)\s*\n?\s*(\+?R\$\s*-?[\d.,]+)/)
  const difEsp = C.diferencaDoCaixa(contadoCent, g.dinheiroEsperadoCent)
  if (tela.esperadoCent != null) {
    const lido = dif ? (/Confere/.test(dif[1]) ? 0 : (dif[2].includes('-') ? -1 : 1) * (G.centavosDeTexto(dif[2].replace('-', '')) ?? 0)) : null
    await c.comparar(`${rotulo} (tela): diferença ao contar R$ ${(contadoCent / 100).toFixed(2).replace('.', ',')}`, brl(difEsp), lido != null ? brl(lido) : 'sem diferença na tela')
  }
  const totalContado = G.centavosDeTexto((await dlg.innerText()).match(/Total contado\s+R\$\s*([\d.,]+)/)?.[1] ?? '')
  await c.comparar(`${rotulo} (tela): total contado da gaveta`, brl(contadoCent), totalContado != null ? brl(totalContado) : 'ausente')
  // máquina carregada: o aplicativo às vezes acha que ficou sem internet (consulta lenta do banco). Fora do teste de queda de propósito, espera a conexão voltar antes de fechar.
  if (!opcoes.semServidor) {
    const faixa = cx.page.getByText(/^Sem internet\./)
    for (let i = 0; i < 40 && (await faixa.first().isVisible().catch(() => false)); i++) { if (i === 0) infos.push(`${c.loja}/${c.tamanho} ${c.turno}: o app mostrou "Sem internet" por lentidão do banco local antes de fechar (ambiente)`); await sleep(3000) }
  }
  const marca = cx.d.marcaDocs()
  await dlg.getByRole('button', { name: /Confirmar Fechamento/ }).click()
  await sleep(3000)
  // diferença acima da tolerância pede supervisor: o roteiro do robô usa diferença pequena e a loja de teste não tem tolerância; se pedir, registra
  const pede = await cx.page.getByText('aprovação necessária').first().isVisible().catch(() => false)
  if (pede) { infos.push(`${c.loja}/${c.tamanho} ${c.turno}: o fechamento pediu aprovação de supervisor (diferença ${brl(difEsp)})`); await c.print('pede-supervisor'); throw new Error('fechamento pediu aprovação de supervisor') }
  // contagem cega: quem não vê o esperado vê a diferença depois de fechar
  const cego = await cx.page.getByRole('dialog').filter({ hasText: /Esperado|Diferença|diferença/ }).last().innerText().catch(() => '')
  if (tela.esperadoCent == null && cego) infos.push(`${c.loja}/${c.tamanho} ${c.turno}: resultado mostrado depois do fechamento (contagem cega): ${cego.replace(/\s+/g, ' ').slice(0, 140)}`)
  await fecharJanelas(cx)
  const papel = await papelDoFechamento(c, cx, marca, desde, t.id)
  if (!papel) await c.comparar(`${rotulo} (papel): fechamento impresso`, '1 papel de fechamento', 'nenhum papel saiu')
  else { papeis.push({ loja: c.loja, tamanho: c.tamanho, turno: c.turno, origem: papel.origem, texto: papel.texto }); await conferirPapel(c, rotulo, t, papel.texto, contadoCent, opcoes) }
  return { tela, papel }
}

// ---- 10) Cenário de uma loja num tamanho ----
const SEMEADOS = (ehZZ: boolean) => ehZZ
type Prod = Record<'A' | 'B' | 'Cp' | 'Dp' | 'Ep', D.ProdutoTeste>
async function produtosDa(db: D.Banco, lojaDb: D.LojaTeste, ehZZ: boolean): Promise<Prod> {
  return {
    A: ehZZ ? await D.produtoPorNome(db, lojaDb, '[SEMENTE] Prato do dia') : await D.produtoSimples(db, lojaDb, 'kitchen', 4),
    B: ehZZ ? await D.produtoPorNome(db, lojaDb, '[SEMENTE] Suco (promoção)') : await D.produtoSimples(db, lojaDb, 'bar', 4),
    Cp: ehZZ ? await D.produtoPorNome(db, lojaDb, '[SEMENTE] Pizza (tamanho e adicionais)', [{ grupo: 'Tamanho', nome: 'Média' }, { grupo: 'Adicionais', nome: 'Bacon' }]) : await D.produtoComOpcional(db, lojaDb),
    Dp: ehZZ ? await D.produtoPorNome(db, lojaDb, '[SEMENTE] Cerveja long neck') : await D.produtoSimples(db, lojaDb, 'bar', 9),
    Ep: ehZZ ? await D.produtoPorNome(db, lojaDb, '[SEMENTE] Pudim') : await D.produtoSimples(db, lojaDb, 'kitchen', 9),
  }
}
const metade = (n: number) => Math.floor(n / 2)
/** Entrega em dinheiro arredondada para cima em R$ 10 mais R$ 10 (sempre dá troco). */
const entregaComTroco = (total: number) => Math.ceil(total / 1000) * 1000 + 1000

async function cenario(browser: Awaited<ReturnType<typeof chromium.launch>>, loja: { slug: string; rotulo: string }, tamanho: Tamanho) {
  const db = await D.conectar(RAIZ)
  const lojaDb = await D.lerLoja(db, loja.slug)
  const c = new Cena(loja.rotulo, tamanho, db, lojaDb)
  const apars: Ap[] = []
  const desde = new Date(Date.now() - 2000).toISOString()
  const ehZZ = loja.slug.startsWith('zz-')
  try {
    const P = await produtosDa(db, lojaDb, ehZZ)
    const mesas = await D.mesasLivres(db, lojaDb, 6, ehZZ ? 6 : 31)
    progresso(`[${c.loja}/${tamanho}] mesas ${mesas.map((m) => m.numero).join(',')}; produtos: ${Object.values(P).map((p) => p.nome).join(' | ')}`)
    const gar = await aparelho(browser, `garcom-${loja.rotulo}-${tamanho}`, tamanho); apars.push(gar)
    const ger = await aparelho(browser, `gerente-${loja.rotulo}-${tamanho}`, tamanho); apars.push(ger)
    const cai = await aparelho(browser, `caixa-${loja.rotulo}-${tamanho}`, tamanho); apars.push(cai)
    const lgG = loginDe('garcom', loja.slug), lgM = loginDe('gerente', loja.slug), lgC = loginDe('caixa', loja.slug)
    const nomeGarcom = 'Teste garcom'
    if (!(await c.etapa('entrar (garçom)', () => entrar(gar, lgG)))) return
    if (!(await c.etapa('entrar (gerente)', () => entrar(ger, lgM)))) return
    if (!(await c.etapa('entrar (caixa)', () => entrar(cai, lgC)))) return
    const notasAntes = await D.contarNotas(db, lojaDb.id)

    // ===== TURNO 1: caixa (R$ 100) e gerente (R$ 50) abertos ao mesmo tempo =====
    c.turno = 'turno 1'
    let T1 = null as TurnoRobo | null, T2 = null as TurnoRobo | null
    await c.etapa('caixa abre o turno 1 (fundo R$ 100)', async () => { T1 = await abrirNoRobo(c, cai, lgC, 'Teste caixa', 100) })
    await c.etapa('gerente abre o próprio turno (fundo R$ 50)', async () => { T2 = await abrirNoRobo(c, ger, lgM, 'Teste gerente', 50) })
    if (!T1) return
    const [m1, m2, m3, m4] = mesas
    const r1: Lancamento[] = [{ produto: P.A, qtd: 2 }, { produto: P.B, qtd: 1 }]
    const r2: Lancamento[] = [{ produto: P.A, qtd: 1 }, { produto: P.Cp, qtd: 1 }, { produto: P.Dp, qtd: 1 }]
    const r3: Lancamento[] = [{ produto: P.Ep, qtd: 2 }, { produto: P.B, qtd: 1 }]
    const r4: Lancamento[] = [{ produto: P.A, qtd: 1 }, { produto: P.Ep, qtd: 1 }]
    for (const [m, r] of [[m1, r1], [m2, r2], [m3, r3], [m4, r4]] as const) await c.etapa(`garçom lança a mesa ${m.numero}`, () => lancarNaMesa(gar, m.numero, r, lgG, nomeGarcom))
    await c.etapa(`gerente cancela ${P.Dp.nome} da mesa ${m2.numero} com senha`, () => cancelarItem(ger, lgM, m2.numero, P.Dp))
    const r2Vivo: Lancamento[] = [r2[0], r2[1]]
    await c.etapa('gerente entrega os itens das mesas 6 a 9 na Produção', () => entregarMesas(c, ger, [m1, m2, m3, m4]))

    // pagamentos do caixa: dinheiro com troco; crédito+PIX; débito+dinheiro com troco
    await c.etapa('caixa recebe a mesa 1 (Dinheiro com troco)', async () => { await receber(c, T1!, m1, r1, [], (tot) => [{ forma: 'dinheiro', valorCent: entregaComTroco(tot) }]) })
    await c.etapa('caixa registra sangria R$ 30,00', () => movimento(c, T1!, 'sangria', 3000, 'Robô sangria'))
    await c.etapa('caixa registra suprimento R$ 20,00', () => movimento(c, T1!, 'suprimento', 2000, 'Robô suprimento'))
    await c.etapa('caixa recebe a mesa 2 (item cancelado antes; Crédito Visa + PIX)', async () => { await receber(c, T1!, m2, r2Vivo, [{ produto: P.Dp, qtd: 1 }], (tot) => [{ forma: 'credito', bandeira: 'visa', valorCent: metade(tot) }, { forma: 'pix', valorCent: tot - metade(tot) }]) })
    await c.etapa('caixa recebe a mesa 3 (Débito Mastercard + Dinheiro com troco)', async () => { await receber(c, T1!, m3, r3, [], (tot) => [{ forma: 'debito', bandeira: 'mastercard', valorCent: metade(tot) }, { forma: 'dinheiro', valorCent: entregaComTroco(tot - metade(tot)) }]) })
    if (T2) {
      await c.etapa('gerente registra sangria R$ 15,00 no turno dele', () => movimento(c, T2!, 'sangria', 1500, 'Robô gerente sangria'))
      await c.etapa('gerente recebe a mesa 4 no turno dele (Dinheiro com troco)', async () => { await receber(c, T2!, m4, r4, [], (tot) => [{ forma: 'dinheiro', valorCent: entregaComTroco(tot) }]) })
    }
    await c.etapa('conferir o turno 1 no servidor antes de fechar', () => conferirServidor(c, 'turno 1 (antes de fechar)', T1!))
    // fecha: conta a gaveta com R$ 5,00 a menos que o esperado (falta de R$ 5,00)
    c.turno = 'turno 1 (caixa)'
    const g1 = C.resumoDoTurno({ id: T1!.id, operador: T1!.operador, fundoCent: T1!.fundoCent }, T1!.contas, T1!.movimentos)
    const contado1 = g1.dinheiroEsperadoCent - 500
    await c.etapa('caixa fecha o turno 1 (conta R$ 5,00 a menos): tela, papel e servidor', async () => {
      await fecharEConferir(c, T1!, 'fechamento do caixa', contado1, desde)
      await conferirServidor(c, 'fechamento do caixa', T1!, { contadoCent: contado1 })
    })
    if (T2) {
      c.turno = 'turno 1 (gerente)'
      const g2 = C.resumoDoTurno({ id: T2!.id, operador: T2!.operador, fundoCent: T2!.fundoCent }, T2!.contas, T2!.movimentos)
      await c.etapa('gerente fecha o turno dele (confere certinho): tela, papel e servidor', async () => {
        await fecharEConferir(c, T2!, 'fechamento do gerente', g2.dinheiroEsperadoCent, desde)
        await conferirServidor(c, 'fechamento do gerente', T2!, { contadoCent: g2.dinheiroEsperadoCent })
      })
      // um turno não enxerga o pagamento do outro (as duas contas ficaram só no turno de quem recebeu)
      const naoMistura = (await db.query(`select s.id, count(*) c from public.orders o join public.cash_shifts s on s.id::text = o.payment_details->>'cash_shift_id' where s.id = any($1) and o.table_id = any($2) group by s.id`, [[T1!.id, T2!.id], [m1.id, m2.id, m3.id, m4.id]])).rows
      await c.comparar('um turno não enxerga pagamento do outro: mesas por turno no banco', [`${T1!.id.slice(0, 8)}=3`, `${T2!.id.slice(0, 8)}=1`].sort().join(' '), naoMistura.map((r: any) => `${String(r.id).slice(0, 8)}=${r.c}`).sort().join(' '))
    }

    // ===== TURNO 2: sem internet =====
    if (!SEM_OFFLINE) await turnoSemInternet(c, { gar, ger, cai, lgG, lgC, nomeGarcom }, P, mesas.slice(4), desde)

    // nada de nota fiscal
    const notasDepois = await D.contarNotas(db, lojaDb.id)
    infos.push(`${c.loja}/${tamanho}: notas fiscais antes ${notasAntes}, depois ${notasDepois}`)
  } catch (e) {
    await c.erro('cenário', e)
  } finally {
    for (const a of apars) { a.prot.salvar(a.nome); await a.d.fechar().catch(() => {}) }
    await db.end().catch(() => {})
  }
}

/** Turno 2 do caixa: uma venda com internet, depois a internet do NAVEGADOR cai (o banco segue de pé), venda e sangria ficam na fila do aparelho, o caixa fecha sem internet (cópia + fila);
 *  a internet volta e confere que nada duplicou nem sumiu e que os números do servidor são os mesmos. */
async function turnoSemInternet(c: Cena, ap: { gar: Ap; ger: Ap; cai: Ap; lgG: Login; lgC: Login; nomeGarcom: string }, P: Prod, mesas: { id: string; numero: number }[], desde: string) {
  const { gar, ger, cai, lgG, lgC, nomeGarcom } = ap
  c.turno = 'turno 2 (sem internet)'
  const [m5, m6] = mesas
  const r5: Lancamento[] = [{ produto: P.A, qtd: 1 }, { produto: P.Ep, qtd: 1 }]
  const r6: Lancamento[] = [{ produto: P.B, qtd: 2 }, { produto: P.A, qtd: 1 }]
  let T3 = null as TurnoRobo | null
  if (!(await c.etapa('caixa abre o turno 2 (fundo R$ 80)', async () => { T3 = await abrirNoRobo(c, cai, lgC, 'Teste caixa', 80) }))) return
  for (const [m, r] of [[m5, r5], [m6, r6]] as const) await c.etapa(`garçom lança a mesa ${m.numero}`, () => lancarNaMesa(gar, m.numero, r, lgG, nomeGarcom))
  await c.etapa('gerente entrega os itens das mesas na Produção', () => entregarMesas(c, ger, [m5, m6]))
  await c.etapa('caixa recebe a mesa 5 com internet (PIX)', async () => { await receber(c, T3!, m5, r5, [], (tot) => [{ forma: 'pix', valorCent: tot }]) })
  // o caixa abre a tela do Caixa (guarda a cópia do resumo e da fila) e fica nela; a internet cai
  await fecharJanelas(cai); await irPara(cai, 'caixa'); await sleep(1500)
  await cai.page.waitForFunction(() => true); await sleep(65000) // a tela do Caixa guarda o resumo do turno a cada minuto
  const ctx = cai.page.context()
  const marca = cai.d.marcaDocs()
  await c.etapa('a internet do navegador do caixa cai (o banco segue de pé)', async () => { cai.d.silencio = true; await ctx.setOffline(true); await sleep(1500) })
  await c.etapa('sem internet: caixa recebe a mesa 6 (Dinheiro com troco; fica na fila do aparelho)', async () => { await receber(c, T3!, m6, r6, [], (tot) => [{ forma: 'dinheiro', valorCent: entregaComTroco(tot) }], { offline: true }) })
  await c.etapa('sem internet: caixa registra sangria R$ 10,00 (fila do aparelho)', () => movimento(c, T3!, 'sangria', 1000, 'Robô offline'))
  // fecha o caixa sem internet: resumo = cópia guardada + fila
  const g3 = C.resumoDoTurno({ id: T3!.id, operador: T3!.operador, fundoCent: T3!.fundoCent }, T3!.contas, T3!.movimentos)
  const contado = g3.dinheiroEsperadoCent
  c.turno = 'turno 2 (fechado sem internet)'
  await c.etapa('sem internet: caixa fecha o turno (confere certinho): tela e papel', async () => { await fecharEConferir(c, T3!, 'fechamento sem internet', contado, desde, { semServidor: true }) })
  void marca
  await c.etapa('a internet volta: a fila sincroniza', async () => { await ctx.setOffline(false); cai.d.silencio = false; await sleep(2000) })
  // espera o servidor receber: turno fechado + pagamento da mesa 6 + sangria
  let ok = false
  for (let i = 0; i < 90 && !ok; i++) {
    await sleep(2000)
    const st = (await c.db.query(`select (select status from public.cash_shifts where id = $1) st, (select count(*) from public.cash_movements where shift_id = $1) mv, (select count(*) from public.orders o where o.payment_details->>'cash_shift_id' = $1::text and o.table_id = $2) pg`, [T3!.id, m6.id])).rows[0]
    ok = st.st === 'closed' && Number(st.mv) >= 1 && Number(st.pg) >= 1
  }
  await c.comparar('a internet volta: turno fechado, pagamento e sangria chegaram ao servidor', 'sincronizou', ok ? 'sincronizou' : 'não sincronizou em 3 min')
  await sleep(8000) // dá tempo de uma repetição da fila aparecer
  c.turno = 'turno 2 (depois de voltar)'
  const mv = (await c.db.query('select count(*) c from public.cash_movements where shift_id = $1', [T3!.id])).rows[0]
  await c.comparar('a internet volta: sangria não duplicou', String(T3!.movimentos.length), String(mv.c))
  const pagos = (await c.db.query(`select o.table_id, count(distinct public._chave_conta_paga(o.table_id, o.id, o.payment_details)) c from public.orders o where o.payment_details->>'cash_shift_id' = $1::text group by o.table_id`, [T3!.id])).rows
  await c.comparar('a internet volta: uma conta paga por mesa (sem duplicar)', `${m5.numero}=1 ${m6.numero}=1`, pagos.map((r: any) => `${mesas.find((m) => m.id === r.table_id)?.numero ?? '?'}=${r.c}`).sort().join(' '))
  await conferirServidor(c, 'depois de voltar a internet', T3!, { contadoCent: contado })
  // o papel do fechamento sem internet não pode ter saído duas vezes ao voltar
  const nPapeis = cai.d.docsDesde(marca).filter((d: any) => /POSICAO DO CAIXA/.test(d.texto || '')).length + Number((await c.db.query(`select count(*) c from public.print_jobs where store_id = $1 and created_at >= $2::timestamptz and (title ilike 'Fechamento%' or content ilike '%POSICAO DO CAIXA%')`, [c.lojaDb.id, desde])).rows[0].c)
  infos.push(`${c.loja}/${c.tamanho}: papéis de fechamento do aparelho do caixa + fila desde o início da loja: ${nPapeis}`)
}

// ---- 11) Execução ----
const t0 = Date.now()
function gravarSaidas() {
  const lista = ordenarFalhas(falhas)
  fs.writeFileSync(path.join(SAIDA, 'falhas-caixa.md'), formatarListaFalhas(lista, { visitas: passos.length, telas: new Set(passos.map((p) => `${p.loja}/${p.turno}`)).size, logins: 3 }).replace('# Falhas do robô do Vendas (passeio por todas as telas)', '# Falhas do robô do caixa e do fechamento (ticket 19; coluna "tela" = turno, a forma de pagamento está no passo)'))
  fs.writeFileSync(path.join(SAIDA, 'passos-caixa.json'), JSON.stringify(passos, null, 1))
  fs.writeFileSync(path.join(SAIDA, 'passos-caixa.md'), ['# Conferências do caixa e do fechamento (cada linha: gabarito x tela/papel/servidor)', '', '| Loja | Tamanho | Turno | Passo | Esperado | Mostrado | Resultado |', '|---|---|---|---|---|---|---|',
    ...passos.map((p) => `| ${p.loja} | ${p.tamanho} | ${p.turno} | ${p.passo} | ${p.esperado} | ${p.mostrado} | ${p.ok ? 'ok' : 'DIVERGE'} |`), '', ...infos.map((i) => `- ${i}`), ''].join('\n'))
  fs.writeFileSync(path.join(SAIDA, 'papeis-fechamento.json'), JSON.stringify(papeis, null, 1))
  const resumo = { rodada: ID_RODADA, conferencias: passos.length, ok: passos.filter((p) => p.ok).length, divergencias: falhas.filter((f) => f.gravidade === 1).length, errosDoRobo: falhas.filter((f) => f.gravidade === 2).length, falhas: falhas.length, papeisLidos: papeis.length, sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(SAIDA, 'falhas-caixa.md'))).digest('hex'), segundos: Math.round((Date.now() - t0) / 1000), ambiente }
  fs.writeFileSync(path.join(SAIDA, 'resumo-caixa.json'), JSON.stringify(resumo, null, 1))
  return resumo
}
void SEMEADOS
const browser = await chromium.launch(process.env.ROBO_CANAL ? { channel: process.env.ROBO_CANAL } : undefined)
for (const loja of lojasAlvo) for (const t of tamanhosAlvo) {
  progresso(`=== ${loja.rotulo} / ${t} ===`)
  try { await cenario(browser, loja, t) } catch (e) {
    progresso(`cenário ${loja.rotulo}/${t} abortou: ${(e as Error).message}`)
    falhas.push({ tipo: 'execucao', gravidade: 2, loja: loja.rotulo, cargo: 'caixa', tamanho: t, tela: '-', passo: 'cenário inteiro', esperado: 'cenário executado até o fim', mostrado: `abortou: ${String((e as Error).message ?? e).slice(0, 300)}`, print: '' })
  }
  gravarSaidas()
}
await browser.close()
console.log(JSON.stringify(gravarSaidas()))
process.exit(falhas.length ? 1 : 0)
