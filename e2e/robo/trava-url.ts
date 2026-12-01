// Trava do robô do Vendas: só roda contra a cópia local. Funções puras, sem rede.
import { PORTA_VENDAS_LOCAL, PORTA_API_LOCAL, PORTA_ERP_LOCAL, valorEnv } from './base.ts'
export { PORTA_VENDAS_LOCAL, PORTA_API_LOCAL, PORTA_ERP_LOCAL, valorEnv }
const HOSTS_LOCAIS = new Set(['localhost', '127.0.0.1'])

export type Veredito = { ok: true; origem: string } | { ok: false; motivo: string }

/** Aceita só http://localhost|127.0.0.1:3108. Qualquer outra coisa é recusada (produção incluída). */
export function validarUrlBase(url: string): Veredito {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return { ok: false, motivo: `"${url}" não é uma URL válida; o robô só roda em endereço local` }
  }
  if (u.protocol !== 'http:') return { ok: false, motivo: `protocolo ${u.protocol} recusado: a cópia local é http://` }
  if (u.username || u.password) return { ok: false, motivo: 'URL com usuário/senha recusada' }
  if (!HOSTS_LOCAIS.has(u.hostname)) return { ok: false, motivo: `host "${u.hostname}" não é local (só localhost ou 127.0.0.1)` }
  if (u.port !== String(PORTA_VENDAS_LOCAL)) return { ok: false, motivo: `porta "${u.port || '(padrão)'}" não é a do Vendas local (${PORTA_VENDAS_LOCAL})` }
  return { ok: true, origem: u.origin }
}

/** Confere o .env.local do Vendas: Supabase na porta local E as duas travas (SEFAZ e Omie) ligadas. */
export function validarAmbienteLocal(envLocal: string): Veredito {
  const sb = valorEnv(envLocal, 'NEXT_PUBLIC_SUPABASE_URL')
  if (sb !== `http://127.0.0.1:${PORTA_API_LOCAL}`) return { ok: false, motivo: `NEXT_PUBLIC_SUPABASE_URL (${sb ?? 'ausente'}) não é o stack local http://127.0.0.1:${PORTA_API_LOCAL}` }
  if (valorEnv(envLocal, 'NTB_FISCAL_BLOQUEADO') !== '1') return { ok: false, motivo: 'NTB_FISCAL_BLOQUEADO=1 ausente no .env.local: o robô não roda sem a trava da SEFAZ' }
  if (valorEnv(envLocal, 'NTB_OMIE_BLOQUEADO') !== '1') return { ok: false, motivo: 'NTB_OMIE_BLOQUEADO=1 ausente no .env.local: o robô não roda sem a trava do Omie' }
  return { ok: true, origem: sb }
}

const VARS_SOBREPOSTAS = ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_DB_URL', 'NTB_FRIO_API_URL']

/**
 * Variável exportada no shell vence o .env.local no Next. Se existir e for diferente do que o .env.local diz (ou, nas travas,
 * diferente de 1), a cópia pode estar apontando para outro lugar: recusa. ANTHROPIC_API_KEY presente também é recusada.
 */
export function validarAmbienteShell(env: Record<string, string | undefined>, envLocal: string): Veredito {
  for (const k of VARS_SOBREPOSTAS) {
    const sh = env[k]
    if (sh === undefined || sh === '') continue
    if (sh !== valorEnv(envLocal, k)) return { ok: false, motivo: `${k} exportada no shell difere do .env.local e sobrepõe o arquivo (desfaça com "unset ${k}" e reinicie o Vendas da porta ${PORTA_VENDAS_LOCAL})` }
  }
  for (const k of ['NTB_FISCAL_BLOQUEADO', 'NTB_OMIE_BLOQUEADO']) {
    if (env[k] !== undefined && env[k] !== '1') return { ok: false, motivo: `${k}="${env[k]}" exportada no shell (precisa ser 1): a trava estaria desligada` }
  }
  if (env.ANTHROPIC_API_KEY) return { ok: false, motivo: 'ANTHROPIC_API_KEY presente no ambiente: o robô não roda com chave de IA exportada (faça "unset ANTHROPIC_API_KEY")' }
  return { ok: true, origem: 'shell' }
}

// ---- Bloqueio de rede no navegador ----
export type Rota = { request: () => { url: () => string }; continue: () => unknown; abort: (motivo?: string) => unknown }
export type ContextoNavegador = { route: (padrao: string, h: (rota: Rota) => unknown) => Promise<unknown> | unknown }

/** Origem do navegador permitida: o Vendas local e a API local. data:/blob: não saem da máquina. */
export function origemPermitida(url: string, origemApp: string, origemApi: string): boolean {
  let u: URL
  try { u = new URL(url) } catch { return false }
  if (u.protocol === 'data:' || u.protocol === 'blob:') return true
  return u.origin === origemApp || u.origin === origemApi
}

/**
 * Aborta no navegador toda requisição a outro host e guarda a lista (origem + quantas vezes). `lista()` devolve as bloqueadas,
 * para salvar em .local-data/robo/<rodada>/externos-bloqueados.txt.
 */
export async function instalarBloqueioRede(ctx: ContextoNavegador, origemApp: string, origemApi: string): Promise<{ lista: () => string[]; total: () => number }> {
  const contagem = new Map<string, number>()
  await ctx.route('**/*', (rota) => {
    const url = rota.request().url()
    if (origemPermitida(url, origemApp, origemApi)) return rota.continue()
    let origem = url
    try { origem = new URL(url).origin } catch { /* mantém a url crua */ }
    contagem.set(origem, (contagem.get(origem) ?? 0) + 1)
    return rota.abort('blockedbyclient')
  })
  return {
    lista: () => [...contagem.entries()].sort().map(([o, n]) => `${o} x${n}`),
    total: () => [...contagem.values()].reduce((a, b) => a + b, 0),
  }
}
