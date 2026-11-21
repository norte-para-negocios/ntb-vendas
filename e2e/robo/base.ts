// Base comum dos robôs do Vendas: portas da cópia local (fonte única) e leitura do .env.local.
import fs from 'node:fs'
import path from 'node:path'

export const PORTA_VENDAS_LOCAL = 3108
export const PORTA_API_LOCAL = 54431
export const PORTA_PG_LOCAL = 54430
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
