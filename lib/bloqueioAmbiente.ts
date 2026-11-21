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

export const fiscalBloqueado = (env: Env = process.env) => env.NTB_FISCAL_BLOQUEADO === '1'
export const omieBloqueado = (env: Env = process.env) => env.NTB_OMIE_BLOQUEADO === '1'
export const copiaLocalAtiva = (env: Env = process.env) => fiscalBloqueado(env) || omieBloqueado(env)

/** Mensagem de erro se o fiscal está bloqueado (a operação NÃO deve ser enviada); null em produção. */
export function mensagemBloqueioFiscal(env: Env, operacao: string): string | null {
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
  if (u.protocol === 'http:' && HOSTS_LOCAIS.has(u.hostname) && PORTAS_PERMITIDAS.has(porta)) return null
  return `Saída bloqueada na cópia local: ${u.protocol}//${u.host} não é a cópia do ERP (http://127.0.0.1:${PORTA_ERP_LOCAL}) nem o próprio Vendas/API local. Nada foi enviado.`
}

/** Para os pontos que já têm a URL do ERP na mão (ntb_estoque_url): lança se a cópia local aponta para fora. */
export function exigirUrlErpPermitida(env: Env, url: string): void {
  const m = mensagemBloqueioDestino(env, url)
  if (m) throw new Error(m)
}

type FetchFn = typeof fetch
let guardaInstalada = false

/** Envolve fetch e https.request do processo: com trava ligada, qualquer destino fora do Mac é recusado (e anotado no log). */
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
  const httpsMod = (await import('node:https')) as unknown as { default: { request: unknown } }
  const modulo = (await import('node:module')) as unknown as { default: { syncBuiltinESMExports: () => void } }
  httpsMod.default.request = (...args: unknown[]) => {
    const a = args[0] as unknown
    const host = typeof a === 'string' ? a : a instanceof URL ? a.host : (a as { hostname?: string; host?: string })?.hostname ?? (a as { host?: string })?.host ?? '?'
    const m = `Saída https bloqueada na cópia local: ${host} (a cópia só fala com 127.0.0.1). Nada foi enviado.`
    console.error(`[guarda-saida] ${m}`)
    throw new Error(m)
  }
  modulo.default.syncBuiltinESMExports()
}
