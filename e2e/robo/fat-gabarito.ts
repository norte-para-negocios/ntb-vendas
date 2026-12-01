// Gabarito do faturamento e dos relatórios do Norte Vendas (ticket 20): conta independente, SÓ função pura (sem banco, sem navegador, sem RPC, sem importar
// lib/faturamento.ts, lib/reports/* nem lib/calc.ts). Tudo em CENTAVOS inteiros. As entradas vêm das TABELAS da cópia local (orders, order_items, products,
// stores.config), lidas só com SELECT por `fat-dados.ts`.
//
// Regra do dono, em palavras (do AGENTS.md "Faturamento certo e fechamento destrinchado" e das regras de relatório; o código do app só serviu para CONFERIR):
//  1. Venda = conta paga. Pedido `delivered` é pago; `canceled` nunca é venda; pending/accepted/preparing ainda não foram pagos.
//  2. Valor da conta = soma das formas de pagamento SEM cortesia (não o total do pedido, que não desconta item cancelado nem traz a taxa de serviço). Conta
//     antiga sem formas gravadas vale o total gravado no pagamento ou, sem ele, a soma dos itens não cancelados. Conta com formas, mas zerada (tudo cancelado
//     ou 100% cortesia) vale 0 e não conta como venda.
//  3. Pedidos da mesma conta (mesmo `payment_id`; sem ele, mesma mesa + mesmas formas + mesmo total + mesmo operador + mesmo turno; sem formas, o próprio
//     pedido) somam UMA vez.
//  4. O DIA da venda é o dia em que foi PAGA, no fuso de São Paulo (UTC-3, sem horário de verão). Quando o pagamento não grava a hora, vale o dia em que o
//     pedido foi aberto. Conta com vários pedidos: o dia do pedido mais antigo (a conta abre ali). O dia pelo `created_at` fica à parte, para achar venda que
//     o app põe no dia errado (pedido `pending` reaproveitado: pago hoje, aberto há 3 dias). Ticket 31: a linha do Histórico mostra o instante do pagamento
//     quando ele é gravado (senão, a hora do pedido principal) e os itens cancelados valem o dia da conta.
//  5. Item cancelado fica fora de tudo (produto vendido, contagem de itens, total do item) e aparece só nos cancelados. Produto-taxa (fee_type) não é produto
//     vendido: a taxa lançada como item conta na taxa de serviço.
//  6. Taxa de serviço da conta = o que foi pago acima dos itens (menos desconto), até o percentual da loja (meio centavo para cima, +1 centavo de folga) mais a
//     taxa lançada como item; o que passar disso é "pago a mais" (gorjeta) e não é taxa. Loja que não cobra taxa: só a lançada como item. Conta sem valor
//     recebido não tem taxa. A cortesia quita parte da conta inteira (itens + taxa), então conta como "pago" para achar a taxa, mas não é faturamento e aparece à parte.
//  7. Por forma de pagamento: soma de cada forma (sem cortesia) nas contas vendidas, e quantas contas usaram a forma.
//  8. Por produto: quantidade e valor (preço gravado x quantidade) dos itens não cancelados e que não são taxa, nas contas vendidas. O nome do produto traz
//     os adicionais escolhidos entre parênteses (ex.: "Pizza (Catupiry)"); produto "A ou B" com a escolha feita ganha o nome da escolha.
//  9. Por garçom: "quem lançou" = nome gravado no item; item do cliente pelo QR = "Cliente pelo QR"; sem nome, quem recebeu a conta; sem ninguém, "Equipe".
//     "Quem recebeu" = operador do pagamento, valor da conta inteira (sem registro = "Sem registro").
// 10. Fuso: o "dia" e o "mês" são os de São Paulo, nunca os de UTC (venda às 23h de 31/10 é outubro).

export type Cent = number

export type FormaGab = { metodo: string; centavos: Cent; bandeira?: string | null }
export type PagamentoGab = {
  paymentId?: string | null
  /** marcador `emitir_nota` gravado no pagamento (é o que o filtro "Com nota" do Histórico lê) */
  emitirNota?: boolean
  /** null = pagamento antigo sem formas gravadas; [] = formas vazias (conta zerada) */
  formas: FormaGab[] | null
  totalCent?: Cent | null
  operadorId?: string | null
  operadorNome?: string | null
  turnoId?: string | null
  /** instante do pagamento (ISO), quando o pagamento grava */
  pagoEm?: string | null
}
export type ItemGab = {
  produtoId: string | null
  produto: string
  categoriaId: string | null
  qtd: number
  precoCent: Cent
  cancelado: boolean
  taxa: 'percent' | 'fixed' | null
  lancouNome: string | null
  lancouPapel: string | null
  opcoes: string[]
  /** dia (SP) do pedido a que o item pertence; preenchido por montarContas nos cancelados */
  dia?: string
}
export type PedidoGab = {
  id: string
  mesaId: string | null
  mesaNumero: string | null
  tipo: string // 'table' | 'counter'
  status: string
  criadoEm: string // ISO UTC
  descontoCent: Cent
  clienteNome?: string | null
  /** última atualização da linha (ISO); o robô usa para saber quando ele mesmo pagou */
  atualizadoEm?: string | null
  pagamento: PagamentoGab | null
  itens: ItemGab[]
  /** quando se SABE o instante real do pagamento por fora da tabela (ex.: o robô acabou de pagar) */
  pagoEmConhecido?: string | null
}
export type LojaGab = { cobraTaxa: boolean; taxa10000: number }

export const CORTESIA = 'COURTESY'
export const FUSO = 'America/Sao_Paulo'

// ---------------- datas (fuso de São Paulo) ----------------
const fmtDia = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO, year: 'numeric', month: '2-digit', day: '2-digit' })
/** 'AAAA-MM-DD' do instante, no fuso de São Paulo. */
export const diaSP = (iso: string): string => fmtDia.format(new Date(iso))
export const mesDe = (dia: string): string => dia.slice(0, 7)
const fmtHora = new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
/** 'DD/MM/AAAA HH:MM' do instante, no fuso de São Paulo (igual ao que a tela do Histórico mostra). */
export const dataHoraSP = (iso: string): string => fmtHora.format(new Date(iso)).replace(',', '').replace(/\s+/g, ' ')
/** Dia da semana (0 = domingo) do dia 'AAAA-MM-DD'. */
export const diaDaSemana = (dia: string): number => new Date(`${dia}T12:00:00Z`).getUTCDay()
export const somarDias = (dia: string, n: number): string => new Date(new Date(`${dia}T12:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10)
export const diasEntre = (de: string, ate: string): string[] => {
  const out: string[] = []
  for (let d = de; d <= ate; d = somarDias(d, 1)) out.push(d)
  return out
}

// ---------------- dinheiro ----------------
/** Reais (número do banco, ex.: 37.18 ou "37.18") para centavos inteiros. */
export const centavos = (reais: number | string | null | undefined): Cent => Math.round(Number(reais ?? 0) * 100 + (Number(reais ?? 0) >= 0 ? 1e-7 : -1e-7))
const meioParaCima = (n: number, d: number): number => Math.floor((2 * n + d) / (2 * d))
/** Taxa de serviço de uma base em centavos, percentual em 1/10000 (1000 = 10%): meio centavo para cima. */
export const taxaSobre = (baseCent: Cent, taxa10000: number): Cent => (baseCent <= 0 ? 0 : meioParaCima(baseCent * taxa10000, 10000))

// ---------------- nomes ----------------
const semAcento = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
/** Mesma pessoa com grafias diferentes (maiúscula, acento, espaço a mais). */
export const normalizarNome = (t: string): string => semAcento(t).replace(/\s+/g, ' ')

/** Nome do produto como a tela mostra: com os adicionais entre parênteses; "A ou B" com a escolha feita vira a escolha. */
export function nomeDoProduto(produto: string, opcoes: string[]): string {
  const m = produto.match(/^(.+?) ou (\S+)(.*)$/i)
  let nome = produto
  let adicionais = opcoes
  if (m) {
    const [, a, b, resto] = m
    const idx = opcoes.findIndex((o) => semAcento(o).includes(semAcento(a)) || semAcento(o).includes(semAcento(b)))
    if (idx >= 0) {
      const escolha = opcoes[idx].trim()
      const n = semAcento(escolha)
      nome = n === semAcento(a) || n === semAcento(b) ? `${escolha}${resto}` : `${escolha.charAt(0).toUpperCase()}${escolha.slice(1)}${resto}`
      adicionais = opcoes.filter((_, i) => i !== idx)
    }
  }
  return adicionais.length > 0 ? `${nome} (${adicionais.join(', ')})` : nome
}

// ---------------- contas ----------------
export type Conta = {
  chave: string
  pedidoIds: string[]
  principalId: string
  tipo: string
  mesaNumero: string | null
  cliente: string | null
  /** instante do pedido principal (o que a tela do Histórico mostrava antes do ticket 31; hoje só quando o pagamento não grava a hora) */
  abertoEm: string
  /** o que a linha do Histórico mostra: o instante do pagamento quando o pagamento o grava (ticket 31); senão, a hora do pedido principal */
  noHistoricoEm: string
  /** dia em que a venda foi paga (regra 4) */
  dia: string
  /** dia do `created_at` mais antigo da conta: o que o app usa */
  diaCriacao: string
  /** a data real do pagamento é conhecida (pago_em gravado ou informado) */
  pagamentoConhecido: boolean
  valorCent: Cent
  brutoCent: Cent
  cortesiaCent: Cent
  formas: Record<string, Cent>
  taxaCent: Cent
  excessoCent: Cent
  itensCent: Cent
  descontoCent: Cent
  itens: ItemGab[] // ativos, sem taxa
  itensTaxa: ItemGab[] // ativos que são produto-taxa
  cancelados: ItemGab[]
  nItensAtivos: number // linhas de item não canceladas (inclui taxa): é o "N itens" do Histórico
  recebeu: string
  vendida: boolean // valor > 0
}

const ehPagamentoDeFormas = (p: PagamentoGab | null): p is PagamentoGab & { formas: FormaGab[] } => !!p && Array.isArray(p.formas)

/** Chave da conta paga (regra 3). */
export function chaveDaConta(o: PedidoGab): string {
  const p = o.pagamento
  if (p?.paymentId) return `pid|${p.paymentId}`
  if (!ehPagamentoDeFormas(p)) return `pedido|${o.id}`
  const formas = p.formas.map((f) => `${f.metodo}:${f.centavos}:${f.bandeira ?? ''}`).join(',')
  return `mesa|${o.mesaId ?? o.id}|${formas}|${p.totalCent ?? ''}|${p.operadorId ?? ''}|${p.turnoId ?? ''}`
}

const somaItens = (is: ItemGab[]) => is.reduce((s, i) => s + i.precoCent * i.qtd, 0)

export function montarContas(pedidos: PedidoGab[], loja: LojaGab): Conta[] {
  const grupos = new Map<string, PedidoGab[]>()
  for (const o of pedidos) {
    if (o.status !== 'delivered') continue
    const k = chaveDaConta(o)
    ;(grupos.get(k) ?? grupos.set(k, []).get(k)!).push(o)
  }
  const out: Conta[] = []
  for (const [chave, g] of grupos) {
    const ordenados = [...g].sort((a, b) => a.criadoEm.localeCompare(b.criadoEm) || a.id.localeCompare(b.id))
    const todos = ordenados.flatMap((o) => o.itens)
    const ativos = todos.filter((i) => !i.cancelado)
    const itens = ativos.filter((i) => !i.taxa)
    const itensTaxa = ativos.filter((i) => i.taxa)
    const nProd = (o: PedidoGab) => o.itens.filter((i) => !i.cancelado && !i.taxa).length
    // pedido principal: o de mais itens (empate: o mais antigo)
    const principal = ordenados.reduce((a, b) => (nProd(b) > nProd(a) ? b : a), ordenados[0])
    const pag = ordenados.find((o) => o.pagamento)?.pagamento ?? null
    const itensCent = somaItens(itens)
    const taxaItemCent = somaItens(itensTaxa.filter((i) => i.taxa === 'percent'))
    const outrasCent = somaItens(itensTaxa.filter((i) => i.taxa === 'fixed'))
    const descontoCent = ordenados.reduce((s, o) => s + o.descontoCent, 0)

    let brutoCent: Cent
    let valorCent: Cent
    const formas: Record<string, Cent> = {}
    if (ehPagamentoDeFormas(pag)) {
      brutoCent = pag.formas.reduce((s, f) => s + f.centavos, 0)
      valorCent = pag.formas.filter((f) => f.metodo !== CORTESIA).reduce((s, f) => s + f.centavos, 0)
      for (const f of pag.formas) if (f.metodo !== CORTESIA) formas[f.metodo] = (formas[f.metodo] ?? 0) + f.centavos
    } else {
      valorCent = pag?.totalCent != null ? pag.totalCent : itensCent + taxaItemCent + outrasCent
      brutoCent = valorCent
    }
    const cortesiaCent = brutoCent - valorCent
    let taxaCent = 0
    let excessoCent = 0
    if (valorCent > 0) {
      const taxaAuto = Math.max(brutoCent - (itensCent - descontoCent) - taxaItemCent - outrasCent, 0)
      const teto = taxaSobre(Math.max(itensCent - descontoCent, 0), loja.taxa10000) + 1
      const ok = loja.cobraTaxa ? Math.min(taxaAuto, teto) : 0
      taxaCent = ok + taxaItemCent
      excessoCent = Math.max(taxaAuto - ok, 0)
    }
    const pagoEm = ordenados.map((o) => o.pagoEmConhecido ?? o.pagamento?.pagoEm ?? null).find((x) => !!x) ?? null
    out.push({
      chave,
      pedidoIds: ordenados.map((o) => o.id),
      principalId: principal.id,
      tipo: principal.tipo,
      mesaNumero: principal.mesaNumero,
      cliente: principal.clienteNome ?? null,
      abertoEm: principal.criadoEm,
      noHistoricoEm: pagoEm ?? principal.criadoEm,
      dia: diaSP(pagoEm ?? ordenados[0].criadoEm),
      diaCriacao: diaSP(ordenados[0].criadoEm),
      pagamentoConhecido: !!pagoEm,
      valorCent, brutoCent, cortesiaCent, formas, taxaCent, excessoCent, itensCent, descontoCent,
      itens, itensTaxa, cancelados: ordenados.flatMap((o) => o.itens.filter((i) => i.cancelado && !i.taxa).map((i) => ({ ...i, dia: diaSP(pagoEm ?? ordenados[0].criadoEm) }))), // ticket 31: o item cancelado entra no dia da CONTA (pagamento), como o resto do relatório
      nItensAtivos: ativos.length,
      recebeu: (pag?.operadorNome ?? '').trim() || 'Sem registro',
      vendida: valorCent > 0,
    })
  }
  return out.sort((a, b) => b.abertoEm.localeCompare(a.abertoEm) || a.chave.localeCompare(b.chave))
}

// ---------------- agregados ----------------
export type Janela = { de?: string; ate?: string } // dias 'AAAA-MM-DD' inclusivos, no fuso de São Paulo
const naJanela = (dia: string, j?: Janela) => (!j?.de || dia >= j.de) && (!j?.ate || dia <= j.ate)

export const vendidas = (cs: Conta[], j?: Janela, modo: 'pagamento' | 'criacao' = 'pagamento') =>
  cs.filter((c) => c.vendida && naJanela(modo === 'pagamento' ? c.dia : c.diaCriacao, j))

export type Totais = {
  faturamentoCent: Cent; contas: number; ticketCent: Cent; itens: number; taxaCent: Cent; cortesiaCent: Cent; excessoCent: Cent
  canceladosQtd: number; canceladosCent: Cent; mesasAtendidas: number; maiorContaCent: Cent
}
export function totais(cs: Conta[], j?: Janela, modo: 'pagamento' | 'criacao' = 'pagamento'): Totais {
  const v = vendidas(cs, j, modo)
  const faturamentoCent = v.reduce((s, c) => s + c.valorCent, 0)
  // item cancelado conta mesmo quando a conta inteira foi cancelada (conta zerada): é o que o dono quer saber ("quanto cancelaram")
  // (cada item cancelado vale no dia do pedido a que pertence; conta com pedidos em dias diferentes reparte os itens)
  const canc = cs.flatMap((c) => c.cancelados).filter((i) => naJanela(i.dia!, j))
  return {
    faturamentoCent, contas: v.length,
    ticketCent: v.length ? Math.round(faturamentoCent / v.length) : 0,
    itens: v.reduce((s, c) => s + c.itens.reduce((q, i) => q + i.qtd, 0), 0),
    taxaCent: v.reduce((s, c) => s + c.taxaCent, 0),
    cortesiaCent: v.reduce((s, c) => s + c.cortesiaCent, 0),
    excessoCent: v.reduce((s, c) => s + c.excessoCent, 0),
    canceladosQtd: canc.reduce((s, i) => s + i.qtd, 0),
    canceladosCent: somaItens(canc),
    mesasAtendidas: new Set(v.filter((c) => c.tipo !== 'counter').map((c) => c.mesaNumero ?? '?')).size,
    maiorContaCent: v.reduce((m, c) => Math.max(m, c.valorCent), 0),
  }
}

export type PorDia = { dia: string; valorCent: Cent; contas: number }
export function faturamentoPorDia(cs: Conta[], j?: Janela, modo: 'pagamento' | 'criacao' = 'pagamento'): Map<string, PorDia> {
  const m = new Map<string, PorDia>()
  for (const c of vendidas(cs, j, modo)) {
    const d = modo === 'pagamento' ? c.dia : c.diaCriacao
    const cur = m.get(d) ?? { dia: d, valorCent: 0, contas: 0 }
    cur.valorCent += c.valorCent
    cur.contas += 1
    m.set(d, cur)
  }
  return m
}
export function faturamentoPorMes(porDia: Map<string, PorDia>): Map<string, { mes: string; valorCent: Cent; contas: number }> {
  const m = new Map<string, { mes: string; valorCent: Cent; contas: number }>()
  for (const d of porDia.values()) {
    const cur = m.get(mesDe(d.dia)) ?? { mes: mesDe(d.dia), valorCent: 0, contas: 0 }
    cur.valorCent += d.valorCent
    cur.contas += d.contas
    m.set(cur.mes, cur)
  }
  return m
}

export function porForma(cs: Conta[], j?: Janela): Map<string, { metodo: string; valorCent: Cent; contas: number }> {
  const m = new Map<string, { metodo: string; valorCent: Cent; contas: number }>()
  for (const c of vendidas(cs, j)) {
    for (const [metodo, v] of Object.entries(c.formas)) {
      const cur = m.get(metodo) ?? { metodo, valorCent: 0, contas: 0 }
      cur.valorCent += v
      cur.contas += 1
      m.set(metodo, cur)
    }
  }
  return m
}

export type LinhaProdutoGab = { nome: string; qtd: number; valorCent: Cent }
/** Produtos vendidos (itens ativos e que não são taxa), por nome com adicionais. Com `incluirTaxas`, as taxas lançadas como item entram (é o que o Histórico "Por produto" soma). */
export function porProduto(cs: Conta[], j?: Janela, incluirTaxas = false): Map<string, LinhaProdutoGab> {
  const m = new Map<string, LinhaProdutoGab>()
  for (const c of vendidas(cs, j)) {
    for (const i of incluirTaxas ? [...c.itens, ...c.itensTaxa] : c.itens) {
      const nome = nomeDoProduto(i.produto, i.opcoes)
      const cur = m.get(nome) ?? { nome, qtd: 0, valorCent: 0 }
      cur.qtd += i.qtd
      cur.valorCent += i.precoCent * i.qtd
      m.set(nome, cur)
    }
  }
  return m
}
/** Soma por produto SEM os adicionais no nome (junta "Pizza" e "Pizza (Catupiry)"). */
export function porProdutoBase(cs: Conta[], j?: Janela): Map<string, LinhaProdutoGab> {
  const m = new Map<string, LinhaProdutoGab>()
  for (const c of vendidas(cs, j)) {
    for (const i of c.itens) {
      const cur = m.get(i.produto) ?? { nome: i.produto, qtd: 0, valorCent: 0 }
      cur.qtd += i.qtd
      cur.valorCent += i.precoCent * i.qtd
      m.set(i.produto, cur)
    }
  }
  return m
}

/** Quem lançou cada item (regra 9), por nome normalizado. */
export function porGarcom(cs: Conta[], j?: Janela, normalizar = true): Map<string, { nome: string; itens: number; valorCent: Cent; contas: number }> {
  const m = new Map<string, { nome: string; itens: number; valorCent: Cent; contas: Set<string> }>()
  for (const c of vendidas(cs, j)) {
    for (const i of c.itens) {
      const nome = i.lancouPapel === 'cliente' ? 'Cliente pelo QR' : (i.lancouNome ?? '').trim() || (c.recebeu !== 'Sem registro' ? c.recebeu : 'Equipe')
      const k = normalizar ? normalizarNome(nome) : nome.trim()
      const cur = m.get(k) ?? { nome, itens: 0, valorCent: 0, contas: new Set<string>() }
      cur.itens += i.qtd
      cur.valorCent += i.precoCent * i.qtd
      cur.contas.add(c.chave)
      m.set(k, cur)
    }
  }
  return new Map([...m].map(([k, v]) => [k, { nome: v.nome, itens: v.itens, valorCent: v.valorCent, contas: v.contas.size }]))
}
/** Quem recebeu (operador do pagamento): valor da conta inteira e número de contas. */
export function porOperador(cs: Conta[], j?: Janela): Map<string, { nome: string; valorCent: Cent; contas: number }> {
  const m = new Map<string, { nome: string; valorCent: Cent; contas: number }>()
  for (const c of vendidas(cs, j)) {
    const cur = m.get(c.recebeu) ?? { nome: c.recebeu, valorCent: 0, contas: 0 }
    cur.valorCent += c.valorCent
    cur.contas += 1
    m.set(c.recebeu, cur)
  }
  return m
}

/** Contas que o app põe num dia diferente do dia do pagamento (pedido aberto num dia, pago em outro). */
export function contasNoDiaErrado(cs: Conta[]): Conta[] {
  return cs.filter((c) => c.vendida && c.pagamentoConhecido && c.dia !== c.diaCriacao)
}

// ---------------- Resumo: janelas móveis ----------------
/** Semana de domingo a sábado (o Resumo segue o calendário brasileiro). Devolve o dia de início da semana de `dia`. */
export const inicioDaSemana = (dia: string): string => somarDias(dia, -diaDaSemana(dia))
export const janelaDoResumo = (hoje: string, tipo: 'hoje' | 'semana' | 'mes'): Janela =>
  tipo === 'hoje' ? { de: hoje, ate: hoje } : tipo === 'semana' ? { de: inicioDaSemana(hoje), ate: somarDias(inicioDaSemana(hoje), 6) } : { de: `${hoje.slice(0, 8)}01`, ate: `${hoje.slice(0, 8)}31` }

// ---------------- formatação ----------------
export const brl = (c: Cent): string => {
  const neg = c < 0
  const a = Math.abs(c)
  return `${neg ? '-' : ''}${Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${String(a % 100).padStart(2, '0')}`
}
