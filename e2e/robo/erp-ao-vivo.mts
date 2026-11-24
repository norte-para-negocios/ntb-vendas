// Robô do ticket 21: vendas REAIS da cópia local do Vendas (ZZ, ODARA e Sertão) seguidas até a cópia local do ERP (127.0.0.1:3107), com a NFC-e da ZZ indo
// ao simulador local de SEFAZ (127.0.0.1:3109, e2e/robo/sefaz-simulada.ts). Confere, contra o gabarito independente (erp-gabarito.ts, e as regras do ticket em palavras):
//   fase lojas : baixa e OP no ledger (ZZ e ODARA, estoque próprio), fila do Omie sem Omie (Sertão), faturamento (vendas_proprio) e NFC-e no simulador (ZZ)
//   fase queda : ERP fora do ar (derrubado) = outbox `erro` e reenvio pelo job; ERP travado no meio = outbox `incerto` que o job NÃO reenvia; sem baixa em dobro
//   fase estorno: cancelamento da nota em "produção" (só no simulador local) estorna a baixa e o saldo volta; em homologação só a nota é cancelada (regra do código);
//                 ticket 33: item cancelado depois da baixa (F-07, venda de balcão: item de mesa paga é recusado desde a 207) na ZZ, ODARA e Sertão (Omie: fila manual)
//                 e pedido cancelado na ODARA (F-10) estornam no ERP, e estorno repetido não duplica
//   fase nota   : ticket 35 (F-11, F-12): nota autorizada DEPOIS de o fechamento chegar ao ERP precisa acabar com a chave no faturamento; nota autorizada com o envio ao Omie vazio é reenviada pelo job
//   fase incerto: ticket 34 (F-08, F-09): ERP responde 502, demora além do prazo ou responde sem a saída concluída = a baixa NUNCA fica `ok` na hora; o job confere no ERP e reenvia só com prova, sem duplicar
// Diferenças NÃO são corrigidas: viram falha (tipo conta-divergente, gravidade 1) com decomposição no relatório. Tudo só local, atrás da trava do ticket 14; o resetar desfaz.
// O robô prepara sozinho o que o resetar apaga (chave de teste dos dois lados, certificado descartável, variáveis do simulador, conserto do banco do ERP se faltar).
// Uso: npm run robo:erp   (ROBO_FASE=lojas,queda,estorno ; ROBO_LOJA=zz,odara,sertao). Saída: .local-data/robo/<rodada>/erp-ao-vivo.md
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import http from 'node:http'
import { execFileSync, spawn } from 'node:child_process'
import pg from 'pg'
import { verificarTravaLocal } from './trava.ts'
import { lerEnvLocal, valorEnv, ORIGEM_API_LOCAL, PORTA_VENDAS_LOCAL, PORTA_ERP_LOCAL } from './base.ts'
import { conectar } from './conta-dados.ts'
import { iniciarSefazSimulada } from './sefaz-simulada.ts'
import { ordenarFalhas, type Falha } from './relatorio.ts'
import { movimentosEsperados, saldoLiquido, resolverLocal, type FichaGab, type LojaGab, type ItemVendaGab } from './erp-gabarito.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
// ROBO_ERP_RAIZ aponta o robô para outro checkout do ERP (ex.: a branch com a correção do estorno); o padrão é o de sempre.
const RAIZ_ERP = process.env.ROBO_ERP_RAIZ ? path.resolve(process.env.ROBO_ERP_RAIZ) : path.resolve(RAIZ, '..', 'erp-robo-teste-etapa1')
function sair(m: string): never { console.error(`ROBÔ RECUSOU RODAR: ${m}`); process.exit(2) }
const trava = verificarTravaLocal(RAIZ)
if (!trava.ok) sair(trava.motivo)
const ORIGEM = trava.origem
const ANON = valorEnv(lerEnvLocal(RAIZ) ?? '', 'NEXT_PUBLIC_SUPABASE_ANON_KEY') ?? sair('sem anon key')
const SIM = 'http://127.0.0.1:3109'
const ERP = `http://127.0.0.1:${PORTA_ERP_LOCAL}`
const ID_RODADA = process.env.ROBO_RODADA ?? new Date().toISOString().replace(/[:.]/g, '-')
const SAIDA = path.join(RAIZ, '.local-data', 'robo', ID_RODADA)
fs.mkdirSync(SAIDA, { recursive: true })
const FASES = new Set((process.env.ROBO_FASE ?? 'lojas,queda,estorno,incerto,nota').split(','))
const LOJAS_ALVO = new Set((process.env.ROBO_LOJA ?? 'zz,odara,sertao').split(','))

type Cfg = { chave: string; slug: string; rotulo: string; erpId: number; modo: 'proprio' | 'omie'; nota: boolean }
const LOJAS: Cfg[] = [
  { chave: 'zz', slug: 'zz-norte-erp-lab-nao-e-cliente', rotulo: 'ZZ', erpId: 19, modo: 'proprio', nota: true },
  { chave: 'odara', slug: 'odara-beach', rotulo: 'ODARA', erpId: 15, modo: 'proprio', nota: false },
  { chave: 'sertao', slug: 'sertao-vai-virar-mar', rotulo: 'Sertão', erpId: 4, modo: 'omie', nota: false },
]

// ---------- registro ----------
const log: string[] = []
const falhas: Falha[] = []
const regras: string[] = []
const nota = (m: string) => { log.push(m); console.log(m) }
function conferir(loja: string, tela: string, passo: string, esperado: string, mostrado: string, decomp?: string) {
  if (esperado === mostrado) { nota(`ok   [${loja}] ${passo}: ${mostrado}`); return }
  falhas.push({ tipo: 'conta-divergente', gravidade: 1, loja, cargo: 'robô', tamanho: '-', tela, passo, esperado, mostrado: decomp ? `${mostrado} | Decomposição: ${decomp}` : mostrado, print: '' })
  nota(`FALHA [${loja}] ${passo}: esperado ${esperado}; obtido ${mostrado}${decomp ? ` | ${decomp}` : ''}`)
}
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function ate<T>(fn: () => Promise<T | null | false>, ms: number, passo = 500): Promise<T | null> {
  const fim = Date.now() + ms
  for (;;) { const r = await fn(); if (r) return r as T; if (Date.now() > fim) return null; await dormir(passo) }
}
async function rpc(nome: string, corpo: unknown) {
  const r = await fetch(`${ORIGEM_API_LOCAL}/rest/v1/rpc/${nome}`, { method: 'POST', headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })
  return { status: r.status, corpo: (await r.json().catch(() => null)) as any }
}
const post = async (url: string, corpo: unknown) => { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(170000) }); return { status: r.status, corpo: (await r.json().catch(() => null)) as any } }
const sh = (cmd: string, args: string[]) => { try { return execFileSync(cmd, args, { encoding: 'utf8' }).trim() } catch { return '' } }

// ---------- banco ----------
const senhaErp = fs.readFileSync(path.join(RAIZ_ERP, '.local-data', 'env'), 'utf8').match(/^POSTGRES_PASSWORD=(.*)$/m)?.[1]?.trim() ?? sair('ERP local sem .local-data/env')
const erpDb = new pg.Pool({ host: '127.0.0.1', port: 54420, user: 'supabase_admin', password: senhaErp, database: 'postgres', max: 3 })
const vendas = await conectar(RAIZ, true)
const q = async (db: pg.Pool, sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows
const pontoErp = async (lojaId: number) => ({
  mov: Number((await q(erpDb, `select coalesce(max(id),0) m from public.estoque_movimentos where loja_id = $1`, [lojaId]))[0].m),
  op: Number((await q(erpDb, `select coalesce(max(id),0) m from public.ordens_producao_proprio where loja_id = $1`, [lojaId]))[0].m),
})

// ---------- processos (só local) ----------
const ouvinte = (porta: number) => sh('lsof', ['-ti', `tcp:${porta}`, '-sTCP:LISTEN']).split('\n').filter(Boolean)
async function esperarHttp(url: string, ms: number) { return ate(async () => { try { await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(40000) }); return true } catch { return false } }, ms, 1000) }
function envLocalComoObjeto(): Record<string, string> {
  const o: Record<string, string> = {}
  for (const l of (lerEnvLocal(RAIZ) ?? '').split('\n')) { const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m) o[m[1]] = m[2].replace(/^["']|["']$/g, '') }
  return o
}
/** Sobe o Vendas local como o `local.sh dev` (as duas travas forçadas), com variáveis extras só desta rodada. Recusa sem as duas travas no .env.local. */
async function subirVendas(extra: Record<string, string> = {}) {
  const env = envLocalComoObjeto()
  if (env.NTB_FISCAL_BLOQUEADO !== '1' || env.NTB_OMIE_BLOQUEADO !== '1') sair('.env.local sem as duas travas: não subo o Vendas')
  for (const pid of ouvinte(PORTA_VENDAS_LOCAL)) { try { process.kill(Number(pid), 'SIGTERM') } catch {} }
  await ate(async () => ouvinte(PORTA_VENDAS_LOCAL).length === 0, 15000)
  const logf = fs.openSync(path.join(RAIZ, '.local-data', 'dev.log'), 'w')
  const filho = spawn('npx', ['next', 'dev', '-p', String(PORTA_VENDAS_LOCAL), '-H', '127.0.0.1'], {
    cwd: RAIZ, detached: true, stdio: ['ignore', logf, logf],
    env: { ...process.env, ...env, ...SIM_ENV, ...extra, NTB_FISCAL_BLOQUEADO: '1', NTB_OMIE_BLOQUEADO: '1', NEXT_TELEMETRY_DISABLED: '1' },
  })
  filho.unref()
  if (!(await esperarHttp(`${ORIGEM}/`, 120000))) sair('o Vendas local não subiu')
  await fetch(`${ORIGEM}/loja`).catch(() => {}) // aquece (o instrumentation sobe com o primeiro pedido)
}
/** Derruba o ERP local inteiro (o `next dev` pai e o servidor), para o religar começar limpo. */
async function matarErp() {
  sh('pkill', ['-f', `next dev -p ${PORTA_ERP_LOCAL}`])
  for (const pid of ouvinte(PORTA_ERP_LOCAL)) { try { process.kill(Number(pid), 'SIGKILL') } catch {} }
  await ate(async () => ouvinte(PORTA_ERP_LOCAL).length === 0, 15000)
  await dormir(1500)
}
async function subirErp() {
  if (ouvinte(PORTA_ERP_LOCAL).length) return
  // O `next dev` do ERP às vezes sai na 1a vez só para mostrar um aviso de atualização do Next; a 2a tentativa sobe. Até 3 tentativas.
  for (let t = 1; t <= 3; t++) {
    const logf = fs.openSync(path.join(SAIDA, `erp-dev-${t}.log`), 'w')
    const filho = spawn('bash', ['scripts/local/local.sh', 'dev'], { cwd: RAIZ_ERP, detached: true, stdio: ['ignore', logf, logf] })
    filho.unref()
    if (await esperarHttp(`${ERP}/`, 60000) && ouvinte(PORTA_ERP_LOCAL).length) { await dormir(3000); if (ouvinte(PORTA_ERP_LOCAL).length) return }
  }
  sair('o ERP local não subiu')
}

// ---------- preparo (refeito a cada resetar, sem passo manual) ----------
async function prepararBancoErp() {
  // Conserto SÓ do banco local do ERP (a cópia restaurada de um dump antigo veio sem permissão do service_role e sem PK/unique em tabelas
  // usadas por ON CONFLICT). Idempotente; num restore sadio não muda nada. Não mexe no local.sh nem no repositório do ERP.
  await erpDb.query(`grant usage on schema public to service_role; grant all on all tables in schema public to service_role; grant all on all sequences in schema public to service_role; grant execute on all functions in schema public to service_role;`)
  const clErp = await erpDb.connect()
  const avisosIndice: string[] = []
  clErp.on('notice', (m: { message?: string }) => { if (m.message?.startsWith('INDICE_FALHOU')) avisosIndice.push(m.message) })
  try { await clErp.query(`do $$
    declare r record; ok boolean; cols text[]; n int := 0;
    begin
      for r in select distinct m[1] t, m[2] c from pg_proc p join pg_namespace n on n.oid=p.pronamespace, regexp_matches(prosrc, 'insert\\s+into\\s+(?:public\\.)?(\\w+)[^;]*?on\\s+conflict\\s*\\(([^)]*)\\)', 'gi') m where n.nspname='public' loop
        cols := string_to_array(replace(r.c,' ',''),',');
        select exists (select 1 from pg_index i where i.indrelid=('public.'||r.t)::regclass and i.indisunique and (select array_agg(a.attname::text order by a.attname) from pg_attribute a where a.attrelid=i.indrelid and a.attnum = any(i.indkey)) = (select array_agg(x order by x) from unnest(cols) x)) into ok;
        if not ok then
          begin execute format('create unique index if not exists %I on public.%I (%s)', 'uq_local_'||left(r.t,40)||'_'||left(md5(r.c),8), r.t, r.c); n := n + 1; exception when others then raise warning 'INDICE_FALHOU % (%): %', r.t, r.c, sqlerrm; end;
        end if;
      end loop;
    end $$;`) } finally { clErp.release() }
  for (const av of avisosIndice) {
    falhas.push({ tipo: 'execucao', gravidade: 2, loja: '-', cargo: 'robô', tamanho: '-', tela: 'banco local do ERP', passo: 'índice único para ON CONFLICT', esperado: 'índice criado ou já existente', mostrado: av.slice(0, 300), print: '' })
    nota(`FALHA [preparo] ${av}`)
  }
  nota('preparo: banco local do ERP conferido (permissão do service_role e unique usados por ON CONFLICT)')
}
function garantirCertificado() {
  const dir = path.join(RAIZ, '.local-data', 'sefaz-sim'); const pfx = path.join(dir, 'zz.pfx')
  if (fs.existsSync(pfx)) return
  fs.mkdirSync(dir, { recursive: true })
  const k = path.join(dir, 'k.pem'), c = path.join(dir, 'c.pem')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', k, '-out', c, '-days', '30', '-subj', '/CN=NTB SEFAZ SIMULADA:11222333000181/O=teste local'], { stdio: 'ignore' })
  execFileSync('openssl', ['pkcs12', '-export', '-inkey', k, '-in', c, '-out', pfx, '-passout', 'pass:sim-local-1', '-keypbe', 'PBE-SHA1-3DES', '-certpbe', 'PBE-SHA1-3DES', '-macalg', 'sha1'], { stdio: 'ignore' })
  fs.rmSync(k); fs.rmSync(c); fs.chmodSync(pfx, 0o600)
}
/** Variáveis do simulador de SEFAZ: só no env do processo do Vendas que o robô sobe; nunca gravadas no .env.local. */
const SIM_ENV: Record<string, string> = { NTB_SEFAZ_SIMULADO: 'http://127.0.0.1:3109', NTB_SEFAZ_SIMULADO_PFX: '.local-data/sefaz-sim/zz.pfx' }
/** Rodadas antigas deste robô gravavam as 2 variáveis (e um comentário) no .env.local: tira de lá. */
function limparSimuladoDoEnvLocal() {
  const arq = path.join(RAIZ, '.env.local')
  const atual = fs.readFileSync(arq, 'utf8')
  const limpo = atual.split('\n').filter((l) => !/^NTB_SEFAZ_SIMULADO(_PFX)?=/.test(l) && !/^# Ticket 21 \(robô robo:erp\): simulador local de SEFAZ/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n')
  if (limpo !== atual) { fs.writeFileSync(arq, limpo); nota('preparo: removidas do .env.local as variáveis do simulador gravadas por rodadas antigas (agora vão só no processo do robô)') }
}
async function prepararVendas(lojas: Cfg[]) {
  await prepararBancoErp()
  garantirCertificado()
  const w = vendas
  for (const l of lojas) {
    const lj = (await q(vendas, `select id from public.stores where slug = $1`, [l.slug]))[0]
    let chave = (await q(erpDb, `select integracao_api_key k from public.lojas where id = $1`, [l.erpId]))[0]?.k as string | null
    if (!chave) { chave = crypto.randomBytes(32).toString('hex'); await erpDb.query(`update public.lojas set integracao_api_key = $2 where id = $1`, [l.erpId, chave]) }
    await w.query(`insert into public.store_ntb_estoque_secrets (store_id, ntb_estoque_url, ntb_estoque_api_key, ativo) values ($1,$2,$3,true) on conflict (store_id) do update set ntb_estoque_url=$2, ntb_estoque_api_key=$3, ativo=true`, [lj.id, ERP, chave])
    if (l.nota) {
      await w.query(`insert into public.store_fiscal_config (store_id, ambiente, modelo_emissao_automatica, nfce_serie) values ($1,'homologacao','nfce',1) on conflict (store_id) do update set ambiente='homologacao', modelo_emissao_automatica='nfce', nfce_serie=1`, [lj.id])
      await w.query(`insert into public.store_fiscal_config_secrets (store_id, csc_homologacao, cscid_homologacao, csc_producao, cscid_producao) values ($1,'CSC-LOCAL-SIM','1','CSC-LOCAL-SIM','1') on conflict (store_id) do update set csc_homologacao='CSC-LOCAL-SIM', cscid_homologacao='1', csc_producao='CSC-LOCAL-SIM', cscid_producao='1'`, [lj.id])
      await w.query(`insert into public.store_fiscal_certificates (store_id, file_path, original_filename) values ($1,'sim/zz.pfx','zz.pfx') on conflict (store_id) do update set file_path='sim/zz.pfx'`, [lj.id])
      await w.query(`insert into public.store_fiscal_certificate_secrets (store_id, password) values ($1,'sim-local-1') on conflict (store_id) do update set password='sim-local-1'`, [lj.id])
    }
  }
  nota(`preparo: chave de teste gravada nos dois lados e vínculo ao ERP local em ${lojas.map((l) => l.rotulo).join(', ')}`)
}
async function garantirApps(extra: Record<string, string> = {}, forcar = false) {
  limparSimuladoDoEnvLocal()
  // o Vendas já no ar pode não ter as variáveis do simulador (elas não ficam mais no .env.local): sobe sempre um do robô
  if (forcar || !ouvinte(PORTA_VENDAS_LOCAL).length) await subirVendas(extra)
  await subirErp()
  await aquecerErp()
}
/** Prova que a API do ERP responde de verdade (e compila a rota) antes de vender: chave inválida tem de voltar 401. Se recusar a conexão, religa o ERP. */
async function aquecerErp() {
  for (let t = 0; t < 4; t++) {
    try {
      const r = await fetch(`${ERP}/api/integracao/ordem-producao`, { method: 'POST', headers: { Authorization: 'Bearer sondagem-do-robo', 'Content-Type': 'application/json' }, body: JSON.stringify({ itens: [{ codigo: 'x', quantidade: 1 }] }), signal: AbortSignal.timeout(90000) })
      if (r.status === 401) return
    } catch { /* ERP ainda subindo: religa e tenta de novo */ }
    await matarErp()
    await subirErp()
  }
  sair('a API do ERP local não responde')
}

// ---------- cenário ----------
type Prod = { id: string; name: string; price: string; omie_codigo: string; destination: string | null }
type Item = { prod: Prod; qtd: number; ficha?: FichaGab }
async function fichaDoErp(lojaId: number, codigo: string): Promise<FichaGab | undefined> {
  const f = (await q(erpDb, `select f.id, f.rendimento from public.fichas_tecnicas f join public.produtos p on p.loja_id = f.loja_id and p.codigo_produto = f.codigo_produto where f.loja_id = $1 and p.codigo = $2 and f.ativa order by f.versao desc limit 1`, [lojaId, codigo]))[0]
  if (!f) return undefined
  const its = await q(erpDb, `select p.codigo, i.quantidade_liquida l, i.fator_correcao f, i.perda_pct pc from public.ficha_tecnica_itens i join public.produtos p on p.loja_id = i.loja_id and p.codigo_produto = i.codigo_insumo where i.ficha_id = $1 order by i.ordem, i.id`, [f.id])
  return { rendimento: String(f.rendimento), itens: its.map((i) => ({ insumo: i.codigo, liquida: String(i.l), fator: String(i.f), perda: String(i.pc) })) }
}
/** Escolhe produtos vendáveis da loja que existem no ERP: com ficha (se a loja tem fichas) e sem ficha. */
async function escolherProdutos(l: Cfg, comFicha: number, semFicha: number, pular: Set<string> = new Set()): Promise<Item[]> {
  const loja = (await q(vendas, `select id from public.stores where slug = $1`, [l.slug]))[0]
  const cands: Prod[] = await q(vendas, `select p.id, p.name, p.price, p.omie_codigo, p.destination from public.products p where p.store_id = $1 and p.available and not p.sold_out and p.price > 0 and p.fee_type is null and p.promo_price is null and p.omie_codigo is not null and ($2::boolean = false or p.ncm is not null)
    and not exists (select 1 from public.product_option_groups g where g.product_id = p.id and g.required) and not exists (select 1 from public.price_schedules s where s.store_id = p.store_id and (s.product_id = p.id or s.category_id = p.category_id))
    and p.category_id in (select c.id from public.categories c where c.available_from is null and c.available_until is null and c.available_days is null) order by p.price limit 400`, [loja.id, l.nota])
  const com: Item[] = [], sem: Item[] = []
  for (const p of cands) {
    if (pular.has(p.omie_codigo)) continue
    const e = (await q(erpDb, `select tipo_item from public.produtos where loja_id = $1 and codigo = $2`, [l.erpId, p.omie_codigo]))[0]
    if (!e || ['09', '99'].includes(String(e.tipo_item))) continue
    const ficha = l.modo === 'proprio' ? await fichaDoErp(l.erpId, p.omie_codigo) : undefined
    if (ficha && ficha.itens.length && com.length < comFicha) com.push({ prod: p, qtd: com.length + 2, ficha })
    else if (!ficha && sem.length < semFicha) sem.push({ prod: p, qtd: sem.length + 1 })
    if (com.length >= comFicha && sem.length >= semFicha) break
  }
  return [...com, ...sem]
}
type VendaFeita = { loja: Cfg; mesa: number; pedidoId: string; mesaId: string; total: number; itens: Item[]; antes: { mov: number; op: number }; depois: { mov: number; op: number }; notaId?: string; chave?: string; baixa?: any }
async function vender(l: Cfg, itens: Item[], opc: { nota?: boolean; baixaTimeoutOk?: boolean; esperarFechamento?: boolean; notaDepois?: boolean } = {}): Promise<VendaFeita | null> {
  const loja = (await q(vendas, `select id from public.stores where slug = $1`, [l.slug]))[0]
  const mesa = (await q(vendas, `select t.id, t.number from public.tables t where t.store_id = $1 and not exists (select 1 from public.orders o where o.table_id = t.id and o.status not in ('delivered','canceled')) order by (select max(o.created_at) from public.orders o where o.table_id = t.id) asc nulls first, t.number desc limit 1`, [loja.id]))[0]
  if (!mesa) { falhas.push({ tipo: 'tela-vazia', gravidade: 2, loja: l.rotulo, cargo: 'robô', tamanho: '-', tela: 'Vendas › Mesas', passo: 'achar mesa sem conta aberta', esperado: 'uma mesa livre', mostrado: 'nenhuma', print: '' }); nota(`FALHA [${l.rotulo}] sem mesa livre`); return null }
  const antes = await pontoErp(l.erpId)
  const c = await rpc('create_order_secure', { p_table_id: mesa.id, p_store_id: loja.id, p_order_type: 'table', p_customer_name: null, p_items: itens.map((i) => ({ product_id: i.prod.id, quantity: i.qtd, notes: '', option_ids: [] })), p_added_by_role: 'garcom', p_added_by_name: 'Robô ERP ao vivo' })
  if (c.status >= 300) {
    const det = `create_order_secure HTTP ${c.status} ${JSON.stringify(c.corpo).slice(0, 160)}`
    nota(`FALHA [${l.rotulo}] ${det}`)
    falhas.push({ tipo: 'execucao', gravidade: 2, loja: l.rotulo, cargo: 'robô', tamanho: '-', tela: 'Vendas › Mesas', passo: `criar o pedido da mesa ${mesa.number}`, esperado: 'pedido criado (HTTP < 300)', mostrado: det, print: '' })
    return null
  }
  const ped = (await q(vendas, `select id, total from public.orders where table_id = $1 and status = 'pending' order by created_at desc limit 1`, [mesa.id]))[0]
  const total = Number(ped.total)
  const emitir = opc.nota ?? l.nota
  const pg_ = await rpc('close_table_orders_v2', { p_table_id: mesa.id, p_payment_method: 'PIX', p_payment_details: { total, methods: [{ method: 'PIX', amount: total }], payment_id: crypto.randomUUID(), operador_nome: 'Robô ERP ao vivo', emitir_nota: emitir } })
  // migration 197: close_table_orders_v2 passou a devolver jsonb (HTTP 200) em vez de void (204); sucesso = 200/204 sem erro no corpo
  const fechou = (pg_.status === 200 || pg_.status === 204) && !(pg_.corpo && pg_.corpo.success === false)
  conferir(l.rotulo, 'Vendas', `venda na mesa ${mesa.number}: fechamento da conta`, 'ok', fechou ? 'ok' : `HTTP ${pg_.status} ${JSON.stringify(pg_.corpo).slice(0, 120)}`)
  const v: VendaFeita = { loja: l, mesa: mesa.number, pedidoId: ped.id, mesaId: mesa.id, total, itens, antes, depois: antes }
  const emitirNota = async () => {
    const emi = await post(`${ORIGEM}/api/fiscal/emitir`, { storeId: loja.id, orderId: ped.id })
    nota(`[${l.rotulo}] /api/fiscal/emitir HTTP ${emi.status} ${JSON.stringify(emi.corpo).slice(0, 140)}`)
  }
  // notaDepois: o que acontece na loja (ticket 35, F-11): o navegador dispara a baixa/fechamento e a emissão da nota ao mesmo tempo, e a SEFAZ leva alguns
  // segundos; o fechamento sai ao ERP ANTES de a nota autorizar. Aqui a ordem é forçada: fechamento no ERP primeiro, nota depois.
  if (emitir && !opc.notaDepois) await emitirNota()
  const op = await post(`${ORIGEM}/api/integracao/ordem-producao`, { orderId: ped.id }).catch((e) => ({ status: 0, corpo: { erro: String(e).slice(0, 80) } }))
  nota(`[${l.rotulo}] /api/integracao/ordem-producao HTTP ${op.status} ${JSON.stringify(op.corpo).slice(0, 200)}`)
  if (emitir && opc.notaDepois) {
    const noErp = await ate(async () => (await q(erpDb, `select 1 from public.vendas_proprio where loja_id = $1 and pedido_ref = $2`, [l.erpId, ped.id]))[0] ?? null, 40000)
    nota(`[${l.rotulo}] fechamento ${noErp ? 'já está' : 'NÃO chegou'} no ERP antes da nota`)
    await emitirNota()
  }
  v.baixa = op.corpo
  v.depois = await pontoErp(l.erpId)
  return v
}
/**
 * Venda de BALCÃO paga e entregue, na ordem do closeCounterOrder (lib/api.ts): pagamento (/api/orders/pagamento-balcao), fechamento
 * (close_counter_order_secure) e baixa (/api/integracao/ordem-producao). Desde a 207 (A6) é o único caminho em que o Vendas aceita cancelar
 * item DEPOIS da baixa: item de mesa paga é recusado (`pago`); balcão pago segue cancelando pelo KDS (decisão do Joaquim). O estorno por item
 * (F-07) só acontece por aqui.
 */
async function venderBalcao(l: Cfg, itens: Item[]): Promise<VendaFeita | null> {
  const loja = (await q(vendas, `select id from public.stores where slug = $1`, [l.slug]))[0]
  const antes = await pontoErp(l.erpId)
  const c = await rpc('create_order_secure', { p_table_id: null, p_store_id: loja.id, p_order_type: 'counter', p_customer_name: 'Robô balcão', p_items: itens.map((i) => ({ product_id: i.prod.id, quantity: i.qtd, notes: '', option_ids: [] })), p_added_by_role: 'garcom', p_added_by_name: 'Robô ERP ao vivo' })
  const pedidoId = c.corpo?.order_id as string | undefined
  if (c.status >= 300 || !pedidoId) {
    const det = `create_order_secure (balcão) HTTP ${c.status} ${JSON.stringify(c.corpo).slice(0, 160)}`
    nota(`FALHA [${l.rotulo}] ${det}`)
    falhas.push({ tipo: 'execucao', gravidade: 2, loja: l.rotulo, cargo: 'robô', tamanho: '-', tela: 'Vendas › Balcão', passo: 'criar o pedido de balcão', esperado: 'pedido criado', mostrado: det, print: '' })
    return null
  }
  const total = Number((await q(vendas, `select total from public.orders where id = $1`, [pedidoId]))[0].total)
  const pg_ = await post(`${ORIGEM}/api/orders/pagamento-balcao`, { orderId: pedidoId, paymentMethod: 'PIX', paymentDetails: { total, methods: [{ method: 'PIX', amount: total }], emitir_nota: false } })
  const fc = await rpc('close_counter_order_secure', { p_order_id: pedidoId })
  const ok = pg_.status === 200 && fc.status < 300
  conferir(l.rotulo, 'Vendas › Balcão', 'venda de balcão: pagamento e entrega', 'ok', ok ? 'ok' : `pagamento HTTP ${pg_.status} ${JSON.stringify(pg_.corpo).slice(0, 120)}; fechamento HTTP ${fc.status}`)
  if (!ok) return null
  const op = await post(`${ORIGEM}/api/integracao/ordem-producao`, { orderId: pedidoId }).catch((e) => ({ status: 0, corpo: { erro: String(e).slice(0, 80) } }))
  nota(`[${l.rotulo}] balcão: /api/integracao/ordem-producao HTTP ${op.status} ${JSON.stringify(op.corpo).slice(0, 200)}`)
  return { loja: l, mesa: 0, pedidoId, mesaId: '', total, itens, antes, depois: await pontoErp(l.erpId), baixa: op.corpo }
}
const baixaDoVendas = async (pedidoId: string) => (await q(vendas, `select status, tentativas, ultimo_erro, resultado, payload from public.integracao_baixas where order_id = $1 order by created_at desc limit 1`, [pedidoId]))[0]

/** O que o Vendas mandou (payload da outbox) vira a entrada do gabarito: local resolvido pela regra em palavras, ficha lida do ERP. */
async function entradaDoGabarito(v: VendaFeita, lojaGab: LojaGab): Promise<ItemVendaGab[]> {
  const b = await baixaDoVendas(v.pedidoId)
  const itens = (b?.payload?.itens ?? []) as { codigo: string; quantidade: number; destination?: 'kitchen' | 'bar' | null; setor?: string | null; localEstoque?: number | null }[]
  const out: ItemVendaGab[] = []
  for (const it of itens) {
    // serviço (tipo_item 09 no cadastro do ERP, ex.: Taxa de Serviço lançada pelo Vendas) não mexe no estoque
    const tipo = (await q(erpDb, `select tipo_item from public.produtos where loja_id = $1 and codigo = $2`, [v.loja.erpId, it.codigo]))[0]?.tipo_item
    out.push({ codigo: it.codigo, quantidade: String(it.quantidade), local: resolverLocal(lojaGab, { codigo: it.codigo, localEstoque: it.localEstoque, setor: it.setor, destination: it.destination }) ?? lojaGab.padrao!, ficha: await fichaDoErp(v.loja.erpId, it.codigo), servico: String(tipo) === '09' })
  }
  return out
}
async function lojaGabDoErp(erpId: number): Promise<LojaGab> {
  const l = (await q(erpDb, `select local_estoque_cozinha_codigo c, local_estoque_bar_codigo b, local_estoque_por_setor s, local_estoque_por_produto p from public.lojas where id = $1`, [erpId]))[0]
  const pad = (await q(erpDb, `select codigo_local_estoque c from public.local_estoques where loja_id = $1 and padrao = 'S' limit 1`, [erpId]))[0]
  return { padrao: pad ? Number(pad.c) : null, cozinha: l.c ? Number(l.c) : null, bar: l.b ? Number(l.b) : null, porSetor: l.s, porProduto: l.p }
}
async function movimentosNoIntervalo(erpId: number, de: number, ate_: number) {
  return q(erpDb, `select m.tipo, m.origem, m.ref, p.codigo, m.codigo_local_estoque l, m.quantidade from public.estoque_movimentos m join public.produtos p on p.loja_id = m.loja_id and p.codigo_produto = m.codigo_produto where m.loja_id = $1 and m.id > $2 and m.id <= $3 order by m.id`, [erpId, de, ate_])
}
/** Confere baixa + OP de uma venda do estoque próprio contra o gabarito. `rotulo` identifica o passo. */
async function conferirBaixaProprio(v: VendaFeita, rotulo: string, opc: { vezes?: number } = {}) {
  const l = v.loja
  const gab = await entradaDoGabarito(v, await lojaGabDoErp(l.erpId))
  const esperado = movimentosEsperados(gab)
  const ops = await q(erpDb, `select 1 from public.ordens_producao_proprio where loja_id = $1 and id > $2 and id <= $3`, [l.erpId, v.antes.op, v.depois.op])
  const movs = await movimentosNoIntervalo(l.erpId, v.antes.mov, v.depois.mov)
  const vezes = opc.vezes ?? 1
  const esp = saldoLiquido(esperado.map((e) => ({ codigo: e.codigo, local: e.local, quantidade: e.quantidade })))
  const obt = saldoLiquido(movs.map((m) => ({ codigo: String(m.codigo), local: Number(m.l), quantidade: String(Number(m.quantidade)) })))
  conferir(l.rotulo, 'ERP › Movimentações', `${rotulo}: movimentos gravados`, String(esperado.length * vezes), String(movs.length))
  conferir(l.rotulo, 'ERP › Ordens de produção', `${rotulo}: OPs (uma por prato com ficha)`, String(gab.filter((x) => x.ficha).length * vezes), String(ops.length))
  for (const [k, val] of esp) conferir(l.rotulo, 'ERP › Movimentações', `${rotulo}: saldo líquido ${k}`, vezes === 1 ? val : saldoLiquido([{ codigo: k.split(':')[0], local: Number(k.split(':')[1]), quantidade: val }]).get(k)!, obt.get(k) ?? 'ausente')
  for (const k of obt.keys()) if (!esp.has(k)) conferir(l.rotulo, 'ERP › Movimentações', `${rotulo}: movimento inesperado ${k}`, 'nenhum', obt.get(k)!)
}

// ---------- fase lojas ----------
async function faseLojas(sim: Awaited<ReturnType<typeof iniciarSefazSimulada>>, alvo: Cfg[]) {
  for (const l of alvo) {
    nota(`--- ${l.rotulo} (${l.modo}) ---`)
    const itens = await escolherProdutos(l, l.modo === 'proprio' ? 2 : 0, l.modo === 'proprio' ? 1 : 2)
    if (!itens.length) { falhas.push({ tipo: 'tela-vazia', gravidade: 2, loja: l.rotulo, cargo: 'robô', tamanho: '-', tela: 'Vendas', passo: 'escolher produtos do cenário', esperado: 'produtos vendáveis ligados ao ERP', mostrado: 'nenhum', print: '' }); continue }
    const notas0 = sim.estado.notas.size
    const v = await vender(l, itens)
    if (!v) continue
    // espera a outbox terminar
    await ate(async () => { const b = await baixaDoVendas(v.pedidoId); return b && b.status !== 'pending' }, 20000)
    const b = await baixaDoVendas(v.pedidoId)
    if (l.modo === 'proprio') {
      conferir(l.rotulo, 'Vendas › Integrações › Baixas', 'outbox da baixa', 'ok', String(b?.status), b?.ultimo_erro ?? undefined)
      v.depois = await pontoErp(l.erpId)
      await conferirBaixaProprio(v, `venda ${v.mesa}`)
      // faturamento: vendas_proprio com o valor pago (o gabarito do ticket 16 conta a conta pelo total do pedido)
      const f = await ate(async () => (await q(erpDb, `select valor, taxa, desconto, cancelado from public.vendas_proprio where loja_id = $1 and pedido_ref = $2`, [l.erpId, v.pedidoId]))[0] ?? null, 30000)
      conferir(l.rotulo, 'ERP › Faturamento', 'venda no faturamento (vendas_proprio)', 'sim', f ? 'sim' : 'não')
      if (f) conferir(l.rotulo, 'ERP › Faturamento', 'valor da venda no ERP x total pago no Vendas', v.total.toFixed(2), (Number(f.valor)).toFixed(2), `valor=${f.valor} taxa=${f.taxa} desconto=${f.desconto}`)
    } else {
      // Sertão: loja de Omie, Omie bloqueado. Regra em palavras: item de serviço (tipo 09) não faz nada; todo outro item grava 1 saída no espelho do ERP
      // (tabela movimentos) que fica com status Erro (não foi ao Omie) para o reenvio; item COM estrutura ainda vai para a fila de OP (Pendente); nada entra no ledger próprio.
      const gab = await entradaDoGabarito(v, await lojaGabDoErp(l.erpId))
      const movsLedger = await movimentosNoIntervalo(l.erpId, v.antes.mov, v.depois.mov)
      conferir(l.rotulo, 'ERP › Movimentações', 'Omie bloqueado: nada no ledger próprio do ERP', '0', String(movsLedger.length))
      const espSaidas = new Map<string, number>(), espFila: string[] = []
      for (const g of gab) {
        if (g.servico) continue
        espSaidas.set(`${g.codigo}:${g.local}`, -Number(g.quantidade))
        const pe = (await q(erpDb, `select codigo_produto from public.produtos where loja_id = $1 and codigo = $2`, [l.erpId, g.codigo]))[0]
        const sem = pe ? (await q(erpDb, `select 1 from public.produto_sem_estrutura where loja_id = $1 and codigo_produto = $2`, [l.erpId, pe.codigo_produto]))[0] : null
        if (!sem) espFila.push(g.codigo)
      }
      const saidas = await q(erpDb, `select p.codigo, m.codigo_local_estoque l, m.quan, m.status from public.movimentos m join public.produtos p on p.loja_id = m.loja_id and p.codigo_produto = m.id_prod where m.loja_id = $1 and m.obs like $2`, [l.erpId, `%${v.pedidoId}%`])
      const obtSaidas = new Map<string, number>(saidas.map((x) => [`${x.codigo}:${x.l}`, Number(x.quan)]))
      conferir(l.rotulo, 'ERP › Movimentações (espelho do Omie)', 'saídas da venda (item x local x quantidade)', [...espSaidas].sort().map(([k, x]) => `${k}=${x}`).join(', '), [...obtSaidas].sort().map(([k, x]) => `${k}=${x}`).join(', '))
      conferir(l.rotulo, 'ERP › Movimentações (espelho do Omie)', 'nenhuma saída marcada Concluido com o Omie bloqueado', '0', String(saidas.filter((x) => x.status === 'Concluido').length))
      const fila = await q(erpDb, `select tipo, status from public.vendas_integracao_fila where loja_id = $1 and ref = $2`, [l.erpId, v.pedidoId])
      conferir(l.rotulo, 'ERP › Fila do Omie', 'OPs na fila (itens com estrutura), todas Pendente', `${espFila.length} Pendente`, `${fila.length} ${[...new Set(fila.map((x) => x.status))].join('/') || 'Pendente'}`)
      // ticket 34 (F-09): com o Omie bloqueado a saída fica `Erro` e a OP na fila no ERP: o Vendas NÃO pode dizer `ok` (antes dizia, e a venda sumia do ERP). Fica `incerto` até o ERP concluir.
      conferir(l.rotulo, 'Vendas › Integrações › Baixas', 'outbox da baixa com a saída/OP ainda pendentes no ERP: nunca ok', 'incerto', String(b?.status), b?.ultimo_erro ?? undefined)
    }
    if (l.nota) {
      const est = sim.estado
      conferir(l.rotulo, 'Simulador de SEFAZ', 'NFC-e autorizada no simulador', '1', String(est.notas.size - notas0))
      const n = (await q(vendas, `select id, status, chave_acesso from public.fiscal_notas where order_id = $1 order by created_at desc limit 1`, [v.pedidoId]))[0]
      conferir(l.rotulo, 'Vendas › Notas fiscais', 'nota no Vendas', 'autorizada', String(n?.status))
      const s = n ? est.notas.get(n.chave_acesso) : undefined
      conferir(l.rotulo, 'Simulador de SEFAZ', 'o simulador recebeu a mesma chave', 'sim', s ? 'sim' : 'não')
      if (s) conferir(l.rotulo, 'Simulador de SEFAZ', 'vNF no simulador x total pago', v.total.toFixed(2), Number(s.vNF).toFixed(2))
      const fr = (await q(erpDb, `select nota_status, nota_chave from public.vendas_proprio where loja_id = $1 and pedido_ref = $2`, [l.erpId, v.pedidoId]))[0]
      if (fr) conferir(l.rotulo, 'ERP › Faturamento', 'nota ligada à venda no ERP (chave)', String(n?.chave_acesso), String(fr.nota_chave ?? 'ausente'), `nota_status=${fr.nota_status}`)
    }
  }
}

// ---------- fase queda ----------
async function faseQueda(zz: Cfg) {
  nota('--- queda do ERP (ZZ) ---')
  const lojaId = (await q(vendas, `select id from public.stores where slug = $1`, [zz.slug]))[0].id
  const itens = await escolherProdutos(zz, 1, 1)
  const gabLoja = await lojaGabDoErp(zz.erpId)
  // (a) ERP derrubado: conexão recusada = nada chegou = `erro` (retentável), nunca `incerto`
  await matarErp()
  const va = await vender(zz, itens, { nota: false })
  if (va) {
    const b = await baixaDoVendas(va.pedidoId)
    conferir(zz.rotulo, 'Vendas › Integrações › Baixas', 'ERP derrubado: outbox da venda', 'erro', String(b?.status), b?.ultimo_erro ?? undefined)
    const retentavel = ((b?.resultado ?? []) as any[]).every((r) => r?.retentavel === true)
    conferir(zz.rotulo, 'Vendas › Integrações › Baixas', 'ERP derrubado: todos os itens retentáveis (nada chegou ao ERP)', 'sim', retentavel ? 'sim' : 'não')
    await subirErp()
    await aquecerErp()
    nota('ERP religado; esperando o job de reenvio (intervalo curto)')
    const ok = await ate(async () => { if (!ouvinte(PORTA_ERP_LOCAL).length) { nota('AVISO: o ERP local sumiu durante a espera do job; religando'); await subirErp() } const x = await baixaDoVendas(va.pedidoId); return x?.status === 'ok' ? x : null }, 300000, 3000) // o reenvio respeita a espera da regra (2 min depois da falha)
    conferir(zz.rotulo, 'Vendas › Integrações › Baixas', 'job reenviou o que era seguro: outbox da venda', 'ok', ok ? 'ok' : String((await baixaDoVendas(va.pedidoId))?.status))
    await dormir(25000) // mais de dois ciclos do job: nada pode ser reenviado de novo
    va.antes = { mov: va.antes.mov, op: va.antes.op }; va.depois = await pontoErp(zz.erpId)
    await conferirBaixaProprio(va, 'queda (erro, reenviada pelo job)')
    void gabLoja
  }
  // (b) ERP congelado no meio (SIGSTOP): sem resposta = `incerto` (pode ter gravado). O job NÃO reenvia; ao descongelar a baixa existe UMA vez só.
  await aquecerErp()
  const pids = ouvinte(PORTA_ERP_LOCAL)
  for (const pid of pids) { try { process.kill(Number(pid), 'SIGSTOP') } catch {} }
  const vb = await vender(zz, await escolherProdutos(zz, 1, 1, new Set(itens.map((i) => i.prod.omie_codigo))), { nota: false })
  for (const pid of pids) { try { process.kill(Number(pid), 'SIGCONT') } catch {} }
  if (vb) {
    const b = await baixaDoVendas(vb.pedidoId)
    conferir(zz.rotulo, 'Vendas › Integrações › Baixas', 'ERP congelado no meio: outbox da venda', 'incerto', String(b?.status), b?.ultimo_erro ?? undefined)
    await dormir(30000)
    const b2 = await baixaDoVendas(vb.pedidoId)
    conferir(zz.rotulo, 'Vendas › Integrações › Baixas', 'o job não reenviou o incerto (tentativas iguais)', String(b?.tentativas), String(b2?.tentativas))
    vb.depois = await pontoErp(zz.erpId)
    // Incerto = pode ter gravado ou não. Aceitável: nada gravado (a conexão abortada do Vendas derruba o pedido no ERP; o gerente confere e reenvia à mão)
    // ou gravado UMA vez só, certo. Nunca parcial nem em dobro.
    const gravados = (await movimentosNoIntervalo(zz.erpId, vb.antes.mov, vb.depois.mov)).length
    if (gravados === 0) nota('[ZZ] incerto: o ERP não gravou nada (pedido abortado com a conexão); fica para o gerente conferir/reenviar')
    else await conferirBaixaProprio(vb, 'queda (incerto: a baixa chegou depois, uma vez só)')
  }
  void lojaId
}


// ---------- fase incerto (ticket 34: F-08 e F-09) ----------
// Um "ERP de mentirinha" (proxy local, só nesta fase) fica entre o Vendas e o ERP local e reproduz o que aconteceu no Sertão. A trava de saída do Vendas só aceita o ERP em 127.0.0.1:3107,
// então o proxy ocupa a 3107 e o ERP de verdade sobe em 127.0.0.1:3111 só durante a fase (no fim o robô desfaz e religa o ERP na 3107):
//   gateway502       : o ERP PROCESSA o pedido, mas o Vendas recebe HTTP 502 (as 2 vendas de 05/11)
//   gateway502-nada  : o 502 vem sem o pedido ter chegado ao ERP
//   demora           : o ERP processa, mas a resposta passa do prazo do Vendas (a venda de 01/11)
//   demora-nada      : a conexão fica pendurada e o pedido nunca chega ao ERP
//   sem-saida        : o ERP responde 200 com a OP feita mas a saída NÃO concluída (as vendas de 17/11 e 21/11: o Vendas dizia ok)
// Regra em palavras: (1) na hora a baixa NUNCA fica `ok`; (2) depois o job confere no ERP: o que o ERP processou vira ok, o que provadamente não chegou é reenviado UMA vez;
// (3) o ERP nunca fica com a venda em dobro (um registro do pedido e a saída líquida uma vez só).
const PORTA_ERP_REAL_INCERTO = 3111
type ModoProxy = 'passa' | 'gateway502' | 'gateway502-nada' | 'demora' | 'demora-nada' | 'sem-saida'
let modoProxy: ModoProxy = 'passa'
async function subirErpRealNaPortaAlternativa() {
  const pidsAlt = () => ouvinte(PORTA_ERP_REAL_INCERTO)
  if (!pidsAlt().length) {
    const logf = fs.openSync(path.join(SAIDA, 'erp-dev-incerto.log'), 'w')
    spawn('npx', ['next', 'dev', '-p', String(PORTA_ERP_REAL_INCERTO), '-H', '127.0.0.1'], { cwd: RAIZ_ERP, detached: true, stdio: ['ignore', logf, logf] }).unref()
  }
  if (!(await esperarHttp(`http://127.0.0.1:${PORTA_ERP_REAL_INCERTO}/`, 120000))) sair('o ERP local não subiu na porta alternativa da fase incerto')
  // compila as rotas antes de vender (a 1ª chamada do next dev é lenta): chave inválida = 401
  for (const [metodo, rota] of [['POST', '/api/integracao/ordem-producao'], ['GET', '/api/integracao/ordem-producao/status?pedidoRef=x']] as const) {
    const ok = await ate(async () => { try { const r = await fetch(`http://127.0.0.1:${PORTA_ERP_REAL_INCERTO}${rota}`, { method: metodo, headers: { Authorization: 'Bearer sondagem-do-robo', 'Content-Type': 'application/json' }, body: metodo === 'POST' ? JSON.stringify({ itens: [{ codigo: 'x', quantidade: 1 }] }) : undefined, signal: AbortSignal.timeout(90000) }); return r.status === 401 } catch { return false } }, 180000, 2000)
    if (!ok) sair(`a rota ${rota} do ERP (porta alternativa) não respondeu 401 à sondagem`)
  }
}
/** O `next dev` do ERP às vezes sai sozinho no meio (aviso de atualização do Next): religa antes de cada passo que precisa dele. */
async function garantirErpRealNaPortaAlternativa() {
  if (ouvinte(PORTA_ERP_REAL_INCERTO).length) { try { await fetch(`http://127.0.0.1:${PORTA_ERP_REAL_INCERTO}/api/integracao/ordem-producao/status?pedidoRef=x`, { headers: { Authorization: 'Bearer sondagem-do-robo' }, signal: AbortSignal.timeout(20000) }); return } catch { /* travado: derruba e religa */ } }
  nota('AVISO: o ERP local da porta alternativa saiu durante a fase incerto; religando')
  await derrubarErpRealDaPortaAlternativa()
  await subirErpRealNaPortaAlternativa()
}
async function derrubarErpRealDaPortaAlternativa() {
  sh('pkill', ['-f', `next dev -p ${PORTA_ERP_REAL_INCERTO}`])
  for (const pid of ouvinte(PORTA_ERP_REAL_INCERTO)) { try { process.kill(Number(pid), 'SIGKILL') } catch {} }
  await ate(async () => ouvinte(PORTA_ERP_REAL_INCERTO).length === 0, 15000)
}
async function iniciarProxyErp() {
  const srv = http.createServer(async (req, res) => {
    try {
      const partes: Buffer[] = []; for await (const c of req) partes.push(c as Buffer)
      const corpo = Buffer.concat(partes)
      const ehEnvio = req.method === 'POST' && (req.url ?? '').split('?')[0].endsWith('/ordem-producao')
      const modo: ModoProxy = ehEnvio ? modoProxy : 'passa'
      const encaminhar = () => fetch(`http://127.0.0.1:${PORTA_ERP_REAL_INCERTO}${req.url}`, { method: req.method, headers: { 'content-type': String(req.headers['content-type'] ?? 'application/json'), authorization: String(req.headers.authorization ?? '') }, body: req.method === 'GET' ? undefined : corpo, signal: AbortSignal.timeout(170000) })
      if (modo === 'gateway502-nada') { res.writeHead(502, { 'content-type': 'text/html' }); res.end('<html>502 Bad Gateway</html>'); return }
      if (modo === 'demora-nada') { await dormir(30000); res.destroy(); return }
      const r = await encaminhar()
      const txt = await r.text()
      if (modo === 'gateway502') { res.writeHead(502, { 'content-type': 'text/html' }); res.end('<html>502 Bad Gateway</html>'); return }
      if (modo === 'demora') { await dormir(30000); res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(txt); return }
      if (modo === 'sem-saida') {
        const j = JSON.parse(txt)
        j.resultados = (j.resultados ?? []).map((x: any) => ({ ...x, ok: true, op: 'criada', baixa: 'Erro' }))
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); return
      }
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' }); res.end(txt)
    } catch { res.destroy() /* o proxy do robô só simula a falha: conexão derrubada = o Vendas vê erro de rede */ }
  })
  await new Promise<void>((ok) => srv.listen(PORTA_ERP_LOCAL, '127.0.0.1', ok))
  return srv
}
/** Recua no tempo o envio da baixa (só na cópia local): o job só confere incerto com mais de 10 min e prova "não chegou" com margem de relógio de 5 min. */
async function envelhecerBaixa(pedidoId: string, minutos: number) {
  const iso = new Date(Date.now() - minutos * 60000).toISOString()
  await vendas.query(`update public.integracao_baixas set updated_at = now() - make_interval(mins => $2), iniciada_em = now() - make_interval(mins => $2), proxima_tentativa = now() - interval '1 minute',
    resultado = coalesce((select jsonb_agg(case when jsonb_typeof(e) = 'object' then e || jsonb_build_object('enviadoEm', $3::text) else e end order by o) from jsonb_array_elements(resultado) with ordinality t(e, o)), '[]'::jsonb) where order_id = $1`, [pedidoId, minutos, iso])
}
async function faseIncerto(zz: Cfg) {
  nota('--- baixa incerta: 502, demora e resposta sem saída (ZZ) ---')
  const lojaId = (await q(vendas, `select id from public.stores where slug = $1`, [zz.slug]))[0].id
  // o ERP só prova "o envio não chegou" se registrava pedidos antes e depois do envio: um registro antigo (só na cópia local do ERP) faz o papel do "primeiro registro"
  await erpDb.query(`insert into public.venda_integracao_pedidos (loja_id, pedido_ref, itens, modo, recebido_em, concluido_em, resultados) select $1, 'robo-marco-antigo-incerto', '{}', 'proprio', now() - interval '2 days', now() - interval '2 days', '[]'::jsonb where not exists (select 1 from public.venda_integracao_pedidos where loja_id = $1 and pedido_ref = 'robo-marco-antigo-incerto')`, [zz.erpId])
  await matarErp()
  await subirErpRealNaPortaAlternativa()
  const proxy = await iniciarProxyErp()
  const usados = new Set<string>()
  const cenarios: { modo: ModoProxy; rotulo: string }[] = [
    { modo: 'passa', rotulo: 'controle (sem defeito)' },
    { modo: 'gateway502', rotulo: 'HTTP 502 com o ERP tendo processado' },
    { modo: 'gateway502-nada', rotulo: 'HTTP 502 sem o pedido chegar ao ERP' },
    { modo: 'demora', rotulo: 'resposta demora além do prazo, ERP processou' },
    { modo: 'demora-nada', rotulo: 'conexão pendurada, pedido nunca chegou ao ERP' },
    { modo: 'sem-saida', rotulo: 'ERP responde 200 sem a saída concluída' },
  ]
  try {
    for (const c of cenarios) {
      const itens = await escolherProdutos(zz, 1, 1, usados)
      if (itens.length < 2) { falhas.push({ tipo: 'tela-vazia', gravidade: 2, loja: zz.rotulo, cargo: 'robô', tamanho: '-', tela: 'Vendas', passo: `escolher produtos (${c.modo})`, esperado: '2 produtos novos', mostrado: String(itens.length), print: '' }); continue }
      for (const i of itens) usados.add(i.prod.omie_codigo)
      await garantirErpRealNaPortaAlternativa()
      modoProxy = c.modo
      const v = await vender(zz, itens, { nota: false })
      modoProxy = 'passa'
      if (!v) continue
      const rot = `${c.modo}`
      await ate(async () => { const b = await baixaDoVendas(v.pedidoId); return b && b.status !== 'pending' }, 30000)
      const b = await baixaDoVendas(v.pedidoId)
      nota(`[ZZ] ${rot}: ${c.rotulo}; outbox na hora = ${b?.status} (${String(b?.ultimo_erro ?? '').slice(0, 110)})`)
      if (c.modo === 'passa') { conferir(zz.rotulo, 'Vendas › Integrações › Baixas', `${rot}: ERP sadio = ok`, 'ok', String(b?.status)); }
      else conferir(zz.rotulo, 'Vendas › Integrações › Baixas', `${rot}: na hora a baixa nunca é ok (${c.rotulo})`, 'incerto ou erro', ['incerto', 'erro'].includes(String(b?.status)) ? 'incerto ou erro' : String(b?.status), b?.ultimo_erro ?? undefined)
      if (c.modo === 'passa') { v.depois = await pontoErp(zz.erpId); await conferirBaixaProprio(v, `${rot} (uma vez só)`); continue }
      await dormir(15000) // o ERP termina o que estava em andamento (demora: o proxy segura a resposta 30 s)
      await garantirErpRealNaPortaAlternativa()
      await envelhecerBaixa(v.pedidoId, 40)
      const fim = await ate(async () => { const x = await baixaDoVendas(v.pedidoId); return x?.status === 'ok' ? x : null }, 150000, 3000)
      const x = await baixaDoVendas(v.pedidoId)
      conferir(zz.rotulo, 'Vendas › Integrações › Baixas', `${rot}: o job conferiu no ERP e a baixa fechou ok`, 'ok', fim ? 'ok' : String(x?.status), x?.ultimo_erro ?? undefined)
      const regs = await q(erpDb, `select count(*) n from public.venda_integracao_pedidos where loja_id = $1 and pedido_ref = $2`, [zz.erpId, v.pedidoId])
      // gateway502/demora: o ERP recebeu UMA vez e o Vendas não reenviou; os "nada": chegou UMA vez só, no reenvio depois da prova
      conferir(zz.rotulo, 'ERP › Registro de pedidos', `${rot}: o ERP recebeu o pedido uma vez só (sem reenvio em dobro)`, '1', String(regs[0].n))
      v.depois = await pontoErp(zz.erpId)
      await conferirBaixaProprio(v, `${rot} (uma vez só)`)
    }
  } finally {
    modoProxy = 'passa'
    proxy.closeAllConnections(); await new Promise((ok) => proxy.close(() => ok(null)))
    await derrubarErpRealDaPortaAlternativa()
    await subirErp(); await aquecerErp()
  }
}

// ---------- fase estorno ----------
const saldoDe = async (erpId: number, codigos: string[]) => {
  const r = await q(erpDb, `select p.codigo, m.codigo_local_estoque l, sum(m.quantidade) s from public.estoque_movimentos m join public.produtos p on p.loja_id = m.loja_id and p.codigo_produto = m.codigo_produto where m.loja_id = $1 and p.codigo = any($2) group by 1,2 order by 1,2`, [erpId, codigos])
  return new Map<string, number>(r.map((x) => [`${x.codigo}:${x.l}`, Number(x.s)] as [string, number]))
}
const mesmoSaldo = (a: Map<string, number>, b: Map<string, number>) => [...new Set([...a.keys(), ...b.keys()])].every((k) => Math.abs((a.get(k) ?? 0) - (b.get(k) ?? 0)) < 1e-9)
const mapaTexto = (m: Map<string, number>) => [...m].map(([k, v]) => `${k}=${v}`).join(', ')

/** ticket 29 (migration 197): quem cancela é provado pelo token do login do dono (a senha vem da própria cópia local). */
async function donoDaLoja(lojaId: string) {
  const dono = (await q(vendas, `select id, email, password from public.store_users where store_id = $1 and role = 'owner' limit 1`, [lojaId]))[0] ?? (await q(vendas, `select id, email, password from public.store_users where store_id = $1 limit 1`, [lojaId]))[0]
  const login = dono ? await rpc('authenticate_store_user_secure', { p_email: dono.email, p_password: dono.password, p_store_id: lojaId }) : null
  return { dono, tokenDono: (login?.corpo?.token ?? null) as string | null }
}
const cancelarItemDoPedido = async (lojaId: string, itemId: string, acao: 'cancelar_item' | 'cancelar_pedido' = 'cancelar_item') => {
  const { dono, tokenDono } = await donoDaLoja(lojaId)
  return rpc('cancel_order_item_v2', { p_item_id: itemId, p_operator_user_id: dono?.id ?? null, p_operator_name: 'Robô ERP ao vivo', p_reason: 'teste do robô', p_action: acao, p_token: tokenDono })
}
/** Chama o estorno do ERP direto (como o job faz), para provar que repetir não duplica. */
async function estornarNoErp(erpId: number, corpo: unknown) {
  const chave = (await q(erpDb, `select integracao_api_key k from public.lojas where id = $1`, [erpId]))[0].k
  const r = await fetch(`${ERP}/api/integracao/venda/estornar`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chave}` }, body: JSON.stringify(corpo), signal: AbortSignal.timeout(60000) })
  return { status: r.status, corpo: (await r.json().catch(() => null)) as any }
}
const saldoMais = (a: Map<string, number>, b: Map<string, string>) => { const o = new Map(a); for (const [k, v] of b) o.set(k, (o.get(k) ?? 0) + Number(v)); return o }
const esperaSaldo = (zz: Cfg, cods: string[], esperado: Map<string, number>, ms = 90000) => ate(async () => mesmoSaldo(esperado, await saldoDe(zz.erpId, cods)) ? true : null, ms, 1500)
async function faseEstorno(zz: Cfg) {
  nota('--- cancelamento e estorno (ZZ) ---')
  const lojaId = (await q(vendas, `select id from public.stores where slug = $1`, [zz.slug]))[0].id
  const itens = await escolherProdutos(zz, 1, 1)
  const cods = [...new Set(itens.flatMap((i) => [i.prod.omie_codigo, ...(i.ficha?.itens.map((x) => x.insumo) ?? [])]))]
  // (a) homologação: o código só cancela a nota (app/api/fiscal/cancelar: "homologação só cancela a nota"). Registrado como regra, com o saldo.
  const s0h = await saldoDe(zz.erpId, cods)
  const vh = await vender(zz, itens, { nota: true })
  if (vh) {
    await ate(async () => (await baixaDoVendas(vh.pedidoId))?.status === 'ok', 20000)
    const s1h = await saldoDe(zz.erpId, cods)
    const n = (await q(vendas, `select id from public.fiscal_notas where order_id = $1 and status = 'autorizada' limit 1`, [vh.pedidoId]))[0]
    if (n) {
      const c = await post(`${ORIGEM}/api/fiscal/cancelar`, { storeId: lojaId, notaId: n.id, justificativa: 'Cancelamento de teste do robo local, nota de simulador' })
      const s2h = await saldoDe(zz.erpId, cods)
      const voltou = mesmoSaldo(s0h, s2h)
      regras.push(`[ZZ] homologação: nota cancelada (cStat ${c.corpo?.cStat}), estorno=${JSON.stringify(c.corpo?.estorno)}; saldo antes ${mapaTexto(s0h)} | depois da venda ${mapaTexto(s1h)} | depois do cancelamento ${mapaTexto(s2h)}; saldo voltou: ${voltou ? 'sim' : 'NÃO'}. Regra do código (app/api/fiscal/cancelar/route.ts): só nota de PRODUÇÃO estorna a venda; em homologação só a nota é cancelada e a baixa fica no ERP.`)
      nota(`[ZZ] homologação: cancelou a nota; estorno=${JSON.stringify(c.corpo?.estorno)}; saldo voltou=${voltou}`)
    }
  }
  // (b) "produção" (só no simulador local): o estorno vai ao ERP e o saldo volta
  await vendas.query(`update public.store_fiscal_config set ambiente='producao', nfce_serie_producao=1 where store_id = $1`, [lojaId])
  try {
    const itensB = await escolherProdutos(zz, 1, 1, new Set(itens.map((i) => i.prod.omie_codigo)))
    const cods2 = [...new Set(itensB.flatMap((i) => [i.prod.omie_codigo, ...(i.ficha?.itens.map((x) => x.insumo) ?? [])]))]
    const sB0 = await saldoDe(zz.erpId, cods2)
    const v = await vender(zz, itensB, { nota: true })
    if (!v) return
    await ate(async () => (await baixaDoVendas(v.pedidoId))?.status === 'ok', 20000)
    const n = await ate(async () => (await q(vendas, `select id, ambiente from public.fiscal_notas where order_id = $1 and status = 'autorizada' limit 1`, [v.pedidoId]))[0] ?? null, 20000)
    conferir(zz.rotulo, 'Vendas › Notas fiscais', 'nota autorizada em ambiente "produção" (simulador local)', 'producao', String(n?.ambiente))
    const sB1 = await saldoDe(zz.erpId, cods2)
    await ate(async () => (await q(erpDb, `select 1 from public.vendas_proprio where loja_id = $1 and pedido_ref = $2`, [zz.erpId, v.pedidoId]))[0] ?? null, 30000)
    if (!n) return
    const c = await post(`${ORIGEM}/api/fiscal/cancelar`, { storeId: lojaId, notaId: n.id, justificativa: 'Cancelamento de teste do robo local, nota de simulador' })
    nota(`[ZZ] cancelar (produção): HTTP ${c.status} ${JSON.stringify(c.corpo).slice(0, 300)}`)
    conferir(zz.rotulo, 'Vendas › Notas fiscais', 'cancelamento da nota estornou a venda', 'sim', c.corpo?.estorno?.estornada ? 'sim' : 'não', JSON.stringify(c.corpo?.estorno ?? null))
    await dormir(3000)
    const sB2 = await saldoDe(zz.erpId, cods2)
    const iguais = mesmoSaldo(sB0, sB2)
    const dif = [...new Set([...sB0.keys(), ...sB2.keys()])].filter((k) => (sB0.get(k) ?? 0) !== (sB2.get(k) ?? 0)).map((k) => `${k}: antes ${sB0.get(k) ?? 0}, depois da venda ${sB1.get(k) ?? 0}, depois do cancelamento ${sB2.get(k) ?? 0}`)
    conferir(zz.rotulo, 'ERP › Movimentações', 'saldo volta ao de antes da venda depois do estorno', 'igual', iguais ? 'igual' : 'diferente', dif.join('; '))
    const f = (await q(erpDb, `select cancelado from public.vendas_proprio where loja_id = $1 and pedido_ref = $2`, [zz.erpId, v.pedidoId]))[0]
    conferir(zz.rotulo, 'ERP › Faturamento', 'venda cancelada sai do faturamento do ERP (cancelado=true)', 'true', String(f?.cancelado))
    const ped = (await q(vendas, `select status from public.orders where id = $1`, [v.pedidoId]))[0]
    conferir(zz.rotulo, 'Vendas › Histórico', 'pedido cancelado no Vendas', 'canceled', String(ped?.status))
  } finally {
    await vendas.query(`update public.store_fiscal_config set ambiente='homologacao' where store_id = $1`, [lojaId])
  }
  // (c) item cancelado: depois de pago, o item pode ser cancelado? e o ERP fica sabendo?
  // UM item só (com ficha): cancelar o único item deixa o pedido sem nada vivo, então o saldo inteiro tem de voltar ao de antes (F-07)
  const itensI = await escolherProdutos(zz, 1, 0, new Set(itens.map((i) => i.prod.omie_codigo)))
  const codsI = [...new Set(itensI.flatMap((i) => [i.prod.omie_codigo, ...(i.ficha?.itens.map((x) => x.insumo) ?? [])]))]
  const antesVenda = await saldoDe(zz.erpId, codsI)
  const vi = await vender(zz, itensI, { nota: false })
  if (vi) {
    await ate(async () => (await baixaDoVendas(vi.pedidoId))?.status === 'ok', 20000)
    const { dono, tokenDono } = await donoDaLoja(lojaId)
    const item = (await q(vendas, `select id from public.order_items where order_id = $1 limit 1`, [vi.pedidoId]))[0]
    const antesI = await saldoDe(zz.erpId, codsI)
    const r = await rpc('cancel_order_item_v2', { p_item_id: item.id, p_operator_user_id: dono?.id ?? null, p_operator_name: 'Robô ERP ao vivo', p_reason: 'teste do robô', p_action: 'cancelar_item', p_token: tokenDono })
    const st = (await q(vendas, `select status from public.order_items where id = $1`, [item.id]))[0]
    await dormir(3000)
    const depoisI = await saldoDe(zz.erpId, codsI)
    const filaI = await q(vendas, `select status from public.integracao_estornos where order_id = $1`, [vi.pedidoId])
    nota(`[ZZ] item de mesa paga: RPC ${JSON.stringify(r.corpo)}; item=${st?.status}; saldo ERP antes ${mapaTexto(antesI)} | depois ${mapaTexto(depoisI)}`)
    // 207 (A6): item de mesa paga não cancela (estornar o pagamento antes); nada entra na fila de estorno e a baixa fica no ERP
    conferir(zz.rotulo, 'Vendas › Mesas', 'item de mesa paga: o Vendas recusa cancelar (A6, migration 207)', 'pago, item vivo, sem fila, saldo igual', `${r.corpo?.error ?? JSON.stringify(r.corpo)}, item ${st?.status === 'canceled' ? 'cancelado' : 'vivo'}, ${filaI.length ? `fila ${filaI.length}` : 'sem fila'}, saldo ${mesmoSaldo(antesI, depoisI) ? 'igual' : 'diferente'}`, `saldo antes da venda ${mapaTexto(antesVenda)}; depois da venda ${mapaTexto(antesI)}; depois da recusa ${mapaTexto(depoisI)}`)
  }
}


// ---------- ticket 33: item cancelado (F-07) e pedido cancelado (F-10) ----------
// O item é cancelado numa venda de BALCÃO paga e entregue (venderBalcao): desde a 207 (A6) o Vendas recusa cancelar item de mesa paga, e essa
// recusa é conferida na fase estorno. Roda na ZZ e nas lojas reais: ODARA (estoque próprio, mesmo caminho da ZZ) e Sertão (Omie, abaixo).
async function cancelamentoDeItem(l: Cfg) {
  nota(`--- cancelamentos no balcão: item parcial, item final e repetição (${l.rotulo}) ---`)
  const lojaId = (await q(vendas, `select id from public.stores where slug = $1`, [l.slug]))[0].id
  const itens = await escolherProdutos(l, 1, 1, new Set())
  if (itens.length < 2) { falhas.push({ tipo: 'tela-vazia', gravidade: 2, loja: l.rotulo, cargo: 'robô', tamanho: '-', tela: 'Vendas', passo: 'escolher 1 item com ficha e 1 sem ficha', esperado: '2 produtos', mostrado: String(itens.length), print: '' }); return }
  const [comFicha, semFicha] = itens
  const cods = [...new Set(itens.flatMap((i) => [i.prod.omie_codigo, ...(i.ficha?.itens.map((x) => x.insumo) ?? [])]))]
  const s0 = await saldoDe(l.erpId, cods)
  const v = await venderBalcao(l, itens)
  if (!v) return
  await ate(async () => (await baixaDoVendas(v.pedidoId))?.status === 'ok', 20000)
  const s1 = await saldoDe(l.erpId, cods)
  const gab = await entradaDoGabarito(v, await lojaGabDoErp(l.erpId))
  const soSem = saldoLiquido(movimentosEsperados(gab.filter((g) => g.codigo === semFicha.prod.omie_codigo)).map((e) => ({ codigo: e.codigo, local: e.local, quantidade: e.quantidade })))
  const linhas = await q(vendas, `select id, product_id from public.order_items where order_id = $1`, [v.pedidoId])
  const itemCom = linhas.find((x) => x.product_id === comFicha.prod.id), itemSem = linhas.find((x) => x.product_id === semFicha.prod.id)
  // (1) cancela o item COM ficha (o pedido segue com o outro): saldo = só o item sem ficha vendido
  const c1 = await cancelarItemDoPedido(lojaId, itemCom.id)
  nota(`[${l.rotulo}] cancelou o item com ficha: ${JSON.stringify(c1.corpo)}`)
  const esp1 = saldoMais(s0, soSem)
  const ok1 = await esperaSaldo(l, cods, esp1)
  const s2 = await saldoDe(l.erpId, cods)
  conferir(l.rotulo, 'ERP › Movimentações', 'item com ficha cancelado (pedido segue com o outro): o saldo fica só com o item que ficou', 'igual', ok1 ? 'igual' : 'diferente', `antes da venda ${mapaTexto(s0)}; depois da venda ${mapaTexto(s1)}; depois do cancelamento ${mapaTexto(s2)}; esperado ${mapaTexto(esp1)}`)
  // (2) cancela o último item: o saldo volta ao de antes da venda
  const c2 = await cancelarItemDoPedido(lojaId, itemSem.id)
  nota(`[${l.rotulo}] cancelou o último item: ${JSON.stringify(c2.corpo)}`)
  const ok2 = await esperaSaldo(l, cods, s0)
  const s3 = await saldoDe(l.erpId, cods)
  conferir(l.rotulo, 'ERP › Movimentações', 'último item cancelado: o saldo volta ao de antes da venda', 'igual', ok2 ? 'igual' : 'diferente', `antes da venda ${mapaTexto(s0)}; depois do último cancelamento ${mapaTexto(s3)}`)
  // (3) estorno repetido (como o job faria se a resposta se perdesse): parcial e inteiro, o saldo não muda
  const r1 = await estornarNoErp(l.erpId, { pedidoRef: v.pedidoId, estornoRef: itemCom.id, itens: [{ codigo: comFicha.prod.omie_codigo, quantidade: comFicha.qtd }] })
  const r2 = await estornarNoErp(l.erpId, { pedidoRef: v.pedidoId })
  const r3 = await estornarNoErp(l.erpId, { pedidoRef: v.pedidoId })
  await dormir(1500)
  const s4 = await saldoDe(l.erpId, cods)
  nota(`[${l.rotulo}] estorno repetido: parcial HTTP ${r1.status} ${JSON.stringify(r1.corpo).slice(0, 160)}; inteiro HTTP ${r2.status}/${r3.status}`)
  conferir(l.rotulo, 'ERP › Movimentações', 'estorno repetido (parcial e da venda inteira) não duplica: o saldo continua o de antes da venda', 'igual', mesmoSaldo(s0, s4) ? 'igual' : 'diferente', `antes da venda ${mapaTexto(s0)}; depois de repetir ${mapaTexto(s4)}`)
  const fila = await q(vendas, `select tipo, status, tentativas from public.integracao_estornos where order_id = $1 order by created_at`, [v.pedidoId]).catch(() => [])
  conferir(l.rotulo, 'Vendas › Integrações', 'fila de estorno: 2 itens, todos ok', '2 ok', `${fila.length} ${[...new Set(fila.map((f) => f.status))].join('/') || 'sem fila'}`)
  nota(`[${l.rotulo}] saldos do balcão: antes da venda ${mapaTexto(s0)} | depois da venda ${mapaTexto(s1)} | depois do item com ficha ${mapaTexto(s2)} (esperado ${mapaTexto(esp1)}) | depois do último ${mapaTexto(s3)} | fila ${fila.map((f) => `${f.tipo}:${f.status}`).join(', ')}`)
}

/**
 * Sertão (loja Omie, Omie bloqueado na cópia local): o item cancelado entra na fila de estorno, mas o estorno de ITEM não existe em loja Omie
 * (o ERP responde parcial_nao_suportado e o Vendas marca `manual`, para o gerente conferir no Omie). Com o Omie bloqueado a baixa fica `incerto`,
 * então a linha espera a baixa. Em nenhum caso vira `ok` sozinha nem escreve no Omie.
 */
async function cancelamentoDeItemOmie(l: Cfg) {
  nota(`--- cancelamento de item no balcão (${l.rotulo}, loja Omie) ---`)
  const lojaId = (await q(vendas, `select id from public.stores where slug = $1`, [l.slug]))[0].id
  const itens = await escolherProdutos(l, 0, 2, new Set())
  if (itens.length < 2) { falhas.push({ tipo: 'tela-vazia', gravidade: 2, loja: l.rotulo, cargo: 'robô', tamanho: '-', tela: 'Vendas', passo: 'escolher 2 itens', esperado: '2 produtos', mostrado: String(itens.length), print: '' }); return }
  const v = await venderBalcao(l, itens)
  if (!v) return
  const b = await ate(async () => { const x = await baixaDoVendas(v.pedidoId); return x && x.status !== 'pending' ? x : null }, 20000)
  const saidas0 = await q(erpDb, `select count(*)::int n from public.movimentos where loja_id = $1 and obs like $2`, [l.erpId, `%${v.pedidoId}%`])
  const item = (await q(vendas, `select id from public.order_items where order_id = $1 and product_id = $2`, [v.pedidoId, itens[0].prod.id]))[0]
  const c = await cancelarItemDoPedido(lojaId, item.id)
  nota(`[${l.rotulo}] baixa=${b?.status}; cancelou um item do balcão: ${JSON.stringify(c.corpo)}`)
  conferir(l.rotulo, 'Vendas › Balcão', 'item de balcão pago (depois da baixa) cancela', 'true', String(c.corpo?.success))
  const fila = await ate(async () => { const f = await q(vendas, `select tipo, status, ultimo_erro from public.integracao_estornos where order_id = $1`, [v.pedidoId]); return f.length && f.every((x) => x.status !== 'pending' || x.ultimo_erro) ? f : null }, 30000, 1500)
    ?? await q(vendas, `select tipo, status, ultimo_erro from public.integracao_estornos where order_id = $1`, [v.pedidoId])
  conferir(l.rotulo, 'Vendas › Integrações', 'fila de estorno da loja Omie: 1 item, nunca ok sozinho', '1 item, não ok', `${fila.length} ${[...new Set(fila.map((f) => f.tipo))].join('/')}, ${fila.some((f) => f.status === 'ok') ? 'ok' : 'não ok'}`, fila.map((f) => `${f.status}: ${String(f.ultimo_erro ?? '').slice(0, 120)}`).join('; '))
  nota(`[${l.rotulo}] fila de estorno: ${fila.map((f) => `${f.tipo}:${f.status} (${String(f.ultimo_erro ?? '').slice(0, 120)})`).join('; ')}`)
  const r = await estornarNoErp(l.erpId, { pedidoRef: v.pedidoId, estornoRef: item.id, itens: [{ codigo: itens[0].prod.omie_codigo, quantidade: itens[0].qtd }] })
  conferir(l.rotulo, 'ERP › Integração', 'estorno de item em loja Omie: o ERP recusa (parcial_nao_suportado) sem chamar o Omie', 'true', String(r.corpo?.parcial_nao_suportado), JSON.stringify(r.corpo).slice(0, 200))
  const saidas1 = await q(erpDb, `select count(*)::int n from public.movimentos where loja_id = $1 and obs like $2`, [l.erpId, `%${v.pedidoId}%`])
  conferir(l.rotulo, 'ERP › Movimentações (espelho do Omie)', 'cancelar o item não mexe nas saídas da venda no espelho do Omie', String(saidas0[0].n), String(saidas1[0].n))
}

async function faseCancelamentos(zz: Cfg, odara: Cfg | null, sertao: Cfg | null) {
  await cancelamentoDeItem(zz)
  if (odara) await cancelamentoDeItem(odara)
  if (sertao) await cancelamentoDeItemOmie(sertao)

  if (!odara) return
  nota('--- pedido cancelado (ODARA, F-10) ---')
  const lojaO = (await q(vendas, `select id from public.stores where slug = $1`, [odara.slug]))[0].id
  const itensO = await escolherProdutos(odara, 1, 1)
  if (!itensO.length) return
  const codsO = [...new Set(itensO.flatMap((i) => [i.prod.omie_codigo, ...(i.ficha?.itens.map((x) => x.insumo) ?? [])]))]
  const o0 = await saldoDe(odara.erpId, codsO)
  const vo = await vender(odara, itensO, { nota: false })
  if (!vo) return
  await ate(async () => (await baixaDoVendas(vo.pedidoId))?.status === 'ok', 20000)
  const o1 = await saldoDe(odara.erpId, codsO)
  // o pedido é cancelado (orders.status = 'canceled', como nos caminhos de cancelamento do Vendas); os itens ficam como estão
  await vendas.query(`update public.orders set status = 'canceled' where id = $1`, [vo.pedidoId])
  const okO = await esperaSaldo(odara, codsO, o0)
  const o2 = await saldoDe(odara.erpId, codsO)
  conferir(odara.rotulo, 'ERP › Movimentações', 'venda cancelada no ODARA: a saída é estornada e o saldo volta ao de antes', 'igual', okO ? 'igual' : 'diferente', `antes da venda ${mapaTexto(o0)}; depois da venda ${mapaTexto(o1)}; depois do cancelamento ${mapaTexto(o2)}`)
  await estornarNoErp(odara.erpId, { pedidoRef: vo.pedidoId })
  await dormir(1500)
  const o3 = await saldoDe(odara.erpId, codsO)
  conferir(odara.rotulo, 'ERP › Movimentações', 'estorno repetido da venda cancelada não duplica', 'igual', mesmoSaldo(o0, o3) ? 'igual' : 'diferente', `antes da venda ${mapaTexto(o0)}; depois de repetir ${mapaTexto(o3)}`)
  void lojaO
}


// ---------- fase nota (ticket 35: F-11 chave da nota no faturamento e F-12 envio ao Omie que ficou vazio) ----------
async function faseNota(zz: Cfg) {
  nota('--- nota autorizada depois do fechamento e envio ao Omie vazio (ZZ) ---')
  const itens = await escolherProdutos(zz, 1, 0)
  if (!itens.length) { falhas.push({ tipo: 'tela-vazia', gravidade: 2, loja: zz.rotulo, cargo: 'robô', tamanho: '-', tela: 'Vendas', passo: 'escolher produtos do cenário da nota', esperado: 'produtos vendáveis ligados ao ERP', mostrado: 'nenhum', print: '' }); return }
  // F-11: o fechamento chega ao ERP sem nota; a nota autoriza logo depois. O faturamento do ERP precisa acabar com a chave (o job do Vendas reenvia).
  const v = await vender(zz, itens, { nota: true, notaDepois: true })
  if (!v) return
  const n = await ate(async () => (await q(vendas, `select id, chave_acesso, status from public.fiscal_notas where order_id = $1 and status = 'autorizada' limit 1`, [v.pedidoId]))[0] ?? null, 60000)
  conferir(zz.rotulo, 'Vendas › Notas fiscais', 'nota autorizada depois do fechamento', 'autorizada', String(n?.status))
  if (n) {
    const fr = await ate(async () => { const r = (await q(erpDb, `select nota_chave, nota_status from public.vendas_proprio where loja_id = $1 and pedido_ref = $2`, [zz.erpId, v.pedidoId]))[0]; return r?.nota_chave ? r : null }, 90000, 3000)
    const atual = (await q(erpDb, `select nota_chave, nota_status from public.vendas_proprio where loja_id = $1 and pedido_ref = $2`, [zz.erpId, v.pedidoId]))[0]
    conferir(zz.rotulo, 'ERP › Faturamento', 'nota autorizada depois do fechamento chega ao faturamento (chave)', String(n.chave_acesso), String((fr ?? atual)?.nota_chave ?? 'ausente'), `nota_status=${(fr ?? atual)?.nota_status ?? 'vazio'}`)
  }

  // F-12: NFC-e autorizada com o envio ao Omie vazio (o envio roda depois da resposta e some se o servidor reinicia). O job tem de reenviar.
  // Loja de estoque próprio nunca fala com o Omie, então a ZZ vira "omie" só durante este passo (volta no finally); o ERP local não tem Omie
  // configurado e a cópia local não tem Storage (o XML da nota não existe): o job retoma a nota e grava o resultado (ignorada ou erro com o motivo). O que importa
  // aqui é o status deixar de ser vazio, ou seja, o envio foi retomado; o envio em si (XML vira payload) é provado no teste de unidade scripts/testes/omieReenvioNota.test.ts.
  const itens2 = await escolherProdutos(zz, 1, 0, new Set(itens.map((i) => i.prod.omie_codigo)))
  const v2 = await vender(zz, itens2.length ? itens2 : itens, { nota: true })
  if (!v2) return
  const n2 = await ate(async () => (await q(vendas, `select id, omie_status from public.fiscal_notas where order_id = $1 and status = 'autorizada' limit 1`, [v2.pedidoId]))[0] ?? null, 60000)
  if (!n2) { conferir(zz.rotulo, 'Vendas › Notas fiscais', 'nota autorizada para o teste do envio ao Omie', 'autorizada', 'sem nota'); return }
  const loja = (await q(vendas, `select id, stock_mode from public.stores where slug = $1`, [zz.slug]))[0]
  try {
    await vendas.query(`update public.fiscal_notas set omie_status = null, omie_erro = null, omie_em = null, xml_path = coalesce(xml_path, 'robo-local/sem-storage.xml'), created_at = created_at - interval '30 minutes' where id = $1`, [n2.id])
    await vendas.query(`update public.stores set stock_mode = 'omie' where id = $1`, [loja.id])
    const r = await ate(async () => { const x = (await q(vendas, `select omie_status, omie_erro from public.fiscal_notas where id = $1`, [n2.id]))[0]; return x?.omie_status ? x : null }, 60000, 3000)
    conferir(zz.rotulo, 'Vendas › Notas fiscais', 'nota autorizada com o envio ao Omie vazio é retomada pelo job', 'resultado gravado', r ? 'resultado gravado' : 'continua vazia', r ? `omie_status=${r.omie_status}${r.omie_erro ? `: ${String(r.omie_erro).slice(0, 120)}` : ''}` : undefined)
  } finally {
    await vendas.query(`update public.stores set stock_mode = $2 where id = $1`, [loja.id, loja.stock_mode]).catch(() => {})
  }
}

// ---------- execução ----------
let sim: Awaited<ReturnType<typeof iniciarSefazSimulada>> | null = null
try {
  const alvo = LOJAS.filter((l) => LOJAS_ALVO.has(l.chave))
  sim = await iniciarSefazSimulada()
  await prepararVendas(alvo)
  const precisaQueda = FASES.has('queda')
  const precisaEstorno = FASES.has('estorno')
  const precisaIncerto = FASES.has('incerto')
  const precisaNota = FASES.has('nota')
  // ciclo curto do job (a fila de estorno anda no mesmo ciclo da baixa); sem restringir a loja: o estorno cobre ZZ e ODARA
  const idZz = (await q(vendas, `select id from public.stores where slug = $1`, [LOJAS[0].slug]))[0].id
  const idsAlvo = (await q(vendas, `select id from public.stores where slug = any($1)`, [alvo.map((l) => l.slug)])).map((x) => x.id).join(',')
  // DISABLE_BAIXA_CONFERE_INCERTO=0: o job que confere o incerto no ERP (ticket 34) fica ligado só nesta rodada
  const retry = { DISABLE_BAIXA_RETRY: '0', DISABLE_FISCAL_RETRANSMISSAO: '0', DISABLE_BAIXA_CONFERE_INCERTO: '0', BAIXA_RETRY_SO_LOJA: idZz, ESTORNO_SO_LOJAS: idsAlvo }
  await garantirApps(precisaQueda || precisaIncerto ? { ...retry, BAIXA_RETRY_INTERVALO_MS: '10000', BAIXA_ESTOQUE_TIMEOUT_MS: '8000' } : precisaEstorno || precisaNota ? { ...retry, BAIXA_RETRY_INTERVALO_MS: '5000', BAIXA_ESTOQUE_TIMEOUT_MS: '60000' } : {}, true)
  if (FASES.has('lojas')) await faseLojas(sim, alvo)
  if (FASES.has('estorno') && LOJAS_ALVO.has('zz')) await faseEstorno(LOJAS[0])
  if (FASES.has('estorno') && LOJAS_ALVO.has('zz')) await faseCancelamentos(LOJAS[0], LOJAS_ALVO.has('odara') ? LOJAS[1] : null, LOJAS_ALVO.has('sertao') ? LOJAS[2] : null)
  if (precisaIncerto && LOJAS_ALVO.has('zz')) await faseIncerto(LOJAS[0])
  if (precisaNota && LOJAS_ALVO.has('zz')) await faseNota(LOJAS[0])
  if (precisaQueda && LOJAS_ALVO.has('zz')) await faseQueda(LOJAS[0])
} catch (e) {
  falhas.push({ tipo: 'erro-http-requisicao', gravidade: 2, loja: '-', cargo: 'robô', tamanho: '-', tela: '-', passo: 'execução do robô', esperado: 'rodar até o fim', mostrado: (e as Error).message.split('\n')[0], print: '' })
} finally {
  const o = ordenarFalhas(falhas)
  const md = `# Ticket 21: Vendas x simulador de SEFAZ x ERP local (${ID_RODADA})\n\n${o.length ? `## Falhas (${o.length})\n${o.map((f) => `- [gravidade ${f.gravidade}, ${f.tipo}] ${f.loja} › ${f.tela} › ${f.passo}: esperado ${f.esperado}; mostrado ${f.mostrado}`).join('\n')}\n\n` : '## Sem falhas\n\n'}${regras.length ? `## Regras do código observadas (não são falha)\n${regras.map((r) => `- ${r}`).join('\n')}\n\n` : ''}## Passos\n${log.map((l) => `- ${l}`).join('\n')}\n`
  fs.writeFileSync(path.join(SAIDA, 'erp-ao-vivo.md'), md)
  await sim?.parar().catch(() => {})
  await vendas.end().catch(() => {}); await erpDb.end().catch(() => {})
  console.log(`\n${o.length ? `${o.length} falha(s)` : 'sem falhas'}; relatório em ${path.relative(RAIZ, path.join(SAIDA, 'erp-ao-vivo.md'))}`)
  process.exit(o.length ? 1 : 0)
}
