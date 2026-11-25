// Robô de passeio do Norte Vendas (ticket 15): entra na cópia local com cada cargo, em cada loja, no PC (1366x768) e no celular (390 px),
// e SÓ NAVEGA/LÊ cada área. Nunca aperta botão que grava: os botões de gravação são apenas inventariados.
// Recusa rodar fora de http://127.0.0.1:3108 e sem as travas do ticket 14.
// Uso: npm run robo   (saída em .local-data/robo/<rodada>/, fora do git). ROBO_PARALELO=3 acelera; ROBO_SO=dono.sertao filtra (depuração).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { chromium, type Page } from 'playwright'
// @ts-ignore .mjs do portão de deploy, reaproveitado (aparelho com impressão interceptada e erros coletados)
import { Dispositivo, sleep } from '../../scripts/e2e/lib/dispositivo.mjs'
import { verificarTravaLocal, protegerNavegador } from './trava.ts'
import { lerContexto } from './contexto.ts'
import { coletar, assinatura } from './coletor.ts'
import { planejar, contarVisitas, TAMANHOS, TITULO_DA_TELA, type Cargo, type EntradaLogin, type Tamanho, type Visita } from './visitas.ts'
import { gravidadeDoTipo, ehFalhaDeCarga, formatarListaFalhas, formatarInventario, valoresInvalidos, ordenarFalhas, type Falha, type TipoFalha, type TelaInventario, type Acao } from './relatorio.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')

function sair(msg: string, codigo = 2): never {
  console.error(`ROBÔ RECUSOU RODAR: ${msg}`)
  process.exit(codigo)
}

// ---- 1) Trava (ticket 14): URL base local, .env.local local com as duas travas, shell sem sobrepor ----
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
if (!logins.length) sair('.local-data/logins.txt sem logins de teste')
const CARGOS: Record<string, Cargo> = { dono: 'dono', gerente: 'gerente', caixa: 'caixa', garcom: 'garcom' }
const filtro = process.env.ROBO_SO

const ctx = await lerContexto(RAIZ, logins.filter((l) => l.tipo === 'loja').map((l) => l.ident))
const nomeLoja = (slug: string) => ctx.lojas.find((l) => l.slug === slug)?.nome ?? slug
const lojaDoSlug = (slug: string) => ctx.lojas.find((l) => l.slug === slug)!

type LoginLoja = Login & { cargo: Cargo; entrada: EntradaLogin; loja: string }
const lojistas: LoginLoja[] = []
for (const lg of logins.filter((l) => l.tipo === 'loja')) {
  const cargo = CARGOS[lg.ident.split('.')[0]]
  const u = ctx.usuarios.find((x) => x.email === lg.ident)
  const loja = ctx.lojas.find((x) => x.slug === lg.slug)
  if (!cargo || !u || !loja) { console.error(`aviso: login ${lg.ident} sem usuário/loja no banco local (ignorado)`); continue }
  lojistas.push({ ...lg, cargo, loja: loja.nome, entrada: { cargo, loja: loja.nome, user: usuarioDoApp(cargo, u), store: { config: loja.config } } })
}
// O garçom NÃO tem perfil: o login dele cai na tela livre de Mesas (role 'open', StoreModule.handleLogin). O plano usa o papel real do app.
function usuarioDoApp(cargo: Cargo, u: { role: string; permissions: Record<string, any> }) {
  return cargo === 'garcom' ? { role: 'open', permissions: {} } : { role: u.role, permissions: u.permissions }
}
const master = logins.find((l) => l.tipo === 'admin')
const alvoLojistas = filtro ? lojistas.filter((l) => l.ident.startsWith(filtro)) : lojistas
const lojasCardapio = filtro ? [] : [...new Set(lojistas.map((l) => l.slug))].sort()

// ---- 3) Plano: número esperado de visitas calculado do código (lib/adminNav.ts AREAS, módulos e permissões) ----
const plano = planejar({ logins: alvoLojistas.map((l) => l.entrada), lojasCardapio: lojasCardapio.map(nomeLoja), master: !!master && !filtro, tamanhos: process.env.ROBO_TAMANHO ? [process.env.ROBO_TAMANHO as Tamanho] : undefined })
const contagem = contarVisitas(plano)

const ID_RODADA = process.env.ROBO_RODADA ?? new Date().toISOString().replace(/[:.]/g, '-')
const SAIDA = path.join(RAIZ, '.local-data', 'robo', ID_RODADA)
fs.mkdirSync(path.join(SAIDA, 'prints'), { recursive: true })

// Progresso em arquivo (o terminal pode ser filtrado/bufferizado por quem chama): .local-data/robo/<rodada>/progresso.log
const progresso = (m: string) => { fs.appendFileSync(path.join(SAIDA, 'progresso.log'), `${new Date().toISOString().slice(11, 19)} ${m}\n`); if (process.env.ROBO_VERBOSE) console.log(m) }

// ---- 4) Utilidades ----
const norm = (s: string) => s.replace(/\s+/g, ' ').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '<uuid>').replace(/[?&][^\s"']*/g, '').replace(/127\.0\.0\.1:\d+/g, 'local').slice(0, 220)
const slugArq = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()
const fixos = /^(Caixa|Gestão de Mesas|Balcão|Cardápio|Administração|Avisos|Bater ponto|Sair|Meu Perfil|Mesas)\b|Sem login|Meu Perfil/

// Requisições a dados (REST e /api) ainda em andamento por página: a tela só está pronta quando nenhuma está pendente.
const pendentes = new WeakMap<Page, { n: number }>()
async function esperarEstabilizar(page: Page) {
  let anterior = ''
  let iguais = 0
  for (let i = 0; i < 25 && iguais < 3; i++) {
    await page.waitForTimeout(400)
    const agora = await page.evaluate(assinatura).catch(() => '')
    iguais = agora === anterior && (pendentes.get(page)?.n ?? 0) === 0 ? iguais + 1 : 0
    anterior = agora
  }
}

type Saida = { falhas: Falha[]; inventario: TelaInventario[]; feitas: string[]; retentativas: string[]; lentidao: Falha[] }
const vazia = (): Saida => ({ falhas: [], inventario: [], feitas: [], retentativas: [], lentidao: [] })

/** Uma unidade = um aparelho (contexto de navegador) de um login num tamanho. */
async function aparelho(browser: Awaited<ReturnType<typeof chromium.launch>>, nome: string, tamanho: Tamanho) {
  const d = await new Dispositivo(browser, nome, { viewport: TAMANHOS[tamanho], baseUrl: ORIGEM }).iniciar()
  await d.ctx.addInitScript('window.__name = window.__name || ((f) => f)') // tsx/esbuild injeta __name nas funções enviadas ao page.evaluate
  const prot = await protegerNavegador(d.ctx, RAIZ, ID_RODADA, ORIGEM)
  d.page.setDefaultTimeout(60000)
  const rest = new Set<string>()
  const pend = { n: 0 }
  pendentes.set(d.page, pend)
  const ehDado = (r: any) => { const u = new URL(r.url()); return u.pathname.startsWith('/rest/v1/') || u.pathname.startsWith('/api/') }
  d.page.on('request', (r: any) => { const u = new URL(r.url()); if (u.pathname.startsWith('/rest/v1/')) rest.add(u.pathname); if (ehDado(r)) pend.n++ })
  d.page.on('requestfinished', (r: any) => { if (ehDado(r)) pend.n = Math.max(0, pend.n - 1) })
  d.page.on('requestfailed', (r: any) => { if (ehDado(r)) pend.n = Math.max(0, pend.n - 1) })
  return { d, page: d.page as Page, rest, prot }
}

/** Avalia a tela aberta: erros do console/HTTP desde a marca, valores quebrados, rolagem horizontal, texto cortado, tela vazia. */
async function avaliar(v: Visita, a: Awaited<ReturnType<typeof aparelho>>, marca: number, saida: Saida, titulo0: string) {
  const { d, page } = a
  const png = `prints/${slugArq(v.id)}.png`
  const falha = (tipo: TipoFalha, passo: string, esperado: string, mostrado: string) =>
    saida.falhas.push({ tipo, gravidade: gravidadeDoTipo(tipo), loja: v.loja, cargo: v.cargo, tamanho: v.tamanho, tela: v.rotulo, passo, esperado, mostrado, print: png })
  const marcaFalhas = saida.falhas.length
  const passo = `abrir ${v.rotulo}`
  const info = await page.evaluate(coletar)
  const erros = (d.errosDesde(marca) as { tipo: string; texto: string }[]).filter((e) => !/blockedbyclient|BLOCKED_BY_CLIENT|ERR_ABORTED/i.test(e.texto) && !/^Failed to load resource/.test(e.texto) && !/_next\/webpack-hmr/.test(e.texto))
  const por = (t: string) => [...new Set(erros.filter((e) => e.tipo === t).map((e) => norm(e.texto)))].sort()
  for (const t of por('pageerror')) falha('erro-console', passo, 'nenhum erro de JavaScript', `erro de página: ${t}`)
  for (const t of por('console')) falha('erro-console', passo, 'console sem erros', t)
  for (const t of por('http')) falha('erro-http-requisicao', passo, 'requisições sem erro HTTP', t)
  for (const t of por('requestfailed')) falha('erro-http-requisicao', passo, 'requisições sem falha de rede', t)
  if (info.overlay) falha('tela-quebrada', passo, 'tela sem erro de execução', norm(info.overlay))
  if (info.semConteudoUtil) falha('tela-vazia', passo, 'conteúdo na área principal', info.temMain ? 'área principal em branco' : 'sem área principal')
  const inval = valoresInvalidos(info.texto)
  if (inval.length) falha('valor-invalido', passo, 'valores e contas sem NaN/undefined/Infinity', `texto na tela: ${inval.join(', ')}`)
  const larg = `${TAMANHOS[v.tamanho].width}px`
  if (info.estouro) falha('estouro-horizontal', passo, `página sem rolagem horizontal em ${larg}`, 'conteúdo mais largo que a janela')
  for (const c of info.cortados) falha('texto-cortado', passo, 'texto inteiro visível (ou com reticências)', c)
  if (info.totalCortados > info.cortados.length) falha('texto-cortado', passo, 'texto inteiro visível (ou com reticências)', `mais ${info.totalCortados - info.cortados.length} trechos cortados nesta tela`)
  if (saida.falhas.length > marcaFalhas) await page.screenshot({ path: path.join(SAIDA, png) }).catch(() => {})
  saida.inventario.push({ tela: v.rotulo, loja: v.loja, cargo: v.cargo, tamanho: v.tamanho, esperado: v.esperado, resultado: 'abriu', titulo: info.titulo || titulo0, acoes: info.acoes as Acao[] })
}

const tituloDaTela = async (page: Page) => ((await page.locator('h2:visible, header h1:visible').first().textContent().catch(() => '')) || '').trim()

/** Registra falha de cadeado/menu numa visita que nem chegou a abrir a tela. */
async function falhaSimples(v: Visita, a: Awaited<ReturnType<typeof aparelho>>, saida: Saida, tipo: TipoFalha, passo: string, esperado: string, mostrado: string, resultado: string) {
  const png = `prints/${slugArq(v.id)}.png`
  await a.page.screenshot({ path: path.join(SAIDA, png) }).catch(() => {})
  saida.falhas.push({ tipo, gravidade: gravidadeDoTipo(tipo), loja: v.loja, cargo: v.cargo, tamanho: v.tamanho, tela: v.rotulo, passo, esperado, mostrado, print: png })
  saida.inventario.push({ tela: v.rotulo, loja: v.loja, cargo: v.cargo, tamanho: v.tamanho, esperado: v.esperado, resultado, titulo: '', acoes: [] })
}

// ---- 5) Menu lateral: PC usa o aside; celular, a gaveta (Abrir menu), que lista TODAS as áreas com cadeado ----
async function itensMenu(page: Page, tamanho: Tamanho) {
  if (tamanho === 'celular') {
    if (!(await page.getByText('Menu Lojista').isVisible().catch(() => false))) { await page.getByRole('button', { name: 'Abrir menu' }).click(); await sleep(500) }
    const caixa = page.locator('div.sidebar-blue').filter({ hasText: 'Menu Lojista' }).last()
    return caixa.locator('button')
  }
  return page.locator('aside').locator('button')
}
async function fecharGaveta(page: Page) {
  if (await page.getByText('Menu Lojista').isVisible().catch(() => false)) { await page.getByRole('button', { name: 'Fechar menu' }).click().catch(() => {}); await sleep(500) }
}

type ItemMenu = { rotulo: string; trancado: boolean; indice: number }
// Uma ida só à página (com a máquina carregada cada ida custa segundos): rótulo, cadeado e posição de cada botão do menu.
async function lerItens(page: Page, tamanho: Tamanho): Promise<{ itens: ItemMenu[]; botoes: ReturnType<Page['locator']> }> {
  const botoes = await itensMenu(page, tamanho)
  const itens: ItemMenu[] = await page.evaluate((celular) => {
    const raiz = celular
      ? [...document.querySelectorAll('div.sidebar-blue')].filter((d) => (d.textContent || '').includes('Menu Lojista')).pop()
      : document.querySelector('aside')
    if (!raiz) return []
    // selos de contagem ("2 Gestão de Mesas 2", "9+") não fazem parte do nome da área
    return [...raiz.querySelectorAll('button')].map((b, indice) => ({
      rotulo: ((b as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim().replace(/^\d+\+?\s+/, '').replace(/\s+\d+\+?$/, ''),
      trancado: !!b.querySelector('svg.lucide-lock'),
      indice,
    })).filter((x) => x.rotulo)
  }, tamanho === 'celular')
  return { itens, botoes }
}
const RE_ROTULO: Record<string, RegExp> = { caixa: /^Caixa\b/, tables: /^Gestão de Mesas\b/, counter: /^Balcão\b/, menu: /^Cardápio\b/, admin: /^Administração\b/ }

/** Erro de carga (tempo do banco 57014, "offline detectado", rede local recusada) depende da máquina e de quantos aparelhos pedem ao mesmo tempo: recarrega e
 *  refaz a visita (até 3 tentativas). O que persiste na última não entra em falhas.md (não é igual entre rodadas): vai para ambiente-lento.md. */
async function comRetentativas(v: Visita, saida: Saida, quem: string, fazer: () => Promise<void>, recarregar: () => Promise<void>, log: (m: string) => void) {
  const ehCarga = (f: Falha) => ehFalhaDeCarga(f.mostrado)
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    const nF = saida.falhas.length
    const nI = saida.inventario.length
    await fazer()
    const novas = saida.falhas.slice(nF)
    if (tentativa < 3 && novas.some(ehCarga)) {
      saida.retentativas.push(`${quem} / ${v.rotulo}: falha de carga na tentativa ${tentativa}`)
      saida.falhas.length = nF
      saida.inventario.length = nI
      log(`${v.rotulo}: erro de carga (banco/rede local), recarregando para refazer`)
      await recarregar()
      continue
    }
    const carga = novas.filter(ehCarga)
    if (carga.length) {
      saida.falhas.length = nF
      saida.falhas.push(...novas.filter((f) => !ehCarga(f)))
      saida.lentidao.push(...carga)
    }
    break
  }
}

// ---- 6) Unidade lojista: um login num tamanho ----
async function unidadeLojista(browser: any, lg: LoginLoja, tamanho: Tamanho): Promise<Saida> {
  const saida = vazia()
  const visitas = plano.filter((v) => v.loja === lg.loja && v.cargo === lg.cargo && v.tamanho === tamanho)
  const log = (m: string) => progresso(`[${lg.ident.split('@')[0]}/${tamanho}] ${m}`)
  log('abrindo aparelho')
  const a = await aparelho(browser, `${lg.ident}-${tamanho}`, tamanho)
  const { d, page, rest } = a
  log('aparelho aberto, entrando')
  const pngLogin = `prints/${slugArq(`${lg.loja}-${lg.cargo}-${tamanho}-login`)}.png`
  const quebrouTodas = async (motivo: string) => {
    for (const v of visitas) {
      saida.feitas.push(v.id)
      saida.falhas.push({ tipo: 'tela-quebrada', gravidade: 2, loja: v.loja, cargo: v.cargo, tamanho: v.tamanho, tela: v.rotulo, passo: `entrar como ${lg.cargo} em ${lg.loja}`, esperado: 'entrar e ver o painel', mostrado: motivo, print: pngLogin })
      saida.inventario.push({ tela: v.rotulo, loja: v.loja, cargo: v.cargo, tamanho: v.tamanho, esperado: v.esperado, resultado: 'não visitada (login falhou)', titulo: '', acoes: [] })
    }
  }
  try {
    // Máquina carregada deixa o `next dev` lento: até 2 tentativas de entrar (cada uma com tempo largo), para o resultado não depender da carga.
    for (let tentativa = 1; ; tentativa++) {
      try {
        await d.ir('/loja')
        await page.waitForSelector('input[autocomplete=username]', { timeout: 120000 })
        await d.tentarLogin(lg.ident, lg.senha)
        await page.locator('h2:visible, header h1:visible').first().waitFor({ timeout: 120000 })
        break
      } catch (e) { if (tentativa >= 2) throw e }
    }
    log('logado')
    await esperarEstabilizar(page)
  } catch (e) {
    await page.screenshot({ path: path.join(SAIDA, pngLogin) }).catch(() => {})
    await quebrouTodas(norm(String((e as Error).message).split('\n')[0]))
    prot_salvar(a, lg, tamanho); await d.fechar(); return saida
  }
  // Linha de base do polling (5 s e 10 s): tudo que a tela pede sozinha em ociosidade. Rota de dados nova depois do clique numa aba
  // trancada = a aba carregou dados.
  await sleep(12000)

  let adminAberta = false
  const visitar = async (v: Visita) => {
    const tIni = Date.now()
    const marca = d.marcaErros()
    const passo = `abrir ${v.rotulo}`
    try {
      if (v.area === 'operacao') {
        const { itens, botoes } = await lerItens(page, tamanho)
        const re = v.chave === 'kds' ? null : RE_ROTULO[v.chave]
        const item = re ? itens.find((i) => re.test(i.rotulo)) : itens.find((i) => !fixos.test(i.rotulo) && !/^T[A-Z]?\s?Teste/.test(i.rotulo))
        if (v.esperado === 'ausente') {
          if (item) await falhaSimples(v, a, saida, 'tela-quebrada', passo, 'módulo desligado na loja: item fora do menu', `item "${item.rotulo}" aparece no menu`, 'aparece (devia estar ausente)')
          else saida.inventario.push({ tela: v.rotulo, loja: v.loja, cargo: v.cargo, tamanho, esperado: v.esperado, resultado: 'ausente do menu', titulo: '', acoes: [] })
          if (tamanho === 'celular') await fecharGaveta(page)
          return
        }
        if (!item) { await falhaSimples(v, a, saida, 'item-ausente', passo, `item "${v.rotulo}" no menu (${v.esperado})`, 'item não está no menu', 'não está no menu'); if (tamanho === 'celular') await fecharGaveta(page); return }
        if (v.esperado === 'trancada') {
          if (!item.trancado) await falhaSimples(v, a, saida, 'cadeado-ausente', passo, 'aba sem permissão aparece trancada (cadeado)', `"${item.rotulo}" sem cadeado`, 'sem cadeado')
          const tituloAntes = await tituloDaTela(page)
          const antes = new Set(rest)
          await botoes.nth(item.indice).click()
          await sleep(2500)
          if (tamanho === 'celular') await fecharGaveta(page)
          const tituloDepois = await tituloDaTela(page)
          const novas = [...rest].filter((p) => !antes.has(p)).sort()
          // Quem não tem perfil (garçom, tela livre de Mesas) vê o painel "Só com login" no lugar da área: título muda, mas sem conteúdo nem dados.
          const painelTrancado = /Só com login|não tem permissão/i.test(await page.locator('main').innerText().catch(() => ''))
          const abriuArea = TITULO_DA_TELA[v.chave]?.test(tituloDepois) && !painelTrancado
          if (novas.length || abriuArea) {
            await falhaSimples(v, a, saida, 'cadeado-aberto', passo, 'trancada: não abre e não carrega dados', `${abriuArea ? `abriu a tela "${tituloDepois}"` : 'a tela não abriu'}${novas.length ? `; pediu dados: ${novas.join(', ')}` : ''}`, 'ABRIU/CARREGOU (falha grave)')
          } else if (item.trancado) {
            saida.inventario.push({ tela: v.rotulo, loja: v.loja, cargo: v.cargo, tamanho, esperado: v.esperado, resultado: 'trancada (cadeado, não abre, sem dados)', titulo: '', acoes: [] })
          }
          return
        }
        // esperado: abre
        if (item.trancado) { await falhaSimples(v, a, saida, 'cadeado-indevido', passo, 'tem permissão: abre sem cadeado', `"${item.rotulo}" com cadeado`, 'trancada'); if (tamanho === 'celular') await fecharGaveta(page); return }
        await botoes.nth(item.indice).click()
        await sleep(600)
        if (tamanho === 'celular') await fecharGaveta(page)
        await page.locator('h2:visible, header h1:visible').first().waitFor({ timeout: 30000 }).catch(() => {})
        await esperarEstabilizar(page)
        if (v.chave === 'admin') adminAberta = true
        await avaliar(v, a, marca, saida, await tituloDaTela(page))
        if (v.chave !== 'admin') adminAberta = false
      } else {
        // Administração: aba por aba (visitas em ordem de AREAS; a Administração já foi aberta pela visita anterior)
        if (!adminAberta) {
          const { itens, botoes } = await lerItens(page, tamanho)
          const it = itens.find((i) => RE_ROTULO.admin.test(i.rotulo))
          if (it && !it.trancado) { await botoes.nth(it.indice).click(); await sleep(600); if (tamanho === 'celular') await fecharGaveta(page); await esperarEstabilizar(page); adminAberta = true }
        }
        const [areaRot, abaRot] = v.rotulo.split(' › ')
        await irParaAba(page, tamanho, areaRot, abaRot, v, a, saida, marca)
      }
    } catch (e) {
      const png = `prints/${slugArq(v.id)}.png`
      await page.screenshot({ path: path.join(SAIDA, png) }).catch(() => {})
      saida.falhas.push({ tipo: 'timeout', gravidade: 2, loja: v.loja, cargo: v.cargo, tamanho: v.tamanho, tela: v.rotulo, passo, esperado: 'a tela abre e estabiliza', mostrado: norm(String((e as Error).message).split('\n')[0]), print: png })
      saida.inventario.push({ tela: v.rotulo, loja: v.loja, cargo: v.cargo, tamanho: v.tamanho, esperado: v.esperado, resultado: 'timeout', titulo: '', acoes: [] })
    }
    log(`${v.rotulo} (${Math.round((Date.now() - tIni) / 1000)}s)`)
  }
  for (const v of visitas) {
    saida.feitas.push(v.id)
    await comRetentativas(v, saida, `${lg.loja} / ${lg.cargo} / ${tamanho}`, () => visitar(v), async () => {
      await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {})
      // A sessão pode ter sido descartada pelo recarregamento (erro do servidor, token vencido): a tela volta ao login e todas as
      // visitas seguintes dariam timeout. Espera o login OU o cabeçalho; se for o login, entra de novo como o mesmo usuário.
      const campoLogin = page.locator('input[autocomplete=username]:visible')
      const cabecalho = page.locator('h2:visible, header h1:visible')
      await page.locator('input[autocomplete=username]:visible, h2:visible, header h1:visible').first().waitFor({ timeout: 120000 }).catch(() => {})
      if (await campoLogin.count().catch(() => 0)) {
        log('recarga caiu no login: entrando de novo')
        await d.tentarLogin(lg.ident, lg.senha)
      }
      await cabecalho.first().waitFor({ timeout: 120000 }).catch(() => {})
      await esperarEstabilizar(page)
      await sleep(3000)
      adminAberta = false
    }, log)
  }
  prot_salvar(a, lg, tamanho)
  await d.fechar()
  return saida
}

function prot_salvar(a: Awaited<ReturnType<typeof aparelho>>, lg: { ident: string }, tamanho: string) { a.prot.salvar(`${lg.ident.split('@')[0]}-${tamanho}`) }

/** Administração: entra na área e clica na aba. PC: trilho de áreas + pílulas. Celular: cartões -> área -> pílulas. */
async function irParaAba(page: Page, tamanho: Tamanho, areaRot: string, abaRot: string, v: Visita, a: Awaited<ReturnType<typeof aparelho>>, saida: Saida, marca: number) {
  const passo = `abrir ${v.rotulo}`
  const reArea = new RegExp(`^${areaRot}`) // textContent junta nome e descrição sem espaço ("CaixaTurnos e regras..."): sem \\b
  const pilula = () => page.getByRole('tab', { name: new RegExp(`^${abaRot}$`) })
  if (!(await pilula().isVisible().catch(() => false))) {
    if (tamanho === 'celular') {
      const voltar = page.locator('main button:visible').filter({ hasText: /^\s*Administração\s*$/ })
      if (await voltar.count()) { await voltar.first().click(); await sleep(400) }
      await page.locator('main button:visible').filter({ hasText: reArea }).first().click() // o trilho do PC também está no DOM (escondido no celular)
    } else {
      await page.locator('nav[aria-label="Administração"] button').filter({ hasText: reArea }).first().click()
    }
    await sleep(500)
  }
  const p = pilula().first()
  await p.waitFor({ timeout: 15000 })
  const trancada = (await p.getAttribute('aria-disabled')) === 'true' || (await p.locator('svg.lucide-lock[aria-label]').count()) > 0
  if (v.esperado === 'trancada') {
    if (!trancada) await falhaSimples(v, a, saida, 'cadeado-ausente', passo, 'aba sem permissão aparece trancada (cadeado)', `"${abaRot}" sem cadeado`, 'sem cadeado')
    const antes = new Set(a.rest)
    await p.click()
    await sleep(2500)
    const aberta = (await pilula().first().getAttribute('aria-selected', { timeout: 8000 }).catch(() => 'false')) === 'true'
    const novas = [...a.rest].filter((x) => !antes.has(x)).sort()
    if (aberta || novas.length) await falhaSimples(v, a, saida, 'cadeado-aberto', passo, 'trancada: não abre e não carrega dados', `${aberta ? 'a aba abriu' : 'a aba não abriu'}${novas.length ? `; pediu dados: ${novas.join(', ')}` : ''}`, 'ABRIU/CARREGOU (falha grave)')
    else if (trancada) saida.inventario.push({ tela: v.rotulo, loja: v.loja, cargo: v.cargo, tamanho: v.tamanho, esperado: v.esperado, resultado: 'trancada (cadeado, não abre, sem dados)', titulo: '', acoes: [] })
    return
  }
  if (trancada) { await falhaSimples(v, a, saida, 'cadeado-indevido', passo, 'tem permissão: abre sem cadeado', `"${abaRot}" com cadeado`, 'trancada'); return }
  await p.click()
  await sleep(600)
  await esperarEstabilizar(page)
  const selecionada = (await pilula().first().getAttribute('aria-selected', { timeout: 8000 }).catch(() => 'sumiu')) !== 'false'
  await avaliar(v, a, marca, saida, abaRot)
  if (!selecionada) await falhaSimples(v, a, saida, 'tela-quebrada', passo, 'a aba clicada fica selecionada', 'a aba não ficou selecionada', 'não abriu')
}

// ---- 7) Master e cardápio do cliente ----
async function unidadeMaster(browser: any, tamanho: Tamanho): Promise<Saida> {
  const saida = vazia()
  const v = plano.find((x) => x.area === 'master' && x.tamanho === tamanho)!
  saida.feitas.push(v.id)
  const a = await aparelho(browser, `master-${tamanho}`, tamanho)
  const { d, page } = a
  const png = `prints/${slugArq(v.id)}.png`
  try {
    await d.ir('/painel')
    const campo = page.getByPlaceholder('admin ou seu@email.com')
    await campo.waitFor({ timeout: 90000 })
    await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {})
    // Se o clique vem antes da hidratação do React, o app zera os campos e ignora o clique: repete até entrar (máx. 5 vezes).
    let entrou = false
    for (let t = 1; t <= 5 && !entrou; t++) {
      await campo.fill(master!.ident)
      await page.locator('input[type=password]').first().fill(master!.senha)
      await page.getByRole('button', { name: /^Entrar/ }).click()
      entrou = await campo.waitFor({ state: 'detached', timeout: 8000 }).then(() => true, () => false)
      if (!entrou && (await page.getByText('Usuário ou senha incorretos').count()) > 0 && t >= 3) throw new Error('painel Master recusou o login de teste')
    }
    if (!entrou) throw new Error('painel Master não saiu da tela de login')
    await page.locator('h1:visible, h2:visible').first().waitFor({ timeout: 30000 })
    await sleep(800)
    const marca = d.marcaErros()
    await esperarEstabilizar(page)
    await avaliar(v, a, marca, saida, 'Painel Master')
  } catch (e) {
    await page.screenshot({ path: path.join(SAIDA, png) }).catch(() => {})
    saida.falhas.push({ tipo: 'tela-quebrada', gravidade: 2, loja: v.loja, cargo: v.cargo, tamanho, tela: v.rotulo, passo: 'entrar no painel Master e abrir a lista de lojas', esperado: 'lista de lojas', mostrado: norm(String((e as Error).message).split('\n')[0]), print: png })
    saida.inventario.push({ tela: v.rotulo, loja: v.loja, cargo: v.cargo, tamanho, esperado: v.esperado, resultado: 'não visitada (login falhou)', titulo: '', acoes: [] })
  }
  a.prot.salvar(`master-${tamanho}`)
  await d.fechar()
  return saida
}

async function unidadeCardapio(browser: any, slug: string, tamanho: Tamanho): Promise<Saida> {
  const saida = vazia()
  const loja = nomeLoja(slug)
  const v = plano.find((x) => x.area === 'cardapio' && x.loja === loja && x.tamanho === tamanho)!
  saida.feitas.push(v.id)
  const a = await aparelho(browser, `cardapio-${slug}-${tamanho}`, tamanho)
  const { d, page } = a
  const png = `prints/${slugArq(v.id)}.png`
  const fazer = async () => {
    try {
      const marca = d.marcaErros()
      await d.ir(`/c/${slug}`)
      await page.locator('h1, h2, main').first().waitFor({ timeout: 90000 })
      await esperarEstabilizar(page)
      await avaliar(v, a, marca, saida, `/c/${slug}`)
    } catch (e) {
      await page.screenshot({ path: path.join(SAIDA, png) }).catch(() => {})
      saida.falhas.push({ tipo: 'timeout', gravidade: 2, loja: v.loja, cargo: v.cargo, tamanho, tela: v.rotulo, passo: `abrir /c/${slug}`, esperado: 'cardápio abre e estabiliza', mostrado: norm(String((e as Error).message).split('\n')[0]), print: png })
      saida.inventario.push({ tela: v.rotulo, loja: v.loja, cargo: v.cargo, tamanho, esperado: v.esperado, resultado: 'timeout', titulo: '', acoes: [] })
    }
  }
  await comRetentativas(v, saida, `cliente / ${slug} / ${tamanho}`, fazer, async () => { await sleep(3000) }, (m) => progresso(`[cardapio/${slug}/${tamanho}] ${m}`))
  a.prot.salvar(`cardapio-${slug}-${tamanho}`)
  await d.fechar()
  return saida
}

// ---- 8) Execução ----
const t0 = Date.now()
const browser = await chromium.launch(process.env.ROBO_CANAL ? { channel: process.env.ROBO_CANAL } : undefined)
const tamanhos = (process.env.ROBO_TAMANHO ? [process.env.ROBO_TAMANHO] : Object.keys(TAMANHOS)) as Tamanho[]
type Tarefa = { nome: string; rodar: () => Promise<Saida> }
const tarefas: Tarefa[] = []
for (const lg of alvoLojistas) for (const t of tamanhos) tarefas.push({ nome: `${lg.loja}/${lg.cargo}/${t}`, rodar: () => unidadeLojista(browser, lg, t) })
if (master && !filtro) for (const t of tamanhos) tarefas.push({ nome: `master/${t}`, rodar: () => unidadeMaster(browser, t) })
for (const slug of lojasCardapio) for (const t of tamanhos) tarefas.push({ nome: `cardapio/${slug}/${t}`, rodar: () => unidadeCardapio(browser, slug, t) })

const paralelo = Math.max(1, Number(process.env.ROBO_PARALELO ?? 1))
const resultados: Saida[] = new Array(tarefas.length)
let prox = 0
await Promise.all(Array.from({ length: paralelo }, async () => {
  while (prox < tarefas.length) {
    const i = prox++
    const t = Date.now()
    resultados[i] = await tarefas[i].rodar()
    progresso(`FIM ${tarefas[i].nome}: ${resultados[i].feitas.length} visitas, ${resultados[i].falhas.length} falhas (${Math.round((Date.now() - t) / 1000)}s)`)
  }
}))
await browser.close()

const falhas = ordenarFalhas(resultados.flatMap((r) => r.falhas))
const inventario = resultados.flatMap((r) => r.inventario)
const feitas = resultados.flatMap((r) => r.feitas)
const telas = new Set(inventario.map((i) => i.tela)).size
const md = formatarListaFalhas(falhas, { visitas: feitas.length, telas, logins: alvoLojistas.length + (master && !filtro ? 1 : 0) })
fs.writeFileSync(path.join(SAIDA, 'falhas.md'), md)
fs.writeFileSync(path.join(SAIDA, 'inventario.md'), formatarInventario(inventario))
fs.writeFileSync(path.join(SAIDA, 'inventario.json'), JSON.stringify(inventario, null, 1))
const lentidao = ordenarFalhas(resultados.flatMap((r) => r.lentidao))
fs.writeFileSync(path.join(SAIDA, 'ambiente-lento.md'), `# Erros de carga que persistiram nas 3 tentativas (fora de falhas.md: variam com a carga da máquina)\n\n${formatarListaFalhas(lentidao, { visitas: feitas.length, telas, logins: alvoLojistas.length }).split('\n').slice(2).join('\n')}`)
const retentativas = resultados.flatMap((r) => r.retentativas).sort()
// Fora da lista de falhas (que precisa ser igual entre rodadas): onde o banco local estourou o tempo e a visita foi refeita.
fs.writeFileSync(path.join(SAIDA, 'retentativas.txt'), retentativas.length ? retentativas.join('\n') + '\n' : '(nenhuma)\n')
const esperadasIds = new Set(plano.map((p) => p.id))
const faltaram = [...esperadasIds].filter((id) => !feitas.includes(id))
const sobraram = feitas.filter((id) => !esperadasIds.has(id))
const por = (g: number) => falhas.filter((f) => f.gravidade === g).length
const resumo = {
  rodada: ID_RODADA, urlBase: ORIGEM, logins: alvoLojistas.length, telasDistintas: telas, visitas: feitas.length, visitasEsperadas: plano.length, esperadasPorArea: contagem.porArea,
  faltaram: faltaram.length, retentativasPorCarga: retentativas.length, lentidaoPersistente: lentidao.length, falhas: falhas.length, g1: por(1), g2: por(2), g3: por(3), sha256FalhasMd: crypto.createHash('sha256').update(md).digest('hex'), segundos: Math.round((Date.now() - t0) / 1000),
}
fs.writeFileSync(path.join(SAIDA, 'resumo.json'), JSON.stringify(resumo, null, 1))
console.log(JSON.stringify(resumo))
if (faltaram.length || sobraram.length) console.error(`visitas fora do plano: faltaram ${faltaram.length}, sobraram ${sobraram.length}`)
process.exit(faltaram.length === 0 && sobraram.length === 0 ? 0 : 1)
