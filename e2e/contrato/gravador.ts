// Gravador de contrato: escuta TODA chamada que o navegador do app faz ao servidor (API do banco e rotas /api) e monta o roteiro mascarado.
// Liga-se a um contexto do Playwright, então pega as chamadas reais, inclusive as de nome montado na hora. Só anota; nunca altera nem bloqueia.
// Ligação nos robôs: scripts/e2e/lib/dispositivo.mjs chama `gravadorDoProcesso()` quando NTB_GRAVAR_CONTRATO=<arquivo.json> está no ambiente.
import fs from 'node:fs'
import path from 'node:path'
import { construirRoteiro, forma, hashValor, type Captura } from './contrato.ts'

const ORIGENS_PERMITIDAS = [`http://127.0.0.1:${process.env.NTB_PORTA_API ?? 54431}`, 'http://127.0.0.1:3108', 'http://localhost:3108']
const CABECALHOS_GRAVADOS = ['x-ntb-dispositivo', 'prefer', 'accept', 'accept-profile', 'content-profile', 'range', 'content-type']
const LIMITE_CORPO = 300_000

function papelDoJwt(auth: string | undefined): string {
  const jwt = auth?.replace(/^Bearer\s+/i, '')
  if (!jwt) return 'nenhuma'
  try {
    const role = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).role
    return role === 'anon' ? 'anon' : `jwt:${role ?? '?'}`
  } catch { return 'jwt:?' }
}

export class Gravador {
  caps: Captura[] = []
  private seq = 0
  constructor(private segredos: Record<string, string>, private origens = ORIGENS_PERMITIDAS) {}

  anexar(ctx: { on: (ev: string, f: (x: any) => void) => unknown }, disp = '') {
    const nasceu = new WeakMap<object, number>()
    const interessa = (url: string) => { try { return this.origens.includes(new URL(url).origin) && /^\/(rest|api)\//.test(new URL(url).pathname) } catch { return false } }
    ctx.on('request', (r: any) => { if (interessa(r.url())) nasceu.set(r, ++this.seq) })
    ctx.on('response', async (resp: any) => {
      const r = resp.request(); const seq = nasceu.get(r)
      if (!seq) return
      let texto = ''
      try { texto = await resp.text() } catch { /* redirecionamento ou conexão cortada: sem corpo */ }
      let parsed: unknown = null
      if (texto) { try { parsed = JSON.parse(texto) } catch { parsed = texto.length > 200 ? '<texto>' : texto } }
      this.guardar(r, seq, resp.status(), parsed, texto.length, disp)
    })
    ctx.on('requestfailed', (r: any) => {
      const seq = nasceu.get(r); if (!seq) return
      const f = r.failure()?.errorText ?? 'falhou'
      if (/ERR_ABORTED/.test(f)) return // troca de página cortou a busca: não é chamada do app
      this.guardar(r, seq, 0, null, 0, disp, f)
    })
  }

  private guardar(r: any, seq: number, status: number, resposta: unknown, tam: number, disp: string, falhou?: string) {
    const h = r.headers() as Record<string, string>
    let corpo: unknown = null
    const pd = r.postData?.() as string | null | undefined
    if (pd) { try { corpo = JSON.parse(pd) } catch { corpo = '<corpo não JSON>' } }
    const cab = Object.fromEntries(CABECALHOS_GRAVADOS.filter((k) => h[k]).map((k) => [k, h[k]]))
    const grande = tam > LIMITE_CORPO
    this.caps.push({
      seq, metodo: r.method(), url: r.url(), corpo, auth: papelDoJwt(h.authorization ?? h.apikey), status, cabecalhos: cab, disp,
      ...(falhou ? { falhou } : {}),
      resposta: grande ? null : resposta, ...(grande ? { formaPre: forma(resposta), hashPre: hashValor(resposta) } : {}),
    })
  }

  roteiro() { return construirRoteiro(this.caps, { segredos: this.segredos }) }
}

/** Segredos conhecidos da cópia local (logins de teste): viram marcas {$segredo:"senha:ident"} no contrato. Só lê o arquivo local, nunca imprime. */
export function segredosDosLogins(raiz: string): Record<string, string> {
  const out: Record<string, string> = {}
  const f = path.join(raiz, '.local-data', 'logins.txt')
  if (!fs.existsSync(f)) return out
  for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
    const m = l.match(/^(\S+)\s+(\S+)\s+tipo=/)
    if (!m || l.startsWith('#')) continue
    const ident = m[1].replace(/@.*/, '')
    out[m[1]] = `login:${ident}`
    out[m[2]] = `senha:${ident}`
  }
  return out
}

let doProcesso: Gravador | null = null
/** Gravador único do processo. Grava o roteiro (mascarado) em NTB_GRAVAR_CONTRATO ao sair. */
export function gravadorDoProcesso(): Gravador | null {
  const saida = process.env.NTB_GRAVAR_CONTRATO
  if (!saida) return null
  if (doProcesso) return doProcesso
  const raiz = path.resolve(import.meta.dirname, '..', '..')
  doProcesso = new Gravador(segredosDosLogins(raiz))
  const g = doProcesso
  process.on('exit', () => {
    fs.mkdirSync(path.dirname(saida), { recursive: true })
    fs.writeFileSync(saida, JSON.stringify({ rotulo: process.env.NTB_GRAVAR_ROTULO ?? path.basename(saida, '.json'), ...g.roteiro() }))
  })
  return g
}
