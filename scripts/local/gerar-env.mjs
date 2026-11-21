// Gera (uma vez) os segredos da cópia local em .local-data/env e o .env.local do Vendas. Tudo fica fora do git.
// Idempotente: se .local-data/env já existe, só reescreve o .env.local a partir dele.
// ATENÇÃO: sem .env.local o Vendas cai no fallback fixo de lib/supabaseClient.ts, que é o banco de PRODUÇÃO.
// Por isso o `dev` do local.sh se recusa a subir se este arquivo não apontar para 127.0.0.1.
import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'

const raiz = path.resolve(import.meta.dirname, '..', '..')
const dados = path.join(raiz, '.local-data')
const arq = path.join(dados, 'env')
fs.mkdirSync(dados, { recursive: true })

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const jwt = (payload, secret) => {
  const d = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}`
  return `${d}.${crypto.createHmac('sha256', secret).update(d).digest('base64url')}`
}
const lerEnv = (f) => Object.fromEntries(fs.readFileSync(f, 'utf8').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))

let e
if (fs.existsSync(arq)) e = lerEnv(arq)
else {
  const rnd = (n = 24) => crypto.randomBytes(n).toString('hex')
  const JWT_SECRET = rnd(32)
  const exp = Math.floor(Date.now() / 1000) + 10 * 365 * 86400
  e = {
    POSTGRES_PASSWORD: rnd(),
    JWT_SECRET,
    ANON_KEY: jwt({ role: 'anon', iss: 'supabase', exp }, JWT_SECRET),
    SERVICE_ROLE_KEY: jwt({ role: 'service_role', iss: 'supabase', exp }, JWT_SECRET),
    SECRET_KEY_BASE: rnd(32),
    CROSS_SYSTEM_BOOTSTRAP_KEY: rnd(),
  }
  fs.writeFileSync(arq, Object.entries(e).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 })
}

const envLocal = `# GERADO por scripts/local/gerar-env.mjs -- cópia local de teste. Fora do git (.env*).
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54431
NEXT_PUBLIC_SUPABASE_ANON_KEY=${e.ANON_KEY}
SUPABASE_SERVICE_ROLE_KEY=${e.SERVICE_ROLE_KEY}
SUPABASE_DB_URL=postgres://postgres:${e.POSTGRES_PASSWORD}@127.0.0.1:54430/ntb_vendas
CROSS_SYSTEM_BOOTSTRAP_KEY=${e.CROSS_SYSTEM_BOOTSTRAP_KEY}
# Travas do ticket 14 (lib/bloqueioAmbiente.ts): sem SEFAZ, sem Omie, e só o ERP local (127.0.0.1:3107) como destino externo.
NTB_FISCAL_BLOQUEADO=1
NTB_OMIE_BLOQUEADO=1
# Travas (instrumentation.ts): nenhum job manda nota à SEFAZ, baixa ao Estoque ou relatório por WhatsApp.
DISABLE_FISCAL_RETRANSMISSAO=1
DISABLE_BAIXA_RETRY=1
DISABLE_BAIXA_CONFERE_INCERTO=1
AUDIT_REPORT_SEND=0
AUDIT_REPORT_DESTINOS=[]
# Sem integração externa na cópia (a ligação ao ERP local é de outro ticket).
NTB_FRIO_API_URL=
NTB_FRIO_VENDAS_API_KEY=
NTB_ESTOQUE_INTERNAL_URL=
NEXT_PUBLIC_VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=
`
const destino = path.join(raiz, '.env.local')
if (fs.existsSync(destino) && fs.readFileSync(destino, 'utf8') !== envLocal) {
  const d = new Date(), p2 = (n) => String(n).padStart(2, '0')
  const carimbo = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`
  const backup = `${destino}.bak-${carimbo}`
  fs.copyFileSync(destino, backup)
  fs.chmodSync(backup, 0o600)
  console.log(`AVISO: o .env.local existente era diferente e foi sobrescrito; cópia guardada em ${path.basename(backup)} (ignorada pelo git, pode conter segredos).`)
}
fs.writeFileSync(destino, envLocal, { mode: 0o600 })
console.log('env ok: .local-data/env e .env.local')
