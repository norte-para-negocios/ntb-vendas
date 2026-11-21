// Travas de ambiente da cópia local de teste (ticket 14 da Plataforma Norte). SÓ ADITIVO: sem as variáveis (produção)
// todas as funções devolvem null e nada muda.
//   NTB_FISCAL_BLOQUEADO=1  nenhuma chamada à SEFAZ (autorizar, consultar, cancelar, inutilizar, retransmitir, kit de contingência)
//   NTB_OMIE_BLOQUEADO=1    nenhuma chamada ao Omie (direto, ou pelo envio de notas) -- mesmo nome da trava do ERP
// Com qualquer uma ligada, `instalarGuardaSaida` (instrumentation.ts) recusa TODA requisição de saída que não vá para o
// Mac: só o próprio Vendas (3108), a API local (54431) e a cópia do ERP (127.0.0.1:3107) passam.
export type Env = Record<string, string | undefined>

export const MENSAGEM_FISCAL_BLOQUEADO = 'emissão fiscal bloqueada neste ambiente'

export const PORTA_ERP_LOCAL = 3107
export const PORTA_VENDAS_LOCAL = 3108
export const PORTA_API_LOCAL = 54431
// Simulador local de SEFAZ (ticket 21, e2e/robo/sefaz-simulada.ts). Só 127.0.0.1, nunca sai do Mac.
export const PORTA_SEFAZ_SIMULADA = 3109
export const URL_SEFAZ_SIMULADA = `http://127.0.0.1:${PORTA_SEFAZ_SIMULADA}`

export const fiscalBloqueado = (env: Env = process.env) => env.NTB_FISCAL_BLOQUEADO === '1'
export const omieBloqueado = (env: Env = process.env) => env.NTB_OMIE_BLOQUEADO === '1'
export const copiaLocalAtiva = (env: Env = process.env) => fiscalBloqueado(env) || omieBloqueado(env)

/**
 * Simulador de SEFAZ ligado? SÓ atrás da trava do ticket 14: exige as DUAS travas em 1 e `NTB_SEFAZ_SIMULADO` IGUAL a
 * http://127.0.0.1:3109 (qualquer outro valor, vazio ou ausente = desligado). Em produção (sem travas) é sempre false.
 * Ligado, as chamadas à SEFAZ (autorizar, consultar, cancelar) vão para o simulador local em vez de serem bloqueadas.
 */
export const sefazSimulada = (env: Env = process.env) =>
  fiscalBloqueado(env) && omieBloqueado(env) && env.NTB_SEFAZ_SIMULADO === URL_SEFAZ_SIMULADA

/**
 * Mensagem de erro se o fiscal está bloqueado (a operação NÃO deve ser enviada); null em produção.
 * Com o simulador de SEFAZ ligado (sefazSimulada) também devolve null: a chamada segue, mas para o simulador local (lib/fiscal/sefazSimulada.ts).
 */
export function mensagemBloqueioFiscal(env: Env, operacao: string): string | null {
  if (!fiscalBloqueado(env)) return null
  if (sefazSimulada(env)) return null
  return mensagemBloqueioFiscalEstrito(env, operacao)
}

/** Igual a mensagemBloqueioFiscal, mas NUNCA é liberada pelo simulador (kit de contingência entrega certificado e CSC; inutilização não é simulada). */
export function mensagemBloqueioFiscalEstrito(env: Env, operacao: string): string | null {
  if (!fiscalBloqueado(env)) return null
  return `${MENSAGEM_FISCAL_BLOQUEADO} (NTB_FISCAL_BLOQUEADO=1): ${operacao} — nada foi enviado à SEFAZ.`
}

/** Mensagem de erro se o Omie está bloqueado; null em produção. */
export function mensagemBloqueioOmie(env: Env, call: string): string | null {
  if (!omieBloqueado(env)) return null
  return `Omie bloqueado neste ambiente (NTB_OMIE_BLOQUEADO=1): a chamada ${call} não foi enviada.`
}

const HOSTS_LOCAIS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const PORTAS_PERMITIDAS = new Set([PORTA_ERP_LOCAL, PORTA_VENDAS_LOCAL, PORTA_API_LOCAL])

/**
 * Destino de saída permitido na cópia local? null = pode; texto = recusado.
 * O ERP só pode ser http://127.0.0.1:3107 (a cópia do ERP): erp.norteparanegocios.com.br e o IP do Contabo caem aqui.
 * Sem trava ligada (produção) devolve sempre null.
 */
export function mensagemBloqueioDestino(env: Env, url: string): string | null {
  if (!copiaLocalAtiva(env)) return null
  let u: URL
  try { u = new URL(url) } catch { return `Destino "${url}" inválido: na cópia local só se fala com 127.0.0.1.` }
  const porta = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80
  if (u.protocol === 'http:' && HOSTS_LOCAIS.has(u.hostname) && (PORTAS_PERMITIDAS.has(porta) || (porta === PORTA_SEFAZ_SIMULADA && sefazSimulada(env)))) return null
  return `Saída bloqueada na cópia local: ${u.protocol}//${u.host} não é a cópia do ERP (http://127.0.0.1:${PORTA_ERP_LOCAL}) nem o próprio Vendas/API local. Nada foi enviado.`
}

/** Para os pontos que já têm a URL do ERP na mão (ntb_estoque_url): lança se a cópia local aponta para fora. */
export function exigirUrlErpPermitida(env: Env, url: string): void {
  const m = mensagemBloqueioDestino(env, url)
  if (m) throw new Error(m)
}

type FetchFn = typeof fetch
let guardaInstalada = false

type ModuloHttp = { request: unknown; get: unknown }
type FnQualquer = (...args: unknown[]) => unknown

/**
 * URL de destino de uma chamada http(s).request/get (aceita string, URL ou opções; opções, no 1º ou no 2º argumento,
 * sobrepõem partes da URL como no Node). null = socket unix (não sai do Mac). String que não é URL volta como veio (será recusada).
 */
export function destinoDeChamadaHttp(args: unknown[], protocoloPadrao: 'http:' | 'https:'): string | null {
  let protocolo: string = protocoloPadrao
  let host = 'localhost'
  let porta: string | number | undefined
  const aplicaOpcoes = (o: Record<string, unknown>): boolean => {
    if (typeof o.socketPath === 'string' && o.socketPath) return false
    if (typeof o.protocol === 'string') protocolo = o.protocol
    const h = (o.hostname ?? o.host) as string | undefined
    if (typeof h === 'string' && h) host = h.includes(':') && !h.startsWith('[') ? `[${h}]` : h
    const p = o.port ?? o.defaultPort
    if (typeof p === 'string' || typeof p === 'number') porta = p
    return true
  }
  const a0 = args[0]
  if (typeof a0 === 'string') {
    try { const u = new URL(a0); protocolo = u.protocol; host = u.hostname; porta = u.port || undefined } catch { return a0 }
  } else if (a0 instanceof URL) {
    protocolo = a0.protocol; host = a0.hostname; porta = a0.port || undefined
  } else if (a0 && typeof a0 === 'object') {
    if (!aplicaOpcoes(a0 as Record<string, unknown>)) return null
  }
  const a1 = args[1]
  if ((typeof a0 === 'string' || a0 instanceof URL) && a1 && typeof a1 === 'object' && !aplicaOpcoes(a1 as Record<string, unknown>)) return null
  return `${protocolo}//${host}${porta ? `:${porta}` : ''}/`
}

/**
 * Envolve http.request/http.get (só passam as chamadas que mensagemBloqueioDestino libera) e https.request/https.get
 * (recusadas sempre: a cópia local só fala http com 127.0.0.1). Cada função é envolvida uma vez e chama a original, sem bloqueio duplicado.
 */
export function envolverHttp(http: ModuloHttp, https: ModuloHttp, env: Env): void {
  const recusar = (m: string): never => { console.error(`[guarda-saida] ${m}`); throw new Error(m) }
  for (const nome of ['request', 'get'] as const) {
    const orig = http[nome] as FnQualquer
    http[nome] = function (this: unknown, ...args: unknown[]) {
      const dest = destinoDeChamadaHttp(args, 'http:')
      const m = dest === null ? null : mensagemBloqueioDestino(env, dest)
      if (m) recusar(m)
      return orig.apply(this, args)
    }
    https[nome] = (...args: unknown[]) => {
      const dest = destinoDeChamadaHttp(args, 'https:')
      const host = dest === null ? 'socket' : (() => { try { return new URL(dest).host } catch { return dest } })()
      return recusar(`Saída https bloqueada na cópia local: ${host} (a cópia só fala com 127.0.0.1). Nada foi enviado.`)
    }
  }
}

/** Envolve fetch, http.request/get e https.request/get do processo: com trava ligada, qualquer destino fora do Mac é recusado (e anotado no log). */
export async function instalarGuardaSaida(env: Env = process.env): Promise<void> {
  if (!copiaLocalAtiva(env) || guardaInstalada) return
  guardaInstalada = true
  const original: FetchFn = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url
    const m = mensagemBloqueioDestino(env, url)
    if (m) { console.error(`[guarda-saida] ${m}`); throw new Error(m) }
    return original(input, init)
  }) as FetchFn
  const httpMod = (await import('node:http')) as unknown as { default: ModuloHttp }
  const httpsMod = (await import('node:https')) as unknown as { default: ModuloHttp }
  const modulo = (await import('node:module')) as unknown as { default: { syncBuiltinESMExports: () => void } }
  envolverHttp(httpMod.default, httpsMod.default, env)
  modulo.default.syncBuiltinESMExports()
}
