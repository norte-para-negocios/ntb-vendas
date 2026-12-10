// Fluxos da operação que os robôs de conta e de caixa não passam: venda no BALCÃO (receber com cortesia, com PIX e depois), enviar à cozinha e entregar,
// ESGOTAR produto (Cardápio) e o cliente pelo QR/link (abrir mesa, pedir). Fica de fora: entregar balcão (botão só liga com item pronto na Produção) e pedir a conta pelo QR. Roda pela tela, no Vendas da versão no ar em 127.0.0.1:3108,
// só para o gravador de contrato ver as chamadas (rodar por e2e/contrato/gravar.sh). Não confere conta nem tela: cada passo que falhar é só avisado.
// Recusa rodar fora da cópia local (mesma trava dos robôs). Saída 0 mesmo com passo avisado; 2 se recusou.
import fs from 'node:fs'
import path from 'node:path'
import { chromium, type Page } from 'playwright'
// @ts-ignore .mjs do portão, reaproveitado (aparelho com impressão interceptada)
import { Dispositivo, sleep } from '../../scripts/e2e/lib/dispositivo.mjs'
import { verificarTravaLocal, protegerNavegador } from '../robo/trava.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
const trava = verificarTravaLocal(RAIZ)
if (!trava.ok) { console.error(`EXTRAS RECUSOU RODAR: ${trava.motivo}`); process.exit(2) }
const ORIGEM = trava.origem
const SLUG_ZZ = 'zz-norte-erp-lab-nao-e-cliente'
const logins = fs.readFileSync(path.join(RAIZ, '.local-data', 'logins.txt'), 'utf8').split('\n').map((l) => l.match(/^(\S+)\s+(\S+)\s+tipo=(\w+)\s+loja=(\S+)/)).filter(Boolean) as RegExpMatchArray[]
const loginDe = (prefixo: string) => { const m = logins.find((x) => x[1].startsWith(`${prefixo}.zz`)); if (!m) throw new Error(`sem login ${prefixo} na ZZ`); return { ident: m[1], senha: m[2] } }

const avisos: string[] = []
const ok: string[] = []
let paginaAtiva: Page | null = null
async function etapa(nome: string, f: () => Promise<void>) {
  try { await f(); ok.push(nome); console.log(`ok ${nome}`) } catch (e) {
    if (process.env.EXTRAS_PRINT) await paginaAtiva?.screenshot({ path: path.join(RAIZ, '.local-data', 'contrato', `extras-${nome.replace(/[^a-z0-9]+/gi, '-').slice(0, 40)}.png`) }).catch(() => {})
    const m = String((e as Error)?.message ?? e).split('\n')[0].slice(0, 160); avisos.push(`${nome}: ${m}`); console.log(`AVISO ${nome}: ${m}`) }
}

const browser = await chromium.launch(process.env.ROBO_CANAL ? { channel: process.env.ROBO_CANAL } : undefined)
async function aparelho(nome: string, viewport = { width: 1366, height: 768 }) {
  const d = await new Dispositivo(browser, nome, { viewport, baseUrl: ORIGEM }).iniciar()
  await d.ctx.addInitScript('window.__name = window.__name || ((f) => f)')
  await protegerNavegador(d.ctx, RAIZ, 'extras', ORIGEM)
  d.page.setDefaultTimeout(20000)
  return d
}

// ---------- gerente na ZZ: caixa, balcão, esgotar ----------
const lg = loginDe('gerente')
const ger = await aparelho(lg.ident)
const P: Page = ger.page
paginaAtiva = P
await etapa('gerente entra', () => ger.login(lg.ident, lg.senha))
await etapa('gerente abre o caixa (fundo 50)', async () => {
  await ger.irArea('Caixa'); await sleep(1500)
  await P.getByPlaceholder('0.00').fill('50')
  await P.getByRole('button', { name: /Abrir Caixa/ }).click(); await sleep(2500)
})

async function novaVendaBalcao() {
  await ger.irArea('Balcão'); await sleep(1200)
  await P.getByRole('button', { name: 'Nova venda' }).click(); await sleep(1200)
  await P.getByText('[SEMENTE] Pratos').first().click(); await sleep(800)
  await P.locator('[role=button]').filter({ hasText: 'Caso simples' }).first().click(); await sleep(800)
  await P.getByRole('button', { name: /Adicionar à venda/ }).click(); await sleep(800)
  await P.getByRole('button', { name: /Enviar pedido/ }).click(); await sleep(2500)
}
async function receberAgora(forma: string) {
  await P.getByRole('button', { name: 'Receber agora' }).click(); await sleep(1500)
  const modal = P.getByRole('dialog').filter({ hasText: 'Receber pagamento' }).last()
  await modal.getByRole('button', { name: forma, exact: true }).click()
  await modal.locator('input[type=number]').last().fill('42.00')
  await modal.getByRole('button', { name: 'Lançar pagamento' }).click(); await sleep(800)
  await modal.getByRole('button', { name: 'Receber pagamento' }).click(); await sleep(3000)
  await P.keyboard.press('Escape'); await sleep(500)
}
await etapa('balcão: venda paga como cortesia', async () => { await novaVendaBalcao(); await receberAgora('Cortesia') })
await etapa('balcão: venda paga no PIX', async () => { await novaVendaBalcao(); await receberAgora('PIX') })
await etapa('balcão: venda para receber depois', async () => { await novaVendaBalcao(); await P.getByRole('button', { name: 'Receber depois' }).click(); await sleep(1500) })
await etapa('balcão: enviar à cozinha o pedido aguardando', async () => { await ger.irArea('Balcão'); await sleep(1200); await P.getByRole('button', { name: 'Enviar p/ Cozinha' }).first().click(); await sleep(2500) })
await etapa('esgotar produto e voltar ao cardápio', async () => {
  await ger.irArea('Cardápio'); await sleep(1500)
  await P.getByRole('button', { name: /^\[SEMENTE\] Pratos/ }).click(); await sleep(1200)
  await P.getByText('Caso simples').first().locator('xpath=..').getByRole('button').first().click(); await sleep(1500)
  const sw = P.getByRole('switch', { name: 'Produto esgotado' })
  await sw.click(); await sleep(2000)
  await sw.click(); await sleep(2000)
})

// ---------- cliente pelo QR/link ----------
const cli = await aparelho('cliente-qr', { width: 390, height: 844 })
const C: Page = cli.page
paginaAtiva = C
await etapa('cliente abre o link do cardápio', async () => { await cli.ir(`/c/${SLUG_ZZ}`); await sleep(3000) })
await etapa('cliente abre a mesa 11 e pede', async () => {
  await C.getByRole('button', { name: /Entrar na mesa/ }).click(); await sleep(1200)
  await C.getByPlaceholder('Como podemos te chamar?').fill('Cliente Teste')
  await C.locator('select:visible').selectOption({ label: 'Mesa 11 (Livre)' }); await sleep(800)
  await C.getByRole('button', { name: 'Abrir Mesa' }).click(); await sleep(3000)
  await C.getByRole('button', { name: 'Adicionar Água sem Gás', exact: true }).click(); await sleep(1200)
  await C.getByRole('button', { name: 'Ver Comanda' }).click(); await sleep(1200)
  await C.getByRole('button', { name: 'Confirmar Pedido' }).click(); await sleep(3500)
})
await etapa('cliente abre a conta da mesa', async () => { await C.getByRole('button', { name: 'Conta', exact: true }).click(); await sleep(1500) })

await browser.close()
console.log(`\nextras: ${ok.length} passos ok, ${avisos.length} avisos`)
for (const a of avisos) console.log(`  - ${a}`)
