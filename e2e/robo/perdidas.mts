// Robô do ticket 22: venda perdida no caminho (Vendas x ERP), SÓ LEITURA, em cima de DOIS DUMPS DA MESMA NOITE já baixados.
// NÃO fala com a produção nem com as cópias locais (Vendas 54430, ERP 54420): os dumps são restaurados à mão num Postgres DESCARTÁVEL (container novo, porta própria,
// apagado no fim) e este script só faz SELECT lá, em sessão read-only. Não corrige nada: a lista de falhas vai para o ticket 25.
//
// Uso (a senha do Postgres descartável vem do ambiente e nunca é impressa):
//   PERDIDAS_PG_SENHA=... PERDIDAS_PG_PORTA=54490 npx tsx e2e/robo/perdidas.mts \
//     --dump-vendas .local-data/dump/vendas-2026-11-21.dump --dump-erp .local-data/dump-erp/ntb-estoque-20261121.sql.gz [--dias 90] [--db-vendas vendas] [--db-erp erp]
// Saída (fora do git, em .local-data): .local-data/robo/perdidas-<data>/perdidas.md e perdidas.json
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'
import {
  conferirVenda, totaisPorLoja, ehFalha, compararMeses, conferirMesmaNoite, brl, mesSaoPaulo, pagoSemCortesiaCent, chaveDaConta,
  type VendaVendas, type EncontradoErp, type Resultado, type ItemEsperado, type Contexto, type Modo,
} from './perdidas-gabarito.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
function sair(m: string): never { console.error(`ROBÔ RECUSOU RODAR: ${m}`); process.exit(2) }
const arg = (nome: string, padrao?: string) => { const i = process.argv.indexOf(`--${nome}`); return i >= 0 ? process.argv[i + 1] : padrao }

const dumpVendas = arg('dump-vendas') ?? sair('falta --dump-vendas')
const dumpErp = arg('dump-erp') ?? sair('falta --dump-erp')
const dias = Number(arg('dias', '90'))
const senha = process.env.PERDIDAS_PG_SENHA ?? sair('falta PERDIDAS_PG_SENHA (senha do Postgres descartável)')
const porta = Number(process.env.PERDIDAS_PG_PORTA ?? 54490)
// Trava: só 127.0.0.1 e nunca as portas das cópias locais (54430 Vendas, 54420 ERP) nem a produção.
if ([54430, 54431, 54420, 54421, 54422, 5432].includes(porta)) sair(`a porta ${porta} é de uma cópia local ou da produção; use o Postgres descartável (ex.: 54490)`)

const noite = conferirMesmaNoite(dumpVendas, dumpErp)
if (!noite.ok) { console.error(`AVISO: ${noite.aviso}`); if (process.env.PERDIDAS_ACEITAR_NOITES_DIFERENTES !== '1') sair('dumps de noites diferentes (PERDIDAS_ACEITAR_NOITES_DIFERENTES=1 só para ensaio, e o relatório sairá marcado)') }

const abrir = (database: string) => {
  const p = new pg.Pool({ host: '127.0.0.1', port: porta, user: 'postgres', password: senha, database, max: 2, options: '-c default_transaction_read_only=on' })
  p.on('error', () => {})
  return p
}
const V = abrir(arg('db-vendas', 'vendas')!)
const E = abrir(arg('db-erp', 'erp')!)
const q = async (db: pg.Pool, sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows
const cent = (v: unknown) => Math.round(Number(v ?? 0) * 100)
const soDigitos = (s: unknown) => String(s ?? '').replace(/\D/g, '')

async function main() {
  // sessão só leitura de verdade? (a tentativa de escrita tem de falhar)
  for (const [nome, db] of [['vendas', V], ['erp', E]] as const) {
    let escreveu = true
    try { await db.query('create temp table _t_escrita_ (x int)') } catch { escreveu = false }
    if (escreveu) sair(`a sessão do ${nome} aceitou escrita: não é read-only`)
  }

  const fim = new Date((await q(V, `select max(created_at) m from public.orders`))[0].m)
  const desde = new Date(fim.getTime() - dias * 86400_000).toISOString()
  const marcoGlobal = new Date((await q(V, `select min(desde) m from public.integracao_baixas_marco`))[0].m).toISOString()
  console.log(`Janela: ${desde.slice(0, 10)} até ${fim.toISOString().slice(0, 10)} (${dias} dias). Marco da integração: ${marcoGlobal}.`)

  const lojasErp = await q(E, `select id, cnpj, nome_fantasia, modo_estoque from public.lojas where coalesce(is_test,false)=false`)
  const lojasV = await q(V, `select id, name, slug, cnpj, is_test from public.stores where coalesce(is_test,false)=false order by name`)

  const resultados: Resultado[] = []
  const meta: Record<string, { modo: Modo | null; lojaErp: number | null; marco: string; semErp: boolean; motivoSemErp: string }> = {}
  const mesesVendas: Record<string, Record<string, number>> = {}
  const falhasPorId = new Map<string, { itens: string }>()

  for (const lv of lojasV) {
    const nOrders = Number((await q(V, `select count(*) c from public.orders where store_id=$1 and created_at>=$2 and status in ('delivered','canceled')`, [lv.id, desde]))[0].c)
    if (!nOrders) continue
    const le = lv.cnpj ? lojasErp.find((x: any) => soDigitos(x.cnpj) === soDigitos(lv.cnpj)) : undefined
    const nBaixas = Number((await q(V, `select count(*) c from public.integracao_baixas where store_id=$1`, [lv.id]))[0].c)
    const modo: Modo | null = le ? (le.modo_estoque === 'proprio' ? 'proprio' : 'omie') : null
    const semErp = !le || (modo === 'omie' && nBaixas === 0)
    meta[lv.name] = { modo, lojaErp: le ? Number(le.id) : null, marco: marcoGlobal, semErp, motivoSemErp: !le ? 'nenhuma loja do ERP com o mesmo CNPJ' : nBaixas === 0 ? 'loja no ERP, mas o Vendas nunca enviou baixa' : '' }

    // ---------- Vendas: pedidos, itens, baixa, nota ----------
    const pedidos = await q(V, `select id, status, total, created_at, payment_details from public.orders where store_id=$1 and created_at>=$2 and status in ('delivered','canceled') order by created_at`, [lv.id, desde])
    const itens = await q(V, `select oi.order_id, oi.quantity, oi.status, oi.price_at_time, oi.selected_options, p.name pname, p.omie_codigo, p.fee_type
        from public.order_items oi join public.orders o on o.id=oi.order_id left join public.products p on p.id=oi.product_id where o.store_id=$1 and o.created_at>=$2`, [lv.id, desde])
    const codigosTaxa = new Set<string>((await q(V, `select omie_codigo from public.products where store_id=$1 and fee_type is not null and omie_codigo is not null`, [lv.id])).map((r: any) => String(r.omie_codigo)))
    const baixas = new Map<string, any>()
    for (const b of await q(V, `select distinct on (order_id) order_id, status, tentativas, ultimo_erro from public.integracao_baixas where store_id=$1 order by order_id, created_at desc`, [lv.id])) baixas.set(b.order_id, b)
    const notas = new Map<string, any>()
    for (const n of await q(V, `select distinct on (order_id) order_id, status, chave_acesso, omie_status from public.fiscal_notas where store_id=$1 and order_id is not null order by order_id, (status='autorizada') desc, created_at desc`, [lv.id])) notas.set(n.order_id, n)
    const itensDe = new Map<string, any[]>()
    for (const i of itens) (itensDe.get(i.order_id) ?? itensDe.set(i.order_id, []).get(i.order_id)!).push(i)

    // ---------- ERP ----------
    const saida = new Map<string, Record<string, number>>()
    const recebimentos = new Map<string, number>()
    const fat = new Map<string, { linhas: number; valorCent: number }>()
    const notaErp = new Map<string, { chave: string | null }>()
    const custo: Record<string, number> = {}
    let marcoLoja = marcoGlobal
    if (le) {
      const lojaId = Number(le.id)
      for (const r of await q(E, `select pedido_ref, count(*) c from public.venda_integracao_pedidos where loja_id=$1 group by 1`, [lojaId])) recebimentos.set(r.pedido_ref, Number(r.c))
      if (modo === 'proprio') {
        for (const r of await q(E, `select e.ref, coalesce(pr.codigo, 'cp:'||e.codigo_produto) codigo, sum(-e.quantidade) q
            from public.estoque_movimentos e left join public.produtos pr on pr.codigo_produto=e.codigo_produto and pr.loja_id=e.loja_id
            where e.loja_id=$1 and e.origem in ('VENDA','ESTORNO') group by 1,2`, [lojaId])) (saida.get(r.ref) ?? saida.set(r.ref, {}).get(r.ref)!)[r.codigo] = Number(r.q)
        for (const r of await q(E, `select pedido_ref, count(*) linhas, sum(valor - coalesce(taxa,0)) v, max(nota_chave) chave from public.vendas_proprio where loja_id=$1 group by 1`, [lojaId])) { fat.set(r.pedido_ref, { linhas: Number(r.linhas), valorCent: cent(r.v) }); notaErp.set(r.pedido_ref, { chave: r.chave || null }) }
        for (const r of await q(E, `select coalesce(pr.codigo,'cp:'||e.codigo_produto) codigo, percentile_cont(0.5) within group (order by e.custo_unitario) c
            from public.estoque_movimentos e left join public.produtos pr on pr.codigo_produto=e.codigo_produto and pr.loja_id=e.loja_id where e.loja_id=$1 and e.origem='VENDA' and e.custo_unitario>0 group by 1`, [lojaId])) custo[r.codigo] = Math.round(Number(r.c) * 100)
        const m = (await q(E, `select min(created_at) m from public.estoque_movimentos where loja_id=$1 and origem='VENDA'`, [lojaId]))[0].m
        if (m && new Date(m).toISOString() > marcoLoja) marcoLoja = new Date(m).toISOString()
      } else {
        // Sertão (Omie): a saída automática da venda traz o pedido na observação; movimento com status Erro não baixou nada de verdade.
        for (const r of await q(E, `select substring(m.obs from 'ntb-vendas #([0-9a-f-]{36})') ref, coalesce(pr.codigo,'cp:'||m.id_prod) codigo, sum(-m.quan) q
            from public.movimentos m left join public.produtos pr on pr.codigo_produto=m.id_prod and pr.loja_id=m.loja_id
            where m.loja_id=$1 and m.obs like '%ntb-vendas #%' and coalesce(m.status,'') <> 'Erro' group by 1,2`, [lojaId])) if (r.ref) (saida.get(r.ref) ?? saida.set(r.ref, {}).get(r.ref)!)[r.codigo] = Number(r.q)
        for (const r of await q(E, `select coalesce(pr.codigo,'cp:'||m.id_prod) codigo, percentile_cont(0.5) within group (order by m.valor/abs(m.quan)) c
            from public.movimentos m left join public.produtos pr on pr.codigo_produto=m.id_prod and pr.loja_id=m.loja_id
            where m.loja_id=$1 and m.origem='PDV' and m.tipo='SAI' and m.valor>0 and m.quan<>0 group by 1`, [lojaId])) custo[r.codigo] = Math.round(Number(r.c) * 100)
      }
    }
    meta[lv.name].marco = marcoLoja

    // ---------- cruzamento ----------
    const contasDoMes = new Map<string, { criado: string; pagoCent: number; instante: string }>()
    for (const p of pedidos) {
      const esperado: ItemEsperado[] = []
      const semCodigo: { nome: string; qtd: number; valorCent: number }[] = []
      for (const i of itensDe.get(p.id) ?? []) {
        if (i.status === 'canceled' || i.fee_type) continue
        const qtd = Number(i.quantity)
        const opcoes: any[] = Array.isArray(i.selected_options) ? i.selected_options : []
        const codigoOpcoes = opcoes.map((o) => o?.omie_codigo).filter(Boolean).map(String)
        if (i.omie_codigo) esperado.push({ codigo: String(i.omie_codigo), qtd })
        for (const c of codigoOpcoes) esperado.push({ codigo: c, qtd })
        if (!i.omie_codigo && !codigoOpcoes.length) semCodigo.push({ nome: String(i.pname ?? 'Produto removido'), qtd, valorCent: cent(i.price_at_time) * qtd })
      }
      const b = baixas.get(p.id)
      const n = notas.get(p.id)
      const v: VendaVendas = {
        id: p.id, loja: lv.name, criadoEm: new Date(p.created_at).toISOString(), status: p.status, totalCent: cent(p.total), esperado, semCodigo,
        // sem produto de taxa (fee_type): o ERP guarda a taxa à parte (o robô compara valor menos taxa) (ticket 35, F-11)
        faturavelCent: (itensDe.get(p.id) ?? []).filter((i) => i.status !== 'canceled' && !i.fee_type).reduce((a, i) => a + cent(i.price_at_time) * Number(i.quantity), 0),
        ...(() => { const x = pagoSemCortesiaCent(p.payment_details); return x.cortesiaCent > 0 ? { cortesiaCent: x.cortesiaCent, pagoCent: x.pagoCent ?? undefined } : {} })(),
        todosCancelados: (itensDe.get(p.id) ?? []).length > 0 && (itensDe.get(p.id) ?? []).every((i) => i.status === 'canceled'),
        baixa: b ? { status: b.status, tentativas: Number(b.tentativas), erro: b.ultimo_erro } : null,
        nota: n ? { status: n.status, chave: n.chave_acesso ?? null, omieStatus: n.omie_status ?? null } : null,
      }
      const e: EncontradoErp = { saida: saida.get(p.id) ?? {}, recebimentos: recebimentos.get(p.id) ?? 0, faturamento: fat.get(p.id) ?? null, nota: notaErp.get(p.id) ?? null }
      const ctx: Contexto = { modo: modo ?? 'omie', marco: marcoLoja, semErp, codigosTaxa, custoCent: custo }
      const r = conferirVenda(v, e, ctx)
      resultados.push(r)
      if (ehFalha(r)) falhasPorId.set(r.id, { itens: esperado.map((x) => `${x.codigo} x${x.qtd}`).join('; ') })
      if (p.status === 'delivered' && !semErp) {
        // faturamento do Vendas no mês = valor pago por conta, uma vez, no dia do pagamento (regra da tela de Faturamento; ticket 35, F-13)
        const pagoCent = pagoSemCortesiaCent(p.payment_details).pagoCent ?? cent((p.payment_details as { total?: number } | null)?.total ?? p.total)
        const chave = chaveDaConta(p.payment_details, p.id)
        const ant = contasDoMes.get(chave)
        const criado = new Date(p.created_at).toISOString()
        if (!ant || criado < ant.criado) contasDoMes.set(chave, { criado, pagoCent, instante: (p.payment_details as { pago_em?: string } | null)?.pago_em || criado })
      }
    }
    for (const c of contasDoMes.values()) { const mes = mesSaoPaulo(c.instante); ;((mesesVendas[lv.name] ??= {})[mes] = ((mesesVendas[lv.name] ??= {})[mes] ?? 0) + c.pagoCent) }
  }

  // Sertão: faturamento só existe importado por mês (dimensão `tipo`); compara o mês cheio.
  const meses: Record<string, ReturnType<typeof compararMeses>> = {}
  for (const [nome, porMes] of Object.entries(mesesVendas)) {
    const m = meta[nome]
    if (m?.modo !== 'omie' || !m.lojaErp) continue
    const erpMes: Record<string, number> = {}
    for (const r of await q(E, `select mes, sum(valor) v from public.faturamento_importado where loja_id=$1 and dimensao='tipo' group by 1`, [m.lojaErp])) erpMes[r.mes] = cent(r.v)
    meses[nome] = compararMeses(Object.fromEntries(Object.entries(porMes).filter(([k]) => k >= desde.slice(0, 7))), Object.fromEntries(Object.entries(erpMes).filter(([k]) => k >= desde.slice(0, 7))))
  }

  const totais = totaisPorLoja(resultados)
  const dataDump = (dumpVendas.match(/\d{4}-\d{2}-\d{2}/) ?? ['sem-data'])[0]
  const saidaDir = path.join(RAIZ, '.local-data', 'robo', `perdidas-${dataDump}`)
  fs.mkdirSync(saidaDir, { recursive: true })
  fs.writeFileSync(path.join(saidaDir, 'perdidas.json'), JSON.stringify({ janela: { desde, fim: fim.toISOString() }, meta, totais, meses, resultados: resultados.filter((r) => r.categoria !== 'ok' || ehFalha(r)) }, null, 1))
  fs.writeFileSync(path.join(saidaDir, 'perdidas.md'), relatorio({ dataDump, desde, fim: fim.toISOString(), meta, totais, meses, resultados, falhasPorId, avisoNoite: noite.ok ? '' : noite.aviso }))
  console.log(`Relatório: ${path.relative(RAIZ, path.join(saidaDir, 'perdidas.md'))}`)
  process.exitCode = resultados.some(ehFalha) ? 1 : 0
  for (const t of totais) console.log(`${t.loja}: ${t.vendas} pedidos | ok ${t.porCategoria.ok} perdidas ${t.porCategoria.perdida} parciais ${t.porCategoria.parcial} dobro ${t.porCategoria.dobro} mistas ${t.porCategoria.mista} fora do marco ${t.porCategoria.fora_do_marco} sem ERP ${t.porCategoria.sem_erp} canceladas c/ baixa ${t.porCategoria.cancelada_com_baixa}`)
  await V.end(); await E.end()
}

function relatorio(d: { dataDump: string; desde: string; fim: string; meta: any; totais: ReturnType<typeof totaisPorLoja>; meses: any; resultados: Resultado[]; falhasPorId: Map<string, { itens: string }>; avisoNoite: string }): string {
  const L: string[] = []
  const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
  L.push(`# Vendas perdidas no caminho (Vendas x ERP), dumps de ${d.dataDump}`, '')
  if (d.avisoNoite) L.push(`> AVISO: ${d.avisoNoite}`, '')
  L.push(`Janela: ${d.desde.slice(0, 10)} a ${d.fim.slice(0, 10)}. Só leitura, sobre dumps restaurados num Postgres descartável. Nada foi corrigido: as falhas abaixo vão para o ticket 25.`, '')
  L.push('Chave de leitura: ok = chegou tudo; perdida = nada chegou; parcial = faltou item ou quantidade; dobro = saiu mais do que foi vendido; mista = faltou um e sobrou outro; fora do marco = anterior à integração (não é falha). CMV: negativo = saída que faltou (CMV subestimado), positivo = saída a mais (CMV inflado), com o custo unitário gravado no próprio ERP; código sem custo conhecido não entra no valor.', '')
  for (const t of d.totais) {
    const m = d.meta[t.loja]
    L.push(`## ${t.loja}`, '')
    L.push(`Modo no ERP: ${m.modo ?? 'sem ERP'}${m.motivoSemErp ? ` (${m.motivoSemErp})` : ''}. Marco usado: ${m.marco.slice(0, 16).replace('T', ' ')} UTC. Pedidos fechados ou cancelados na janela: ${t.vendas}.`, '')
    L.push('| Situação | Pedidos | Valor das vendas |', '|---|---:|---:|')
    for (const [k, rot] of [['ok', 'ok'], ['perdida', 'perdidas'], ['parcial', 'parciais'], ['dobro', 'em dobro'], ['mista', 'mistas (faltou e sobrou)'], ['cancelada_com_baixa', 'canceladas com baixa que ficou'], ['cancelada_ok', 'canceladas sem sobra'], ['sem_itens_baixaveis', 'sem item com código'], ['fora_do_marco', 'fora do marco'], ['sem_erp', 'loja sem ERP ligado']] as const) {
      if (t.porCategoria[k]) L.push(`| ${rot} | ${t.porCategoria[k]} | ${brl(t.valorPorCategoria[k])} |`)
    }
    L.push('', `Efeito no CMV: faltou baixar ${brl(t.cmvPerdidasCent)}; baixa a mais ${brl(t.cmvInfladoCent)}; códigos sem custo conhecido: ${t.semCusto}. Itens sem código (não dão baixa): ${t.semCodigoItens} itens, ${brl(t.semCodigoCent)}.`, '')
    if (m.modo === 'proprio') L.push(`Faturamento por pedido (vendas_proprio): ok ${t.faturamento.ok}, faltou ${t.faturamento.faltou}, em dobro ${t.faturamento.dobro}, valor diferente ${t.faturamento.valor_diferente}, diferença pequena de arredondamento (até R$ 1,00 e 2%, não é falha) ${t.faturamento.diferenca_pequena}, com cortesia (não é faturamento; não é falha) ${t.faturamento.cortesia}. Nota autorizada no Vendas: chegou ${t.nota.ok}, não chegou ${t.nota.nao_chegou}.`, '')
    else if (m.modo === 'omie') L.push(`Faturamento: o ERP do Sertão só tem o mês importado do Omie. Nota autorizada no Vendas: enviada ao Omie ${t.nota.ok}, não enviada ${t.nota.nao_chegou}.`, '')
    const mm = d.meses[t.loja]
    if (mm?.length) {
      L.push('', '| Mês | Vendas (valor pago por conta, regra da tela de Faturamento) | ERP (importado do Omie: soma das NFC-e enviadas) | Diferença |', '|---|---:|---:|---:|')
      for (const x of mm) L.push(`| ${x.mes}${x.mes <= m.marco.slice(0, 7) ? ' (mês do marco: o ERP traz também o que veio antes do Vendas, não comparável)' : ''} | ${brl(x.vendasCent)} | ${x.erpCent === null ? 'sem dado' : brl(x.erpCent)} | ${x.diferencaCent === null ? '-' : brl(x.diferencaCent)} |`)
    }
    L.push('')
  }
  const falhas = d.resultados.filter(ehFalha).sort((a, b) => (a.loja < b.loja ? -1 : a.loja > b.loja ? 1 : a.criadoEm < b.criadoEm ? -1 : 1))
  L.push(`## Lista de falhas para o ticket 25 (${falhas.length})`, '')
  L.push('| Loja | Pedido | Data (UTC) | Valor | Situação | Itens do pedido | Esperado x encontrado | Motivo provável |', '|---|---|---|---:|---|---|---|---|')
  for (const r of falhas) {
    const dif = [...r.faltou.map((x) => `${x.codigo}: ${x.esperado} x ${x.encontrado}`), ...r.sobrou.map((x) => `${x.codigo}: ${x.esperado} x ${x.encontrado}`)].join('; ')
    const extra = [!['ok', 'nao_se_aplica', 'diferenca_pequena', 'cortesia'].includes(r.faturamento) ? `faturamento ${r.faturamento}: ${r.faturamentoMotivo}` : '', r.nota === 'nao_chegou' ? `nota: ${r.notaMotivo}` : ''].filter(Boolean).join(' | ')
    const sit = ['perdida', 'parcial', 'dobro', 'mista', 'cancelada_com_baixa'].includes(r.categoria) ? r.categoria : 'só faturamento/nota'
    L.push(`| ${esc(r.loja)} | ${r.id} | ${r.criadoEm.slice(0, 16).replace('T', ' ')} | ${brl(r.totalCent)} | ${sit} | ${esc(d.falhasPorId.get(r.id)?.itens ?? '')} | ${esc(dif)} | ${esc([r.motivo, extra].filter(Boolean).join(' | '))} |`)
  }
  L.push('')
  return L.join('\n')
}

main().catch((e) => { console.error(String(e?.message ?? e).replace(senha, '***')); process.exit(1) })
