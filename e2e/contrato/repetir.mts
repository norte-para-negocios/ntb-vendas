// Repetidor mínimo do contrato: repete cada chamada gravada contra a cópia local do banco (API em 127.0.0.1:54431) e confere status e formato (e o
// conteúdo, em modo estrito). Antes de cada roteiro, restaura o banco do instantâneo (banco.sh restaurar), então a repetição parte do mesmo ponto da gravação.
// Uso: npx tsx e2e/contrato/repetir.mts contratos/vendas-1.2.121.json [--passadas=2] [--so=<rotulo>] [--sem-restaurar] [--estrito-valor] [--chaves-novas]
// Sai 0 só se TODAS as passadas deram 100% igual ao contrato E iguais entre si; 1 se algo diferiu; 2 se recusou rodar. Só 127.0.0.1; nunca toca a produção.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { comparar, resolverArgs, forma, hashValor, type Chamada } from './contrato.ts'
import { verificarTravaLocal } from '../robo/trava.ts'
import { lerEnvLocal, valorEnv, ORIGEM_API_LOCAL } from '../robo/base.ts'
import { segredosDosLogins } from './gravador.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
const recusa = (m: string): never => { console.error(`REPETIDOR RECUSOU RODAR: ${m}`); process.exit(2) }
const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=')[1]
const flag = (n: string) => process.argv.includes(`--${n}`)

const trava = verificarTravaLocal(RAIZ)
if (!trava.ok) recusa(trava.motivo)
const arquivo = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? recusa('informe o arquivo do contrato')
const contrato = JSON.parse(fs.readFileSync(path.resolve(arquivo), 'utf8'))
const ANON = valorEnv(lerEnvLocal(RAIZ) ?? '', 'NEXT_PUBLIC_SUPABASE_ANON_KEY') ?? recusa('.env.local sem NEXT_PUBLIC_SUPABASE_ANON_KEY')
const passadas = Number(arg('passadas') ?? 2)
const so = arg('so'); const estrito = flag('estrito-valor') // valor do conteúdo contra a gravação (leituras de estado variam com a concorrência da gravação: só use em contrato sem elas)
const segredos = segredosDosLogins(RAIZ)
const rev: Record<string, string> = Object.fromEntries(Object.entries(segredos).map(([v, k]) => [k, v])) // marca -> valor

function url(c: Chamada, respostas: unknown[]): string {
  const base = `${ORIGEM_API_LOCAL}/rest/v1/${c.tipo === 'rpc' ? 'rpc/' : ''}${c.nome}`
  if (!c.query?.length) return base
  const u = new URL(base)
  for (const [k, v] of c.query) u.searchParams.append(k, String(resolverArgs(v, respostas, rev)))
  return u.toString()
}

type Resultado = { corpo?: unknown; i: number; nome: string; ok: boolean; difs: string[]; status: number; forma: unknown; hash: string }
async function roteiro(r: any): Promise<Resultado[]> {
  const respostas: unknown[] = []
  const out: Resultado[] = []
  for (const c of r.chamadas as Chamada[]) {
    if (!c.repetir) { respostas[c.i] = undefined; continue }
    if (c.auth !== 'anon') { out.push({ i: c.i, nome: c.nome, ok: false, difs: [`auth ${c.auth} não repetível (só chave anon)`], status: -1, forma: null, hash: '' }); continue }
    const headers: Record<string, string> = { apikey: ANON, Authorization: `Bearer ${ANON}`, ...c.cabecalhos }
    const init: RequestInit = { method: c.metodo, headers }
    const corpo = c.tipo === 'rpc' ? resolverArgs(c.args, respostas, rev) : c.corpo !== undefined ? resolverArgs(c.corpo, respostas, rev) : undefined
    if (corpo !== undefined && c.metodo !== 'GET' && c.metodo !== 'HEAD') { headers['content-type'] ??= 'application/json'; init.body = JSON.stringify(corpo) }
    let status = 0; let resposta: unknown = null
    try {
      const resp = await fetch(url(c, respostas), init); status = resp.status
      const t = await resp.text(); try { resposta = t ? JSON.parse(t) : null } catch { resposta = t.length > 200 ? '<texto>' : t }
    } catch (e) { resposta = { code: 'rede', message: String(e) } }
    respostas[c.i] = resposta
    const difs = comparar(c, { status, resposta }, { estrito, chavesNovas: flag('chaves-novas') })
    out.push({ corpo: resposta, i: c.i, nome: `${c.tipo}:${c.nome}`, ok: difs.length === 0, difs, status, forma: forma(resposta), hash: hashValor(resposta) })
  }
  return out
}

const todas: Record<string, Resultado[]>[] = []
let falhas = 0
for (let p = 1; p <= passadas; p++) {
  const desta: Record<string, Resultado[]> = {}
  for (const r of contrato.roteiros) {
    if (so && r.rotulo !== so) continue
    if (!flag('sem-restaurar')) execFileSync(path.join(import.meta.dirname, 'banco.sh'), ['restaurar'], { stdio: 'pipe' })
    const res = await roteiro(r)
    desta[r.rotulo] = res
    const ruins = res.filter((x) => !x.ok)
    falhas += ruins.length
    console.log(`passada ${p} | ${r.rotulo}: ${res.length - ruins.length}/${res.length} iguais ao contrato`)
    for (const x of ruins.slice(0, 25)) console.log(`   #${x.i} ${x.nome}: ${x.difs.join('; ').slice(0, 300)}${flag('detalhe') ? `\n      veio: ${JSON.stringify(x.corpo).slice(0, 400)}` : ''}`)
    if (ruins.length > 25) console.log(`   ... e mais ${ruins.length - 25}`)
  }
  todas.push(desta)
}
// Passadas iguais entre si (status, forma e conteúdo normalizado de cada chamada).
let entre = 0
for (let p = 1; p < todas.length; p++) for (const rot of Object.keys(todas[0])) {
  const a = todas[0][rot]; const b = todas[p][rot]
  for (let k = 0; k < a.length; k++) if (a[k].status !== b[k]?.status || a[k].hash !== b[k]?.hash || JSON.stringify(a[k].forma) !== JSON.stringify(b[k]?.forma)) { entre++; if (entre <= 10) console.log(`   passada 1 x ${p + 1} | ${rot} #${a[k].i} ${a[k].nome}: resposta diferente entre as passadas${flag('detalhe') ? `\n      1: ${JSON.stringify(a[k].corpo).slice(0, 300)}\n      2: ${JSON.stringify(b[k]?.corpo).slice(0, 300)}` : ''}`) }
}
console.log(falhas === 0 && entre === 0 ? `PASSOU: ${passadas} passadas, 100% iguais ao contrato e entre si.` : `FALHOU: ${falhas} chamada(s) diferem do contrato, ${entre} diferem entre passadas.`)
process.exit(falhas === 0 && entre === 0 ? 0 : 1)
