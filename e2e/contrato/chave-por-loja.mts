// PROVA DO TICKET 10 (migration 213): a chave por loja `exigir_app_novo`, na cópia local, pela API (chave anon, como o app).
//   npx tsx e2e/contrato/chave-por-loja.mts
// Restaura o banco de hoje, aplica a 213 e prova: (A) chave desligada = app antigo e app novo funcionam em qualquer loja;
// (B) chave ligada só na ZZ: app novo funciona na ZZ, app antigo é recusado SÓ na ZZ (a outra loja segue normal);
// (C) desligar volta tudo na hora. "App novo" = as mesmas chamadas de lib/api.ts (p_token pelo rpcComSessao, p_prova no pedido de garçom);
// "app antigo" = as mesmas chamadas sem token e sem prova (contrato 1.2.121 / Android 1.0.54). Só 127.0.0.1; nunca toca a produção. Sai 0 se tudo passou.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { verificarTravaLocal } from '../robo/trava.ts'
import { lerEnvLocal, valorEnv, ORIGEM_API_LOCAL } from '../robo/base.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
const BANCO_SH = path.join(import.meta.dirname, 'banco.sh')
const recusa = (m: string): never => { console.error(`RECUSOU: ${m}`); process.exit(2) }
const trava = verificarTravaLocal(RAIZ); if (!trava.ok) recusa(trava.motivo)
const ANON = valorEnv(lerEnvLocal(RAIZ) ?? '', 'NEXT_PUBLIC_SUPABASE_ANON_KEY') ?? recusa('sem anon key')
const lock = '/tmp/ntb-vendas-banco.lock'
try { fs.mkdirSync(lock) } catch { recusa('outro robô/portão está usando o banco local') }
fs.writeFileSync(path.join(lock, 'pid'), String(process.pid)); process.on('exit', () => fs.rmSync(lock, { recursive: true, force: true }))

const banco = (...a: string[]) => execFileSync(BANCO_SH, a, { stdio: 'pipe', encoding: 'utf8' })
const sql = (q: string) => execFileSync(BANCO_SH, ['consultar'], { input: q, encoding: 'utf8', maxBuffer: 64 << 20 }).trim()
const logins = fs.readFileSync(path.join(RAIZ, '.local-data', 'logins.txt'), 'utf8').split('\n').map((l) => l.match(/^(\S+)\s+(\S+)\s+tipo=(\w+)\s+loja=(\S+)/)).filter(Boolean) as RegExpMatchArray[]
const cred = (prefixo: string, loja: string) => { const m = logins.find((x) => x[1].startsWith(`${prefixo}.`) && x[4].startsWith(loja)); if (!m) throw new Error(`sem login ${prefixo}/${loja}`); return { email: m[1], senha: m[2] } }

async function rpc(nome: string, args: Record<string, unknown>) {
  const r = await fetch(`${ORIGEM_API_LOCAL}/rest/v1/rpc/${nome}`, { method: 'POST', headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, 'content-type': 'application/json' }, body: JSON.stringify(args) })
  const t = await r.text(); let corpo: any = null; try { corpo = t ? JSON.parse(t) : null } catch { corpo = t }
  return { status: r.status, corpo }
}
// recusado = HTTP de erro, ou success=false, ou erro de sessão/permissão
const recusado = (x: { status: number; corpo: any }) => x.status >= 400 || x.corpo?.success === false
let falhas = 0; let total = 0
const confere = (ok: boolean, msg: string, extra?: unknown) => { total++; if (!ok) { falhas++; console.log(`  FALHOU: ${msg}${extra ? ' -> ' + JSON.stringify(extra).slice(0, 200) : ''}`) } else console.log(`  ok: ${msg}`) }

banco('restaurar'); banco('aplicar', path.join(RAIZ, 'supabase/migrations/213_chave_por_loja_exigir_app_novo.sql'))
console.log('Banco restaurado e 213 aplicada.')

type Loja = { id: string; slug: string; mesas: string[]; prod: string; ger: { id: string; nome: string; senha: string; token: string }; gar: { id: string; nome: string; token: string }; cx: { id: string; token: string } }
async function montar(slug: string, prefixo: string): Promise<Loja> {
  const id = sql(`select id from stores where slug = '${slug}'`)
  const login = async (p: string) => {
    const c = cred(p, slug); const r = await rpc('authenticate_store_user_secure', { p_email: c.email, p_password: c.senha })
    if (!r.corpo?.success || !r.corpo?.token) throw new Error(`login ${p} ${slug} falhou: ${JSON.stringify(r.corpo).slice(0, 120)}`)
    return { ...c, id: r.corpo.user.id as string, nome: r.corpo.user.name as string, token: r.corpo.token as string }
  }
  const ger = await login('gerente'); const gar = await login('garcom'); const cx = await login('caixa')
  const mesas = sql(`select id from tables where store_id = '${id}' and status = 'available' order by number limit 8`).split('\n').filter(Boolean)
  const prod = sql(`select p.id from products p where p.store_id = '${id}' and p.available and coalesce(p.fee_type,'') = '' and not exists (select 1 from product_option_groups g where g.product_id = p.id) order by p.price limit 1`)
  if (mesas.length < 6 || !prod) throw new Error(`loja ${slug} sem mesas livres/produto simples`)
  return { id, slug, mesas, prod, ger, gar, cx }
}
const ZZ = await montar('zz-norte-erp-lab-nao-e-cliente', 'zz'); const SER = await montar('sertao-vai-virar-mar', 'ser')
// o operador de caixa precisa estar sem turno aberto
sql(`update cash_shifts set status = 'closed' where status = 'open' and store_id in ('${ZZ.id}','${SER.id}')`)

const itens = (L: Loja) => [{ product_id: L.prod, quantity: 1, notes: '', option_ids: [] }]
const nova = (c: { token: string }) => ({ p_token: c.token })

/** Uma rodada de chamadas. novo=true: como o app novo (token + prova); novo=false: como o app antigo (nada disso). */
async function rodada(L: Loja, novo: boolean, esperaPassar: boolean, rotulo: string) {
  console.log(`\n${rotulo}`)
  const [m1, m2, m3, m4] = L.mesas.slice(0, 4).map((x) => x)
  const verifica = (nome: string, r: { status: number; corpo: any }) => confere(esperaPassar ? !recusado(r) : recusado(r), `${nome}: ${esperaPassar ? 'funciona' : 'recusado'}`, r)
  // taxa de serviço
  verifica('taxa de serviço (toggle_service_fee_secure)', await rpc('toggle_service_fee_secure', { p_table_id: m1, p_removed: true, ...(novo ? nova(L.gar) : {}) }))
  // pedido de garçom no NOME de alguém da equipe (o gerente): o app novo manda a prova da senha dele (modo Aberto) e o token
  const prova = (await rpc('verify_store_staff_password_secure', { p_store_id: L.id, p_password: L.ger.senha })).corpo?.prova as string | undefined
  const ped = await rpc('create_order_v3', { p_table_id: m2, p_store_id: L.id, p_order_type: 'table', p_customer_name: null, p_items: itens(L), p_added_by_role: 'garcom', p_added_by_name: L.ger.nome, p_client_request_id: crypto.randomUUID(), ...(novo ? { p_token: L.gar.token, p_prova: prova } : {}) })
  verifica('pedido de garçom no nome da equipe (create_order_v3)', ped)
  // trocar mesa e cancelar item (gerente)
  const pedGar = await rpc('create_order_v3', { p_table_id: m3, p_store_id: L.id, p_order_type: 'table', p_customer_name: null, p_items: itens(L), p_added_by_role: 'garcom', p_added_by_name: 'Nome Livre Prova', p_client_request_id: crypto.randomUUID() })
  confere(!recusado(pedGar), 'pedido com nome fora da equipe sempre passa (prepara cancelar/trocar)', pedGar)
  const item = sql(`select oi.id from order_items oi join orders o on o.id = oi.order_id where o.table_id = '${m3}' and oi.status <> 'canceled' limit 1`)
  verifica('cancelar item (cancel_order_item_v2)', await rpc('cancel_order_item_v2', { p_item_id: item, p_operator_user_id: L.ger.id, p_operator_name: L.ger.nome, p_reason: 'prova', p_action: 'cancelar_item', ...(novo ? nova(L.ger) : {}) }))
  verifica('trocar mesa (move_table_v2)', await rpc('move_table_v2', { p_source_table_id: m2, p_target_table_id: m4, p_operator_user_id: L.ger.id, ...(novo ? nova(L.ger) : {}) }))
  // caixa
  const ab = await rpc('open_cash_shift_secure', { p_store_id: L.id, p_operator_user_id: L.cx.id, p_opening_float: 50, p_notes: 'prova', ...(novo ? nova(L.cx) : {}) })
  verifica('abrir caixa (open_cash_shift_secure)', ab)
  const turno = ab.corpo?.id ?? sql(`select id from cash_shifts where store_id = '${L.id}' and status = 'open' limit 1`)
  if (turno) {
    const fe = novo
      ? await rpc('close_cash_shift_v2', { p_shift_id: turno, p_closing_counted_cash: 50, p_closing_cash_breakdown: null, p_max_tolerance: 100, p_aprovacao: null, ...nova(L.cx) })
      : await rpc('close_cash_shift_secure', { p_shift_id: turno, p_closing_counted_cash: 50, p_closing_cash_breakdown: null, p_max_tolerance: 100, p_approved_by_user_id: null })
    verifica(novo ? 'fechar caixa (close_cash_shift_v2, como o app novo)' : 'fechar caixa (close_cash_shift_secure, como o app antigo)', fe)
    sql(`update cash_shifts set status = 'closed', closed_at = now() where id = '${turno}' and status = 'open'`)
  }
  // libera as mesas para a próxima rodada
  sql(`update orders set status = 'canceled' where store_id = '${L.id}' and status = 'pending' and table_id in ('${m1}','${m2}','${m3}','${m4}'); update tables set status = 'available', service_fee_removed = false where id in ('${m1}','${m2}','${m3}','${m4}')`)
}

// A) tudo desligado: app antigo e app novo, nas duas lojas
await rodada(ZZ, false, true, 'A1) chave DESLIGADA, ZZ, app ANTIGO (sem token nem prova)')
await rodada(ZZ, true, true, 'A2) chave DESLIGADA, ZZ, app NOVO (com token e prova)')
await rodada(SER, false, true, 'A3) chave DESLIGADA, Sertão, app ANTIGO')
// B) liga SÓ na ZZ (conexão direta ao banco, como supabase_admin: a função não é acessível à anon)
console.log('\nLigando a chave só na ZZ...')
sql(`select definir_trava_loja('${ZZ.id}', 'exigir_app_novo', true)`)
confere(sql(`select ligada from travas_loja where store_id = '${ZZ.id}'`) === 't' && sql(`select count(*) from travas_loja where ligada`) === '1', 'só a ZZ ficou com a chave ligada')
await rodada(ZZ, true, true, 'B1) chave LIGADA na ZZ, app NOVO: funciona')
await rodada(ZZ, false, false, 'B2) chave LIGADA na ZZ, app ANTIGO: recusado')
await rodada(SER, false, true, 'B3) chave LIGADA só na ZZ, Sertão, app ANTIGO: segue normal')
await rodada(SER, true, true, 'B4) idem, Sertão, app NOVO: segue normal')
// C) desliga: volta na hora
console.log('\nDesligando a chave da ZZ...')
sql(`select definir_trava_loja('${ZZ.id}', 'exigir_app_novo', false)`)
await rodada(ZZ, false, true, 'C1) chave DESLIGADA de novo, ZZ, app ANTIGO: volta ao normal')
await rodada(ZZ, true, true, 'C2) chave DESLIGADA de novo, ZZ, app NOVO')
// D) anon nunca liga
const tentativa = await rpc('definir_trava_loja', { p_loja: ZZ.id, p_trava: 'exigir_app_novo', p_ligada: true, p_token: ZZ.ger.token })
confere(tentativa.status >= 400 && sql(`select ligada from travas_loja where store_id = '${ZZ.id}'`) === 'f', 'a chave anônima NÃO consegue ligar (nem com token de gerente)', tentativa)

banco('restaurar')
console.log(`\n${falhas === 0 ? 'PASSOU' : 'REPROVOU'}: ${total - falhas}/${total} conferências`)
process.exit(falhas ? 1 : 0)
