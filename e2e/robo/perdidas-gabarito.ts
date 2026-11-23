// Conferência de "venda perdida no caminho" (ticket 22): cruza cada venda fechada do Vendas com o que existe no ERP. SÓ função pura: sem banco, sem rede,
// sem importar código do Vendas nem do ERP. As entradas vêm das TABELAS dos dois dumps da mesma noite, lidas só com SELECT por `perdidas-dados.ts`.
//
// Regra do dono, em palavras:
//  1. Venda fechada = pedido `delivered`. O pedido `canceled` não é venda: não pode ter saída líquida no ERP (cancelada_com_baixa = CMV inflado).
//  2. O que devia chegar = cada item não cancelado do pedido, na quantidade vendida: o código do produto (omie_codigo) e o código de cada adicional escolhido
//     (borda, sabor), cada um multiplicado pela quantidade do item. Item sem código não dá baixa (fica à parte, "sem código", com o valor). Produto de
//     taxa (serviço, couvert, frete) não entra nem como esperado nem como achado: a regra da taxa difere entre Sertão e ODARA e não é estoque.
//  3. O que chegou = saída líquida de cada código no ERP para aquele pedido (saídas menos estornos). Sertão (Omie): movimentos PDV com o pedido na observação.
//     ODARA (estoque próprio): ledger VENDA menos ESTORNO com o pedido na referência.
//  4. Por pedido: ok (tudo igual) | perdida (esperado > 0 e nada chegou) | parcial (faltou algum código ou quantidade, sem sobra) | dobro (sobrou, sem faltar)
//     | mista (faltou num e sobrou noutro). Pedido anterior ao marco da integração é `fora_do_marco` (o dono decidiu não reprocessar as mesas antigas):
//     não é falha. Loja sem ERP ligado é `sem_erp`: não conta. Pedido sem nenhum item com código é `sem_itens_baixaveis`.
//  5. Faturamento (só onde o ERP tem venda por pedido, a ODARA): uma linha em vendas_proprio por pedido, com o mesmo valor (o `valor` do ERP vem com a taxa de
//     serviço somada: a comparação é valor menos taxa contra o total do pedido). Pedido fora do marco não entra em faturamento nem em nota. Zero linhas = faltou; duas ou mais = dobro.
//     O Sertão não tem faturamento por pedido no ERP (só o importado do Omie por mês): compara-se o mês inteiro.
//     Cortesia não é faturamento (regra do dono de 08/10): sai do valor do ERP e a venda 100% cortesia fica com R$ 0,00 de propósito (não é falha).
//     Produto de taxa lançado como item (fee_type) é taxa no ERP (valor menos taxa), então não entra no valor esperado dos itens. (ticket 35, F-11)
//     Mês do Sertão (ticket 35, F-13): o faturamento do Vendas é o que a tela de Faturamento dele mostra: o VALOR PAGO (soma das formas, sem cortesia), UMA vez por conta
//     (payment_id), no dia do pagamento (pago_em, fuso de São Paulo). `orders.total` não serve: não desconta item cancelado, não traz a taxa de serviço e repete a conta
//     quando ela tem mais de um pedido. O ERP importado do Omie é a soma das NFC-e (cupom fiscal) enviadas ao Omie, pelo dia de EMISSÃO.
//  6. Nota: nota autorizada do Vendas precisa estar no destino. ODARA: a chave em vendas_proprio. Sertão: omie_status = ok (enviada ao Omie).
//  7. Efeito no CMV = (quantidade que faltou ou sobrou) x custo unitário que o próprio ERP gravou para o código. Falta = CMV subestimado (negativo);
//     sobra = CMV inflado (positivo). Código sem custo conhecido vira contagem à parte, nunca um valor inventado.
//  8. Dumps de noites diferentes geram falso alarme: `conferirMesmaNoite` compara as datas dos nomes dos arquivos.
// Tudo em CENTAVOS e MICRO-unidades inteiros (6 casas), nunca float comparado com ===.

export type Cent = number
export type Modo = 'omie' | 'proprio'

export type ItemEsperado = { codigo: string; qtd: number }
export type SemCodigo = { nome: string; qtd: number; valorCent: Cent }
export type BaixaVendas = { status: string; tentativas: number; erro?: string | null } | null
export type NotaVendas = { status: string; chave: string | null; omieStatus: string | null } | null
export type VendaVendas = {
  id: string
  loja: string
  criadoEm: string
  status: string
  totalCent: Cent
  /** itens já expandidos (produto + adicionais), sem cancelados e sem taxas */
  esperado: ItemEsperado[]
  semCodigo: SemCodigo[]
  /** todos os itens do pedido foram cancelados (o total gravado do pedido não desconta item cancelado) */
  todosCancelados?: boolean
  /** soma dos itens não cancelados (preço gravado x quantidade); é o que o faturamento por pedido do ERP deve ter, sem a taxa de serviço. Ausente = total do pedido. */
  faturavelCent?: Cent
  /** cortesia lançada no pagamento do pedido (soma das formas COURTESY). Não é faturamento: o ERP a tira do valor. */
  cortesiaCent?: Cent
  /** o que foi pago sem cortesia (soma das outras formas). Zero com cortesia = venda 100% cortesia, que o ERP grava com valor 0. */
  pagoCent?: Cent
  baixa: BaixaVendas
  nota: NotaVendas
}
export type FaturamentoErp = { linhas: number; valorCent: Cent } | null
export type NotaErp = { chave: string | null } | null
export type EncontradoErp = {
  /** saída líquida (positiva = saiu do estoque) por código do produto */
  saida: Record<string, number>
  /** quantas vezes o ERP recebeu o pedido (venda_integracao_pedidos, Sertão) */
  recebimentos: number
  faturamento: FaturamentoErp
  nota: NotaErp
}
export type Contexto = {
  modo: Modo
  /** vendas criadas antes deste instante (ISO) não são falha */
  marco: string
  /** loja sem ERP ligado */
  semErp?: boolean
  /** códigos de produtos de taxa: ignorados dos dois lados */
  codigosTaxa?: ReadonlySet<string>
  /** custo unitário (centavos por unidade) gravado no ERP, por código */
  custoCent?: Readonly<Record<string, number>>
}

export type Categoria =
  | 'ok' | 'perdida' | 'parcial' | 'dobro' | 'mista'
  | 'fora_do_marco' | 'sem_erp' | 'sem_itens_baixaveis' | 'cancelada_ok' | 'cancelada_com_baixa'
export type SituacaoFat = 'ok' | 'faltou' | 'dobro' | 'valor_diferente' | 'diferenca_pequena' | 'cortesia' | 'nao_se_aplica'
export type SituacaoNota = 'ok' | 'nao_chegou' | 'sem_nota' | 'nao_se_aplica'
export type Diferenca = { codigo: string; esperado: number; encontrado: number }

export type Resultado = {
  id: string
  loja: string
  criadoEm: string
  categoria: Categoria
  totalCent: Cent
  motivo: string
  faltou: Diferenca[]
  sobrou: Diferenca[]
  semCodigo: SemCodigo[]
  cmvCent: Cent
  semCustoCodigos: string[]
  faturamento: SituacaoFat
  faturamentoMotivo: string
  nota: SituacaoNota
  notaMotivo: string
}

const MICRO = 1_000_000
/** número decimal -> inteiro em micro-unidades, arredondando meia para longe do zero */
export const micro = (v: number): number => Math.sign(v) * Math.round(Math.abs(v) * MICRO)
const deMicro = (m: number): number => m / MICRO

/** soma duas listas de quantidades por código */
export function somarPorCodigo(itens: ItemEsperado[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const i of itens) m.set(i.codigo, (m.get(i.codigo) ?? 0) + micro(i.qtd))
  return m
}

const brl = (c: Cent) => `R$ ${(c / 100).toFixed(2).replace('.', ',')}`
export { brl }

export function conferirVenda(v: VendaVendas, e: EncontradoErp, ctx: Contexto): Resultado {
  const taxa = ctx.codigosTaxa ?? new Set<string>()
  const base = { id: v.id, loja: v.loja, criadoEm: v.criadoEm, totalCent: v.totalCent, semCodigo: v.semCodigo, faltou: [] as Diferenca[], sobrou: [] as Diferenca[], cmvCent: 0, semCustoCodigos: [] as string[], faturamento: 'nao_se_aplica' as SituacaoFat, faturamentoMotivo: '', nota: 'nao_se_aplica' as SituacaoNota, notaMotivo: '' }
  if (ctx.semErp) return { ...base, categoria: 'sem_erp', motivo: 'loja sem ERP ligado' }

  const esperado = somarPorCodigo(v.esperado.filter((i) => !taxa.has(i.codigo)))
  const achado = new Map<string, number>()
  for (const [c, q] of Object.entries(e.saida)) if (!taxa.has(c)) achado.set(c, micro(q))

  // CANCELADA: nada pode ter ficado de saída líquida.
  if (v.status === 'canceled') {
    const sobra: Diferenca[] = []
    for (const [c, q] of achado) if (q > 0) sobra.push({ codigo: c, esperado: 0, encontrado: deMicro(q) })
    if (!sobra.length) return { ...base, categoria: 'cancelada_ok', motivo: 'cancelada sem saída líquida no ERP' }
    const r = { ...base, categoria: 'cancelada_com_baixa' as Categoria, sobrou: sobra.sort(ordCodigo), motivo: 'pedido cancelado no Vendas, mas a saída continua no ERP (sem estorno)' }
    return comCmv(r, ctx)
  }

  const fat = conferirFaturamento(v, e, ctx)
  const nota = conferirNota(v, e, ctx)
  const extras = { faturamento: fat.situacao, faturamentoMotivo: fat.motivo, nota: nota.situacao, notaMotivo: nota.motivo }

  if (v.criadoEm < ctx.marco) return { ...base, categoria: 'fora_do_marco', motivo: `anterior ao marco da integração (${ctx.marco.slice(0, 10)}): não reprocessar` }
  if (!esperado.size) return { ...base, ...extras, categoria: 'sem_itens_baixaveis', motivo: v.todosCancelados ? 'todos os itens do pedido foram cancelados depois da venda (o total gravado do pedido não desconta item cancelado): não há o que baixar' : v.semCodigo.length ? 'nenhum item com código de produto (produto sem omie_codigo): não há o que baixar' : 'pedido sem itens baixáveis' }

  const faltou: Diferenca[] = []
  const sobrou: Diferenca[] = []
  let achouAlgo = false
  for (const [c, q] of esperado) {
    const a = achado.get(c) ?? 0
    if (a > 0) achouAlgo = true
    if (a < q) faltou.push({ codigo: c, esperado: deMicro(q), encontrado: deMicro(a) })
    else if (a > q) sobrou.push({ codigo: c, esperado: deMicro(q), encontrado: deMicro(a) })
  }
  // saída de código que o pedido não tem: sobra (esperado 0)
  for (const [c, a] of achado) if (!esperado.has(c) && a > 0) sobrou.push({ codigo: c, esperado: 0, encontrado: deMicro(a) })
  faltou.sort(ordCodigo); sobrou.sort(ordCodigo)

  let categoria: Categoria
  if (!faltou.length && !sobrou.length) categoria = 'ok'
  else if (!achouAlgo && faltou.length === esperado.size && !sobrou.length) categoria = 'perdida'
  else if (faltou.length && sobrou.length) categoria = 'mista'
  else if (faltou.length) categoria = 'parcial'
  else categoria = 'dobro'

  const r: Resultado = { ...base, ...extras, categoria, faltou, sobrou, motivo: motivoProvavel(categoria, v, e) }
  return categoria === 'ok' ? r : comCmv(r, ctx)
}

const ordCodigo = (a: Diferenca, b: Diferenca) => (a.codigo < b.codigo ? -1 : a.codigo > b.codigo ? 1 : 0)

function comCmv(r: Resultado, ctx: Contexto): Resultado {
  let cmv = 0
  const semCusto = new Set<string>()
  const custo = ctx.custoCent ?? {}
  for (const d of r.sobrou) {
    const c = custo[d.codigo]
    if (c === undefined) semCusto.add(d.codigo)
    else cmv += Math.round(c * (d.encontrado - d.esperado))
  }
  for (const d of r.faltou) {
    const c = custo[d.codigo]
    if (c === undefined) semCusto.add(d.codigo)
    else cmv -= Math.round(c * (d.esperado - d.encontrado))
  }
  return { ...r, cmvCent: cmv, semCustoCodigos: [...semCusto].sort() }
}

function motivoProvavel(cat: Categoria, v: VendaVendas, e: EncontradoErp): string {
  if (cat === 'ok') return ''
  const b = v.baixa
  const resto = v.semCodigo.length ? ` (há ${v.semCodigo.length} item(ns) sem código, que não dão baixa)` : ''
  if (cat === 'dobro' || cat === 'mista') {
    if ((b && b.tentativas > 1) || e.recebimentos > 1) return `a baixa foi enviada mais de uma vez (tentativas no Vendas: ${b?.tentativas ?? 0}; recebimentos no ERP: ${e.recebimentos})${resto}`
    if (cat === 'dobro') return `o ERP tem mais saída do que o pedido vendeu, sem reenvio registrado${resto}`
  }
  if (!b) return `o Vendas não tem registro de baixa deste pedido (nunca tentou enviar)${resto}`
  if (b.status === 'erro') return `baixa em erro no Vendas${b.erro ? `: ${b.erro.slice(0, 120)}` : ''}${resto}`
  if (b.status === 'incerto') return `baixa incerta no Vendas (pode ter ido pela metade)${b.erro ? `: ${b.erro.slice(0, 120)}` : ''}${resto}`
  if (b.status === 'ok') return `o Vendas diz que a baixa deu certo, mas o ERP não tem a saída completa${resto}`
  return `baixa com status "${b.status}" no Vendas${resto}`
}

function conferirFaturamento(v: VendaVendas, e: EncontradoErp, ctx: Contexto): { situacao: SituacaoFat; motivo: string } {
  if (ctx.modo !== 'proprio') return { situacao: 'nao_se_aplica', motivo: 'o ERP do Sertão não guarda faturamento por pedido (só o mês importado do Omie)' }
  const f = e.faturamento
  if (!f || f.linhas === 0) return { situacao: 'faltou', motivo: 'nenhuma linha em vendas_proprio para o pedido' }
  if (f.linhas > 1) return { situacao: 'dobro', motivo: `${f.linhas} linhas em vendas_proprio para o mesmo pedido` }
  const alvo = v.faturavelCent ?? v.totalCent
  // cortesia (regra do dono, 08/10): sai do valor. 100% cortesia = R$ 0,00 exato; cortesia parcial = o valor fica entre (itens - cortesia) e os itens (o ERP
  // reparte a cortesia também sobre a taxa de serviço, então o líquido de taxa cai um pouco menos que a cortesia). Fora disso é diferença de verdade.
  const cort = v.cortesiaCent ?? 0
  if (cort > 0) {
    const todaCortesia = v.pagoCent === 0
    if (todaCortesia) return f.valorCent === 0 ? { situacao: 'cortesia', motivo: '' } : { situacao: 'valor_diferente', motivo: `venda 100% cortesia: vendas_proprio ${brl(f.valorCent)} x esperado R$ 0,00` }
    const piso = Math.max(0, alvo - cort) - 100
    if (f.valorCent >= piso && f.valorCent <= alvo + 100) return { situacao: 'cortesia', motivo: '' }
    return { situacao: 'valor_diferente', motivo: `vendas_proprio ${brl(f.valorCent)} x Vendas ${brl(alvo)} com cortesia de ${brl(cort)}` }
  }
  // até R$ 1,00 e 2%: arredondamento de taxa/desconto do ERP (o `valor` do ERP nem sempre fecha no centavo); fica contado, mas não é falha
  const dif = Math.abs(f.valorCent - alvo)
  if (dif > 0 && dif <= 100 && dif * 50 <= alvo) return { situacao: 'diferenca_pequena', motivo: `vendas_proprio ${brl(f.valorCent)} x Vendas ${brl(alvo)} (arredondamento)` }
  if (f.valorCent !== alvo) return { situacao: 'valor_diferente', motivo: `vendas_proprio ${brl(f.valorCent)} x Vendas ${brl(alvo)}` }
  return { situacao: 'ok', motivo: '' }
}

function conferirNota(v: VendaVendas, e: EncontradoErp, ctx: Contexto): { situacao: SituacaoNota; motivo: string } {
  const n = v.nota
  if (!n || n.status !== 'autorizada') return { situacao: 'sem_nota', motivo: '' }
  if (ctx.modo === 'proprio') {
    if (e.nota?.chave && n.chave && e.nota.chave === n.chave) return { situacao: 'ok', motivo: '' }
    return { situacao: 'nao_chegou', motivo: 'nota autorizada no Vendas sem a mesma chave em vendas_proprio' }
  }
  if (n.omieStatus === 'ok') return { situacao: 'ok', motivo: '' }
  return { situacao: 'nao_chegou', motivo: `nota autorizada no Vendas e o envio ao Omie está "${n.omieStatus ?? 'vazio'}"` }
}

// ---------- totais por loja ----------

export type TotaisLoja = {
  loja: string
  vendas: number
  porCategoria: Record<Categoria, number>
  valorPorCategoria: Record<Categoria, Cent>
  cmvPerdidasCent: Cent
  cmvInfladoCent: Cent
  semCusto: number
  faturamento: Record<SituacaoFat, number>
  nota: Record<SituacaoNota, number>
  semCodigoItens: number
  semCodigoCent: Cent
}
const CATEGORIAS: Categoria[] = ['ok', 'perdida', 'parcial', 'dobro', 'mista', 'fora_do_marco', 'sem_erp', 'sem_itens_baixaveis', 'cancelada_ok', 'cancelada_com_baixa']
const zeroCat = <T>(v: T) => Object.fromEntries(CATEGORIAS.map((c) => [c, v])) as Record<Categoria, T>

export function totaisPorLoja(rs: Resultado[]): TotaisLoja[] {
  const lojas = [...new Set(rs.map((r) => r.loja))].sort()
  return lojas.map((loja) => {
    const doLoja = rs.filter((r) => r.loja === loja)
    const t: TotaisLoja = {
      loja, vendas: doLoja.length, porCategoria: zeroCat(0), valorPorCategoria: zeroCat(0), cmvPerdidasCent: 0, cmvInfladoCent: 0, semCusto: 0,
      faturamento: { ok: 0, faltou: 0, dobro: 0, valor_diferente: 0, diferenca_pequena: 0, cortesia: 0, nao_se_aplica: 0 }, nota: { ok: 0, nao_chegou: 0, sem_nota: 0, nao_se_aplica: 0 },
      semCodigoItens: 0, semCodigoCent: 0,
    }
    for (const r of doLoja) {
      t.porCategoria[r.categoria]++
      t.valorPorCategoria[r.categoria] += r.totalCent
      if (r.cmvCent < 0) t.cmvPerdidasCent += r.cmvCent
      else t.cmvInfladoCent += r.cmvCent
      t.semCusto += r.semCustoCodigos.length
      t.faturamento[r.faturamento]++
      t.nota[r.nota]++
      for (const s of r.semCodigo) { t.semCodigoItens++; t.semCodigoCent += s.valorCent }
    }
    return t
  })
}

/** Resultado que vira falha para o ticket 25. */
export function ehFalha(r: Resultado): boolean {
  return ['perdida', 'parcial', 'dobro', 'mista', 'cancelada_com_baixa'].includes(r.categoria) || ['faltou', 'dobro', 'valor_diferente'].includes(r.faturamento) || r.nota === 'nao_chegou'
}

// ---------- mês a mês (Sertão: faturamento só importado por mês) ----------

/**
 * Valor que a conta paga conta no faturamento do Vendas (ticket 35, F-13): soma das formas sem cortesia. `methods` ausente = venda antiga sem formas gravadas, não dá para
 * saber (null; o app usa então o total gravado no pagamento). `methods` vazio = conta fechada em zero (tudo cancelado): vale 0, como na tela de Faturamento.
 */
export function pagoSemCortesiaCent(paymentDetails: unknown): { pagoCent: Cent | null; cortesiaCent: Cent } {
  const ms = (paymentDetails as { methods?: { method?: string; amount?: number | string }[] } | null)?.methods
  if (!Array.isArray(ms)) return { pagoCent: null, cortesiaCent: 0 }
  let pago = 0, cort = 0
  for (const m of ms) { const c = Math.round((Number(m?.amount) || 0) * 100); if (m?.method === 'COURTESY') cort += c; else pago += c }
  return { pagoCent: pago, cortesiaCent: cort }
}

/** Chave da conta (mesma regra do app): payment_id, senão o próprio pedido. Pedidos da mesma conta somam UMA vez. */
export const chaveDaConta = (paymentDetails: unknown, pedidoId: string): string => {
  const id = (paymentDetails as { payment_id?: string } | null)?.payment_id
  return id ? `pg|${id}` : `pedido|${pedidoId}`
}

export type LinhaMes = { mes: string; vendasCent: Cent; erpCent: Cent | null; diferencaCent: Cent | null }
export function compararMeses(vendas: Record<string, Cent>, erp: Record<string, Cent>): LinhaMes[] {
  const meses = [...new Set([...Object.keys(vendas), ...Object.keys(erp)])].sort()
  return meses.map((mes) => {
    const v = vendas[mes] ?? 0
    const x = erp[mes] ?? null
    return { mes, vendasCent: v, erpCent: x, diferencaCent: x === null ? null : x - v }
  })
}

// ---------- dumps da mesma noite ----------

/** Data (AAAA-MM-DD) que o nome do arquivo de backup carrega: vendas-2026-11-21.dump, ntb-estoque-20261121.sql.gz, frio-2026-11-17.dump. */
export function dataDoDump(nome: string): string | null {
  const base = nome.split('/').pop() ?? nome
  const a = base.match(/(\d{4})-(\d{2})-(\d{2})/)
  if (a) return `${a[1]}-${a[2]}-${a[3]}`
  const b = base.match(/(?<!\d)(\d{4})(\d{2})(\d{2})(?!\d)/)
  return b ? `${b[1]}-${b[2]}-${b[3]}` : null
}

export function conferirMesmaNoite(arquivoVendas: string, arquivoErp: string): { ok: boolean; aviso: string } {
  const a = dataDoDump(arquivoVendas)
  const b = dataDoDump(arquivoErp)
  if (!a || !b) return { ok: false, aviso: `Não consegui ler a data de um dos dumps (Vendas: ${a ?? '?'}, ERP: ${b ?? '?'}). Sem a mesma noite, venda da tarde vira falso alarme.` }
  if (a !== b) return { ok: false, aviso: `Dumps de noites diferentes (Vendas ${a}, ERP ${b}): venda feita entre as duas datas apareceria como perdida. Baixe os dois da mesma noite.` }
  return { ok: true, aviso: '' }
}

/** Mês (AAAA-MM) de um instante no fuso America/Sao_Paulo (usa a regra de fuso do Intl, não -3h fixo). */
export function mesSaoPaulo(instante: Date | string): string {
  const partes = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit' }).formatToParts(new Date(instante))
  return `${partes.find((p) => p.type === 'year')!.value}-${partes.find((p) => p.type === 'month')!.value}`
}
