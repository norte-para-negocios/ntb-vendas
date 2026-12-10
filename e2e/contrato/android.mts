// Fluxos que SÓ o app do Android (tablet) faz, rodados pela tela no bundle da versão (ver android-servidor.mts e android-preload.mts):
//  1. gerente liga a impressão direta pelo aparelho (cadastra impressora de rede, chave da loja, "Este aparelho imprime") e manda uma página de teste: o motor do aparelho lê a fila `print_jobs`, reserva e envia por TCP;
//  2. "Mesas · Sem login" (modo Aberto): o garçom lança pedido digitando o nome e a senha (conferência no servidor);
//  3. sem internet: o pedido vai para a fila do aparelho, imprime direto na impressora de rede e sobe quando a internet volta;
//  4. login do garçom e pedido logado.
// A impressora de rede é falsa, em 127.0.0.1 (o preload recusa qualquer outro IP). Só para o gravador de contrato (e2e/contrato/gravar.sh). Passo que falhar é só avisado.
// Recusa rodar fora da cópia local e sem NTB_ANDROID=1 (sem a casca de tablet o robô não prova nada do Android).
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { chromium, type Page } from 'playwright'
// @ts-ignore .mjs do portão, reaproveitado (aparelho com impressão interceptada)
import { Dispositivo, sleep } from '../../scripts/e2e/lib/dispositivo.mjs'
import { verificarTravaLocal, protegerNavegador } from '../robo/trava.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
if (process.env.NTB_ANDROID !== '1') { console.error('ANDROID RECUSOU RODAR: falta NTB_ANDROID=1 (use gravar.sh com NODE_OPTIONS=--import=./e2e/contrato/android-preload.mts)'); process.exit(2) }
const trava = verificarTravaLocal(RAIZ)
if (!trava.ok) { console.error(`ANDROID RECUSOU RODAR: ${trava.motivo}`); process.exit(2) }
const ORIGEM = trava.origem
const logins = fs.readFileSync(path.join(RAIZ, '.local-data', 'logins.txt'), 'utf8').split('\n').map((l) => l.match(/^(\S+)\s+(\S+)\s+tipo=(\w+)\s+loja=(\S+)/)).filter(Boolean) as RegExpMatchArray[]
const loginDe = (prefixo: string) => { const m = logins.find((x) => x[1].startsWith(`${prefixo}.zz`)); if (!m) throw new Error(`sem login ${prefixo} na ZZ`); return { ident: m[1], senha: m[2] } }
const NOME_GARCOM = 'Teste garcom'

// impressora de rede falsa: guarda o que chegar
const recebidos: number[] = []
const impressora = net.createServer((s) => { const partes: Buffer[] = []; s.on('data', (d) => partes.push(d)); s.on('close', () => recebidos.push(Buffer.concat(partes).length)); s.on('error', () => {}) })
await new Promise<void>((ok) => impressora.listen(0, '127.0.0.1', () => ok()))
const PORTA = (impressora.address() as net.AddressInfo).port

const avisos: string[] = []; const ok: string[] = []
let ativa: Page | null = null
async function etapa(nome: string, f: () => Promise<void>) {
  try { await f(); ok.push(nome); console.log(`ok ${nome}`) } catch (e) {
    if (process.env.ANDROID_PRINT) await ativa?.screenshot({ path: path.join(RAIZ, '.local-data', 'contrato', `android-${nome.replace(/[^a-z0-9]+/gi, '-').slice(0, 40)}.png`) }).catch(() => {})
    const m = String((e as Error)?.message ?? e).split('\n')[0].slice(0, 200); avisos.push(`${nome}: ${m}`); console.log(`AVISO ${nome}: ${m}`)
  }
}

const browser = await chromium.launch(process.env.ROBO_CANAL ? { channel: process.env.ROBO_CANAL } : undefined)
const tablet = await new Dispositivo(browser, 'tablet-zz', { viewport: { width: 1280, height: 800 }, baseUrl: ORIGEM }).iniciar()
await tablet.ctx.addInitScript('window.__name = window.__name || ((f) => f)')
await protegerNavegador(tablet.ctx, RAIZ, 'android', ORIGEM)
const P: Page = tablet.page
P.setDefaultTimeout(20000)
ativa = P

async function fecharJanelas() { for (let i = 0; i < 4 && (await P.locator('[role=dialog]:visible').count()); i++) { await P.keyboard.press('Escape'); await sleep(500) } }
async function abrirConfiguracoes(aba: string) {
  await fecharJanelas(); await tablet.irArea('Administração')
  const main = P.locator('main')
  await main.getByText('Configurações', { exact: true }).first().click(); await sleep(900)
  await main.locator('button:not([title*="Impressão automática"]), [role=tab], a').filter({ hasText: new RegExp(`^${aba}$`) }).first().click(); await sleep(1800)
}
async function lancarNaMesa(mesa: number, produto: string, senha: string, modoAberto: boolean) {
  await fecharJanelas()
  const card = P.getByText(`Mesa ${mesa}`, { exact: true }).first()
  await card.scrollIntoViewIfNeeded().catch(() => {}); await card.click(); await sleep(1200)
  const abrir = P.getByRole('button', { name: 'Abrir Mesa Manualmente' })
  if (await abrir.isVisible().catch(() => false)) { await abrir.click(); await sleep(2500) }
  await P.getByRole('button', { name: 'Adicionar Pedido' }).click(); await sleep(900)
  await P.getByPlaceholder(/Buscar no cardápio inteiro/).fill(produto); await sleep(800)
  await P.getByText(produto, { exact: true }).first().click(); await sleep(600)
  await P.getByRole('button', { name: /Adicionar ao pedido/ }).last().click(); await sleep(700)
  await P.getByRole('button', { name: /Confirmar pedido ·/ }).first().click()
  const dlg = P.getByRole('dialog').filter({ hasText: 'Quem está lançando?' })
  if (await dlg.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
    if (modoAberto && (await dlg.getByRole('radiogroup').count())) await dlg.getByRole('radio', { name: NOME_GARCOM, exact: true }).click()
    await dlg.getByLabel('Sua senha').fill(senha)
    await dlg.getByRole('button', { name: 'Confirmar pedido' }).click()
    await dlg.waitFor({ state: 'detached', timeout: 25000 }).catch(() => {})
  }
  await sleep(2500); await fecharJanelas()
}

// ---------- 1) gerente liga a impressão direta pelo aparelho ----------
const ger = loginDe('gerente'); const gar = loginDe('garcom')
await etapa('gerente entra no tablet', () => tablet.login(ger.ident, ger.senha))
await etapa('gerente marca este aparelho como computador das Mesas (modo Aberto)', async () => {
  await abrirConfiguracoes('Impressão')
  await P.getByRole('button', { name: /Usar este computador como Mesas/ }).click(); await sleep(1500)
})
await etapa('gerente cadastra a impressora de rede (127.0.0.1)', async () => {
  await abrirConfiguracoes('Impressão')
  await P.getByRole('button', { name: /Nova impressora/ }).click(); await sleep(800)
  await P.getByPlaceholder(/Ex: Cozinha, Bar, Balcão/).fill('Cozinha do tablet')
  await P.getByRole('button', { name: /Impressora de rede \(IP\)/ }).click(); await sleep(500)
  if (await P.getByText(/digite o IP/i).count()) await P.getByText(/digite o IP/i).first().click().catch(() => {})
  await P.getByPlaceholder('Ex: 192.168.0.50').fill('127.0.0.1')
  await P.getByPlaceholder('9100').fill(String(PORTA))
  await P.getByRole('button', { name: 'Cozinha', exact: true }).click(); await sleep(400)
  await P.getByRole('button', { name: 'Salvar impressora' }).click(); await sleep(2500)
})
await etapa('gerente liga a chave da loja e "Imprimir por este aparelho"', async () => {
  await abrirConfiguracoes('Impressão')
  await P.getByRole('button', { name: 'Ligar', exact: true }).click(); await sleep(2000)
  await P.getByRole('button', { name: 'Imprimir por este aparelho' }).click(); await sleep(1500)
})
await etapa('página de teste: o motor do aparelho reserva o trabalho e manda pela rede', async () => {
  await abrirConfiguracoes('Impressão')
  await P.getByRole('button', { name: /Imprimir teste|Testar/ }).first().click()
  for (let i = 0; i < 30 && recebidos.length === 0; i++) await sleep(1000)
  if (recebidos.length === 0) throw new Error('nada chegou na impressora falsa em 30 s')
})

// ---------- 2) modo Aberto: Mesas · Sem login ----------
await etapa('sair e entrar por "Mesas" sem login (modo Aberto)', async () => {
  await fecharJanelas(); await P.getByRole('button', { name: 'Sair' }).first().click(); await sleep(1500)
  await P.getByText('Quem está entrando?').waitFor({ timeout: 20000 })
  await P.getByText('Mesas', { exact: true }).first().click(); await sleep(3000)
})
await etapa('modo Aberto: lança pedido digitando o nome e a senha (online)', () => lancarNaMesa(12, '[SEMENTE] Prato do dia', gar.senha, true))

// ---------- 3) sem internet: fila do aparelho ----------
await etapa('sem internet: lança pedido, fica na fila do aparelho e sai na impressora de rede', async () => {
  const antes = recebidos.length
  await tablet.ctx.setOffline(true); await sleep(5000)
  await lancarNaMesa(13, '[SEMENTE] Pudim', gar.senha, true) // vai para a Cozinha, que é o destino da impressora cadastrada
  for (let i = 0; i < 20 && recebidos.length === antes; i++) await sleep(1000)
  tablet.silencio = true
  if (recebidos.length === antes) throw new Error('o pedido sem internet não saiu na impressora de rede')
})
await etapa('a internet volta: a fila sobe', async () => {
  await tablet.ctx.setOffline(false); await sleep(30000); tablet.silencio = false
})

// ---------- 4) login do garçom ----------
await etapa('garçom entra com o login e lança pedido', async () => {
  await fecharJanelas(); await P.getByRole('button', { name: 'Sair' }).first().click().catch(() => {}); await sleep(1500)
  await P.getByText('Outro usuário').first().click(); await P.waitForSelector('input[autocomplete=username]', { timeout: 20000 })
  await tablet.tentarLogin(gar.ident, gar.senha)
  await P.locator('h2:visible, header h1:visible').first().waitFor({ timeout: 30000 }); await sleep(2500)
  await lancarNaMesa(14, '[SEMENTE] Pudim', gar.senha, true)
})
await etapa('garçom pede a conta da mesa 14', async () => {
  const b = P.getByRole('button', { name: /Pedir conta/ }).first()
  await P.getByText('Mesa 14', { exact: true }).first().click(); await sleep(1200)
  await b.click(); await sleep(1200)
  const c = P.getByRole('button', { name: /^(Pedir conta|Confirmar|Sim)/ }).last(); await c.click().catch(() => {}); await sleep(2500)
})

await browser.close(); impressora.close()
console.log(`\nandroid: ${ok.length} passos ok, ${avisos.length} avisos; impressora falsa recebeu ${recebidos.length} envio(s)`)
for (const a of avisos) console.log(`  - ${a}`)
