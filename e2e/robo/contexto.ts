// Lê da cópia local (SÓ LEITURA, SELECT) o que o plano de visitas precisa: config das lojas e permissões dos logins de teste.
// Fala só com 127.0.0.1:54430 (banco da cópia). Senha do banco vem de .local-data/env e nunca é impressa.
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'
import { PORTA_PG_LOCAL, exigirCopiaLimpa } from './base.ts'

export type LojaCtx = { id: string; slug: string; nome: string; config: any }
export type UsuarioCtx = { email: string; role: string; permissions: Record<string, any>; storeId: string }

export async function lerContexto(raiz: string, emails: string[]): Promise<{ lojas: LojaCtx[]; usuarios: UsuarioCtx[] }> {
  const env = fs.readFileSync(path.join(raiz, '.local-data', 'env'), 'utf8')
  const senha = env.match(/^POSTGRES_PASSWORD=(.*)$/m)?.[1]?.trim()
  if (!senha) throw new Error('.local-data/env sem POSTGRES_PASSWORD')
  const c = new pg.Client({ host: '127.0.0.1', port: PORTA_PG_LOCAL, user: 'supabase_admin', password: senha, database: 'ntb_vendas' })
  await c.connect()
  try {
    await c.query('set default_transaction_read_only = on')
    await exigirCopiaLimpa((sql) => c.query(sql))
    const lojas = (await c.query('select id, slug, name as nome, config from public.stores where is_active is not false order by slug')).rows as LojaCtx[]
    const usuarios = (await c.query('select email, role, permissions, store_id as "storeId" from public.store_users where email = any($1)', [emails])).rows as UsuarioCtx[]
    return { lojas, usuarios }
  } finally {
    await c.end()
  }
}
