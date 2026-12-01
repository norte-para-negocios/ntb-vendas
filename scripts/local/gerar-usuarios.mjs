// Imprime o SQL que cria os logins de teste: dono, gerente, caixa e garçom em cada uma das 3 lojas (Sertão, ODARA e ZZ),
// mais um Master Admin e um usuário universal (vê as lojas de teste). O Vendas não usa Supabase Auth: o login é por RPC
// (authenticate_store_user_secure / authenticate_admin_secure) contra store_users e system_admins.
// Senhas geradas na primeira vez e guardadas em .local-data/logins.txt (fora do git); depois só são reaproveitadas.
import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'

const dados = path.resolve(import.meta.dirname, '..', '..', '.local-data')
const arq = path.join(dados, 'logins.txt')
const LOJAS = { 'sertao-vai-virar-mar': 'sertao', 'odara-beach': 'odara', 'zz-norte-erp-lab-nao-e-cliente': 'zz' }
const TUDO = { menu: true, admin: true, caixa: true, tables: true, trocas: true, counter: true, kitchen: true, bar: true, supervisiona_caixa: true }
const CARGOS = {
  dono: { role: 'owner', perm: TUDO },
  gerente: { role: 'manager', perm: TUDO },
  caixa: { role: 'cashier', perm: { menu: false, admin: false, caixa: true, tables: true, trocas: true, counter: true, kitchen: false, bar: false, supervisiona_caixa: false } },
  garcom: { role: 'waiter', perm: { menu: false, admin: false, caixa: false, tables: true, trocas: false, counter: false, kitchen: false, bar: false, supervisiona_caixa: false } },
}

const logins = [] // { email, senha, tipo, slug, cargo }
if (fs.existsSync(arq)) {
  for (const l of fs.readFileSync(arq, 'utf8').split('\n')) {
    const m = l.match(/^(\S+)\s+(\S+)\s+tipo=(\w+)\s+loja=(\S+)\s+cargo=(\w+)/)
    if (m) logins.push({ email: m[1], senha: m[2], tipo: m[3], slug: m[4], cargo: m[5] })
  }
}
if (logins.length === 0) {
  const sen = () => crypto.randomBytes(9).toString('base64url')
  for (const [slug, curto] of Object.entries(LOJAS))
    for (const cargo of Object.keys(CARGOS))
      logins.push({ email: `${cargo}.${curto}@ntb-teste.local`, senha: sen(), tipo: 'loja', slug, cargo })
  logins.push({ email: 'master.teste', senha: sen(), tipo: 'admin', slug: '-', cargo: 'master' })
  logins.push({ email: 'universal@ntb-teste.local', senha: sen(), tipo: 'universal', slug: '-', cargo: 'universal' })
  fs.mkdirSync(dados, { recursive: true })
  fs.writeFileSync(arq, '# login  senha  tipo  loja  cargo (só da cópia local de teste; em /loja o campo e-mail aceita o e-mail; o Master Admin entra em /painel)\n' + logins.map((l) => `${l.email} ${l.senha} tipo=${l.tipo} loja=${l.slug} cargo=${l.cargo}`).join('\n') + '\n', { mode: 0o600 })
}

const q = (s) => `'${String(s).replace(/'/g, "''")}'`
const out = ['begin;']
for (const l of logins) {
  const id = `md5(${q('ntb-teste:' + l.email)})::uuid`
  if (l.tipo === 'loja') {
    const c = CARGOS[l.cargo]
    out.push(`
delete from public.store_users where email = ${q(l.email)};
insert into public.store_users (id, store_id, name, email, password, role, must_change_password, permissions)
select ${id}, s.id, ${q('Teste ' + l.cargo)}, ${q(l.email)}, ${q(l.senha)}, ${q(c.role)}, false, ${q(JSON.stringify(c.perm))}::jsonb
  from public.stores s where s.slug = ${q(l.slug)};`)
  } else if (l.tipo === 'admin') {
    out.push(`
delete from public.system_admins where username = ${q(l.email)};
insert into public.system_admins (id, username, password, must_change_password) values (${id}, ${q(l.email)}, ${q(l.senha)}, false);`)
  } else {
    out.push(`
delete from public.universal_users where email = ${q(l.email)};
insert into public.universal_users (id, name, email, password, must_change_password, pode_ver_lojas_teste) values (${id}, 'Teste universal', ${q(l.email)}, ${q(l.senha)}, false, true);`)
  }
}
out.push('commit;')
console.log(out.join('\n'))
