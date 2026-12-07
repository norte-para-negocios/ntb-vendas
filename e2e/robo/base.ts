// Base comum dos robôs do Vendas: portas da cópia local (fonte única) e leitura do .env.local.
import fs from 'node:fs'
import path from 'node:path'

export const PORTA_VENDAS_LOCAL = 3108
// Pilha própria (e2e/contrato/pilha.sh): NTB_PORTA_API / NTB_PORTA_PG trocam as portas para outra cópia local, sempre em 127.0.0.1. Sem elas, as de sempre.
export const PORTA_API_LOCAL = Number(process.env.NTB_PORTA_API ?? 54431)
export const PORTA_PG_LOCAL = Number(process.env.NTB_PORTA_PG ?? 54430)
export const PORTA_ERP_LOCAL = 3107
/** Origem do Supabase (PostgREST/GoTrue/Realtime) da cópia local: a única, além do próprio Vendas, que o navegador do robô alcança. */
export const ORIGEM_API_LOCAL = `http://127.0.0.1:${PORTA_API_LOCAL}`
export const URL_VENDAS_PADRAO = `http://127.0.0.1:${PORTA_VENDAS_LOCAL}`

/** Lê um valor de um texto .env (sem aspas). Ausente = null. */
export function valorEnv(env: string, chave: string): string | null {
  const m = env.match(new RegExp(`^${chave}=(.*)$`, 'm'))
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : null
}

export function lerEnvLocal(raiz: string): string | null {
  const f = path.join(raiz, '.env.local')
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null
}

/** Marca gravada por scripts/local/limpar-segredos.sql, na mesma transação da limpeza. Sem ela a cópia pode ter segredo da produção. */
export const SQL_MARCA_COPIA_LIMPA = 'select 1 as ok from ntb_local.copia_limpa where id = 1'
export const MSG_SEM_MARCA_LIMPA = 'a cópia local não tem a marca "cópia limpa" (ntb_local.copia_limpa): a limpeza de segredos não terminou ou nunca rodou. Rode "scripts/local/local.sh resetar" antes de usar'

/** Recusa (lança) se o banco da cópia não tem a marca "cópia limpa". `consulta` roda um SELECT e devolve as linhas; erro de tabela ausente também recusa. */
export async function exigirCopiaLimpa(consulta: (sql: string) => Promise<{ rows: unknown[] }>): Promise<void> {
  let ok = false
  try { ok = (await consulta(SQL_MARCA_COPIA_LIMPA)).rows.length > 0 } catch { ok = false }
  if (!ok) throw new Error(MSG_SEM_MARCA_LIMPA)
}
