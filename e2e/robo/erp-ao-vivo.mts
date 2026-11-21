// Robô do ticket 21: vendas REAIS da cópia local do Vendas (loja ZZ) com a NFC-e indo ao simulador local de SEFAZ (127.0.0.1:3109) e a baixa indo à cópia
// local do ERP (127.0.0.1:3107). Confere, contra o gabarito independente (erp-gabarito.ts), o que o ERP gravou (OP e movimentos de estoque) e o que o simulador recebeu
// (valor da nota, cancelamento). Diferenças NÃO são corrigidas: vão para a lista de falhas (ticket 25).
// Pré-requisitos (ver o fim deste cabeçalho): cópia do Vendas e do ERP de pé, `npm run robo:sefaz` ligado, .env.local com NTB_SEFAZ_SIMULADO e NTB_SEFAZ_SIMULADO_PFX,
// ZZ com certificado descartável, CSC falso e vínculo ao ERP local (store_ntb_estoque_secrets -> http://127.0.0.1:3107). Tudo só local; o resetar desfaz.
// Uso: npm run robo:erp   (saída em .local-data/robo/<rodada>/erp-ao-vivo.md)
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import pg from 'pg'
import { verificarTravaLocal } from './trava.ts'
import { lerEnvLocal, valorEnv, ORIGEM_API_LOCAL } from './base.ts'
import { conectar } from './conta-dados.ts'
import { movimentosEsperados, saldoLiquido, resolverLocal, type FichaGab, type LojaGab, type ItemVendaGab } from './erp-gabarito.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
const RAIZ_ERP = path.resolve(RAIZ, '..', 'erp-robo-teste-etapa1')
const sair = (m: string): never => { console.error(`ROBÔ RECUSOU RODAR: ${m}`); process.exit(2) }
const trava = verificarTravaLocal(RAIZ)
if (!trava.ok) sair(trava.motivo)
const ORIGEM = trava.origem
const ANON = valorEnv(lerEnvLocal(RAIZ) ?? '', 'NEXT_PUBLIC_SUPABASE_ANON_KEY') ?? sair('sem anon key')
if (valorEnv(lerEnvLocal(RAIZ) ?? '', 'NTB_SEFAZ_SIMULADO') !== 'http://127.0.0.1:3109') sair('.env.local sem NTB_SEFAZ_SIMULADO=http://127.0.0.1:3109')
const SIM = 'http://127.0.0.1:3109'
const ERP = 'http://127.0.0.1:3107'
const LOJA_ERP = 19 // ZZ na cópia do ERP
const ID_RODADA = process.env.ROBO_RODADA ?? new Date().toISOString().replace(/[:.]/g, '-')
const SAIDA = path.join(RAIZ, '.local-data', 'robo', ID_RODADA)
fs.mkdirSync(SAIDA, { recursive: true })
const log: string[] = []
const falhas: string[] = []
const nota = (m: string) => { log.push(m); console.log(m) }
const conferir = (passo: string, esperado: string, obtido: string) => {
  if (esperado === obtido) nota(`ok   ${passo}: ${obtido}`)
  else { falhas.push(`${passo}: esperado ${esperado}; obtido ${obtido}`); nota(`FALHA ${passo}: esperado ${esperado}; obtido ${obtido}`) }
}

async function rpc(nome: string, corpo: unknown) {
  const r = await fetch(`${ORIGEM_API_LOCAL}/rest/v1/rpc/${nome}`, { method: 'POST', headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })
  return { status: r.status, corpo: (await r.json().catch(() => null)) as any }
}
const post = async (url: string, corpo: unknown) => { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }); return { status: r.status, corpo: (await r.json().catch(() => null)) as any } }

// ---- conexões (só leitura no ERP) ----
const senhaErp = fs.readFileSync(path.join(RAIZ_ERP, '.local-data', 'env'), 'utf8').match(/^POSTGRES_PASSWORD=(.*)$/m)?.[1]?.trim() ?? sair('ERP local sem .local-data/env')
const erpDb = new pg.Pool({ host: '127.0.0.1', port: 54420, user: 'supabase_admin', password: senhaErp, database: 'postgres', max: 2, options: '-c default_transaction_read_only=on' })
const vendas = await conectar(RAIZ, true)
const q = async (db: pg.Pool, sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows

try {
  // simulador e apps de pé
  const est0 = await (await fetch(`${SIM}/__estado`).catch(() => sair('simulador de SEFAZ desligado (npm run robo:sefaz)'))).json() as any
  const notas0 = est0.notas.length
  if ((await fetch(`${ERP}/`, { redirect: 'manual' }).catch(() => null)) === null) sair('ERP local (3107) desligado')

  const zz = (await q(vendas, `select id, config from public.stores where slug like 'zz-%'`))[0]
  const lojaErp = (await q(erpDb, `select local_estoque_cozinha_codigo c, local_estoque_bar_codigo b, local_estoque_por_setor s, local_estoque_por_produto p from public.lojas where id = $1`, [LOJA_ERP]))[0]
  const lojaGab: LojaGab = { padrao: 8000000000019, cozinha: Number(lojaErp.c), bar: Number(lojaErp.b), porSetor: lojaErp.s, porProduto: lojaErp.p }

  // produtos do cenário: codigo do Vendas (omie_codigo) -> ficha lida do ERP direto (gabarito independente do código da baixa)
  const cenario: { codigo: string; qtd: number }[][] = [
    [{ codigo: '90017', qtd: 3 }, { codigo: '90018', qtd: 2 }], // Aperol (ficha de 3 insumos) + água (revenda)
    [{ codigo: '90020', qtd: 2 }, { codigo: '90027', qtd: 1 }], // batata (ficha) + caldo (ficha)
  ]
  const todosCodigos = [...new Set(cenario.flat().map((i) => i.codigo))]
  const prods = await q(vendas, `select id, name, price, omie_codigo, destination from public.products where store_id = $1 and omie_codigo = any($2)`, [zz.id, todosCodigos])
  const fichas = new Map<string, FichaGab | undefined>()
  const codErp = new Map<string, string>() // codigo (texto) -> codigo_produto do ERP
  for (const cod of todosCodigos) {
    const pe = (await q(erpDb, `select codigo_produto from public.produtos where loja_id = $1 and codigo = $2`, [LOJA_ERP, cod]))[0]
    if (!pe) { falhas.push(`produto ${cod} não existe no ERP local`); continue }
    codErp.set(cod, String(pe.codigo_produto))
    const f = (await q(erpDb, `select id, rendimento from public.fichas_tecnicas where loja_id = $1 and codigo_produto = $2 and ativa order by versao desc limit 1`, [LOJA_ERP, pe.codigo_produto]))[0]
    if (!f) { fichas.set(cod, undefined); continue }
    const its = await q(erpDb, `select p.codigo, i.quantidade_liquida l, i.fator_correcao f, i.perda_pct pc from public.ficha_tecnica_itens i join public.produtos p on p.loja_id = i.loja_id and p.codigo_produto = i.codigo_insumo where i.ficha_id = $1 order by i.ordem, i.id`, [f.id])
    fichas.set(cod, { rendimento: String(f.rendimento), itens: its.map((i) => ({ insumo: i.codigo, liquida: String(i.l), fator: String(i.f), perda: String(i.pc) })) })
  }

  const mesas = await q(vendas, `select t.id, t.number from public.tables t where t.store_id = $1 and t.status = 'available' and not exists (select 1 from public.orders o where o.table_id = t.id and o.status not in ('delivered','canceled')) order by t.number desc limit $2`, [zz.id, cenario.length])
  if (mesas.length < cenario.length) sair('ZZ sem mesas livres')

  const vendasFeitas: { movDe: number; movAte: number; opDe: number; opAte: number; pedidoId: string; mesa: number; total: number; itens: ItemVendaGab[]; notaId?: string; chave?: string }[] = []
  for (let v = 0; v < cenario.length; v++) {
    const mesa = mesas[v]
    const movDe = Number((await q(erpDb, `select coalesce(max(id),0) m from public.estoque_movimentos where loja_id = $1`, [LOJA_ERP]))[0].m)
    const opDe = Number((await q(erpDb, `select coalesce(max(id),0) m from public.ordens_producao_proprio where loja_id = $1`, [LOJA_ERP]))[0].m)
    const itens = cenario[v].map((i) => ({ ...i, prod: prods.find((p) => p.omie_codigo === i.codigo)! }))
    let total = 0
    for (const i of itens) {
      if (!i.prod) { falhas.push(`produto ${i.codigo} não existe na ZZ do Vendas`); continue }
      total += Math.round(Number(i.prod.price) * 100) * i.qtd
    }
    const payloadItens = itens.map((i) => ({ product_id: i.prod.id, quantity: i.qtd, notes: '', option_ids: [] as string[] }))
    const c = await rpc('create_order_secure', { p_table_id: mesa.id, p_store_id: zz.id, p_order_type: 'table', p_customer_name: null, p_items: payloadItens, p_added_by_role: 'garcom', p_added_by_name: 'Robô ERP ao vivo' })
    if (c.status >= 300) { falhas.push(`venda ${v + 1}: create_order_secure HTTP ${c.status}`); continue }
    // com a taxa de serviço da ZZ (10%) o total pago é o das contas; o RPC devolve o valor: paga o que o banco calculou
    const ped = (await q(vendas, `select id, total from public.orders where table_id = $1 and status = 'pending' order by created_at desc limit 1`, [mesa.id]))[0]
    const totalPago = Number(ped.total)
    const pg_ = await rpc('close_table_orders_secure', { p_table_id: mesa.id, p_payment_method: 'PIX', p_payment_details: { total: totalPago, methods: [{ method: 'PIX', amount: totalPago }], payment_id: crypto.randomUUID(), operador_nome: 'Robô ERP ao vivo', emitir_nota: true } })
    conferir(`venda ${v + 1} (mesa ${mesa.number}): fechamento`, '204', String(pg_.status))
    // o navegador do app chamaria as duas rotas ao fechar; o robô as chama como ele chamaria
    const emi = await post(`${ORIGEM}/api/fiscal/emitir`, { storeId: zz.id, orderId: ped.id })
    nota(`venda ${v + 1}: /api/fiscal/emitir HTTP ${emi.status} ${JSON.stringify(emi.corpo).slice(0, 220)}`)
    const op = await post(`${ORIGEM}/api/integracao/ordem-producao`, { orderId: ped.id })
    nota(`venda ${v + 1}: /api/integracao/ordem-producao HTTP ${op.status} ${JSON.stringify(op.corpo).slice(0, 300)}`)
    const movAte = Number((await q(erpDb, `select coalesce(max(id),0) m from public.estoque_movimentos where loja_id = $1`, [LOJA_ERP]))[0].m)
    const opAte = Number((await q(erpDb, `select coalesce(max(id),0) m from public.ordens_producao_proprio where loja_id = $1`, [LOJA_ERP]))[0].m)
    vendasFeitas.push({
      movDe, movAte, opDe, opAte, pedidoId: ped.id, mesa: mesa.number, total: totalPago,
      itens: itens.map((i) => ({ codigo: i.codigo, quantidade: String(i.qtd), local: resolverLocal(lojaGab, { codigo: i.codigo, destination: i.prod.destination }) ?? lojaGab.padrao!, ficha: fichas.get(i.codigo) })),
    })
  }

  // ---- 1) NFC-e: Vendas x simulador ----
  const est1 = await (await fetch(`${SIM}/__estado`)).json() as any
  conferir('simulador: notas autorizadas novas', String(vendasFeitas.length), String(est1.notas.length - notas0))
  for (const [i, vf] of vendasFeitas.entries()) {
    const n = (await q(vendas, `select id, status, chave_acesso, valor_total, motivo_erro, omie_status, omie_erro from public.fiscal_notas where order_id = $1 order by created_at desc limit 1`, [vf.pedidoId]))[0]
    conferir(`venda ${i + 1}: nota no Vendas`, 'autorizada', String(n?.status))
    if (n?.status !== 'autorizada') { nota(`   motivo: ${n?.motivo_erro ?? '(sem nota)'}`); continue }
    vf.notaId = n.id; vf.chave = n.chave_acesso
    const s = est1.notas.find((x: any) => x.chave === n.chave_acesso)
    conferir(`venda ${i + 1}: o simulador recebeu a mesma chave`, 'sim', s ? 'sim' : 'não')
    if (s) conferir(`venda ${i + 1}: vNF no simulador x total pago`, vf.total.toFixed(2), Number(s.vNF).toFixed(2))
    nota(`venda ${i + 1}: envio da nota ao ERP (omie_status=${n.omie_status}${n.omie_erro ? `, ${String(n.omie_erro).slice(0, 120)}` : ''})`)
  }

  // ---- 2) Baixa e OP no ERP: gabarito x ledger ----
  const esperadoTodos: { codigo: string; local: number; quantidade: string }[] = []
  for (const [i, vf] of vendasFeitas.entries()) {
    const ops = await q(erpDb, `select ref, codigo_produto, quantidade, local_consumo, local_destino from public.ordens_producao_proprio where loja_id = $1 and id > $2 and id <= $3`, [LOJA_ERP, vf.opDe, vf.opAte])
    const movs = await q(erpDb, `select m.tipo, m.origem, m.ref, p.codigo, m.codigo_local_estoque l, m.quantidade from public.estoque_movimentos m join public.produtos p on p.loja_id = m.loja_id and p.codigo_produto = m.codigo_produto where m.loja_id = $1 and m.id > $2 and m.id <= $3 order by m.id`, [LOJA_ERP, vf.movDe, vf.movAte])
    const esperado = movimentosEsperados(vf.itens)
    const esperadoSaldo = saldoLiquido(esperado.map((e) => ({ codigo: e.codigo, local: e.local, quantidade: e.quantidade })))
    const obtidoSaldo = saldoLiquido(movs.map((m) => ({ codigo: String(m.codigo), local: Number(m.l), quantidade: String(Number(m.quantidade)) })))
    conferir(`venda ${i + 1}: movimentos no ERP (quantidade)`, String(esperado.length), String(movs.length))
    conferir(`venda ${i + 1}: OPs no ERP (uma por prato com ficha)`, String(vf.itens.filter((x) => x.ficha).length), String(ops.length))
    for (const [k, v] of esperadoSaldo) conferir(`venda ${i + 1}: saldo líquido ${k}`, v, obtidoSaldo.get(k) ?? 'ausente')
    for (const k of obtidoSaldo.keys()) if (!esperadoSaldo.has(k)) conferir(`venda ${i + 1}: movimento inesperado ${k}`, 'nenhum', obtidoSaldo.get(k)!)
    esperadoTodos.push(...esperado)
  }
  nota(`resumo dos movimentos esperados: ${esperadoTodos.length}`)

  // ---- 3) Cancelamento da 1a nota: Vendas x simulador x estorno no ERP ----
  const v1 = vendasFeitas[0]
  if (v1?.notaId) {
    const canc = await post(`${ORIGEM}/api/fiscal/cancelar`, { storeId: zz.id, notaId: v1.notaId, justificativa: 'Cancelamento de teste do robo local, nota de simulador' })
    nota(`cancelamento: HTTP ${canc.status} ${JSON.stringify(canc.corpo).slice(0, 260)}`)
    const n = (await q(vendas, `select status from public.fiscal_notas where id = $1`, [v1.notaId]))[0]
    conferir('cancelamento: status da nota no Vendas', 'cancelada', String(n?.status))
    const est2 = await (await fetch(`${SIM}/__estado`)).json() as any
    conferir('cancelamento: o simulador registrou o evento 110111 (cStat 135)', 'sim', est2.eventos.some((e: any) => e.chave === v1.chave && e.tpEvento === '110111' && e.cStat === '135') ? 'sim' : 'não')
    conferir('cancelamento: a nota consta cancelada no simulador (consulta)', 'sim', est2.notas.find((x: any) => x.chave === v1.chave)?.cancelada ? 'sim' : 'não')
  }
} catch (e) {
  falhas.push(`erro do robô: ${(e as Error).message.split('\n')[0]}`)
} finally {
  const md = `# Ticket 21: Vendas x simulador de SEFAZ x ERP local (${ID_RODADA})\n\n${falhas.length ? `## Falhas (${falhas.length})\n${falhas.map((f) => `- ${f}`).join('\n')}\n\n` : '## Sem falhas\n\n'}## Passos\n${log.map((l) => `- ${l}`).join('\n')}\n`
  fs.writeFileSync(path.join(SAIDA, 'erp-ao-vivo.md'), md)
  await vendas.end().catch(() => {}); await erpDb.end().catch(() => {})
  console.log(`\n${falhas.length ? `${falhas.length} falha(s)` : 'sem falhas'}; relatório em ${path.relative(RAIZ, path.join(SAIDA, 'erp-ao-vivo.md'))}`)
  process.exit(falhas.length ? 1 : 0)
}
