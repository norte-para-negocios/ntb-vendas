// Confere (sem imprimir senha) que cada login de .local-data/logins.txt entra de verdade, pelas mesmas RPCs que o app usa.
// Também confere que uma senha errada é recusada. Só fala com 127.0.0.1:54431.
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@supabase/supabase-js'

const raiz = path.resolve(import.meta.dirname, '..', '..')
const env = Object.fromEntries(fs.readFileSync(path.join(raiz, '.env.local'), 'utf8').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
if (env.NEXT_PUBLIC_SUPABASE_URL !== 'http://127.0.0.1:54431') { console.error('RECUSADO: .env.local não aponta para a cópia local.'); process.exit(2) }
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
const { data: lojas } = await sb.from('stores').select('id,slug')
const idDe = Object.fromEntries(lojas.map((l) => [l.slug, l.id]))
let ruins = 0
for (const l of fs.readFileSync(path.join(raiz, '.local-data/logins.txt'), 'utf8').split('\n')) {
  const m = l.match(/^(\S+)\s+(\S+)\s+tipo=(\w+)\s+loja=(\S+)\s+cargo=(\w+)/)
  if (!m) continue
  const [, login, senha, tipo, slug, cargo] = m
  const chama = (s) => tipo === 'loja' ? sb.rpc('authenticate_store_user_secure', { p_email: login, p_password: s, p_store_id: idDe[slug] })
    : tipo === 'admin' ? sb.rpc('authenticate_admin_secure', { p_username: login, p_password: s })
    : sb.rpc('authenticate_universal_user_secure', { p_email: login, p_password: s })
  const ok = (await chama(senha)).data?.success === true
  const errada = (await chama(senha + 'x')).data?.success === true
  if (!ok || errada) ruins++
  console.log(`${ok && !errada ? 'ok    ' : 'FALHOU'} ${tipo.padEnd(9)} ${slug.padEnd(32)} ${cargo.padEnd(9)} senha certa entra=${ok} senha errada entra=${errada}`)
}
process.exit(ruins ? 1 : 0)
