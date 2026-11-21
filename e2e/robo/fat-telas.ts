// Leitura do texto das telas de relatório do Norte Vendas (ticket 20): funções puras que transformam o `innerText` da tela em números. Sem navegador.
import { centavosDeTexto } from './conta-gabarito.ts'
import type { Cent } from './fat-gabarito.ts'

/** "R$ 1.234,56" -> 123456. Sem número = null. */
export const cent = (t: string | undefined | null): Cent | null => (t == null ? null : centavosDeTexto(t))
const inteiro = (t: string | undefined | null): number | null => { const m = (t ?? '').replace(/\./g, '').match(/-?\d+/); return m ? Number(m[0]) : null }

const ROTULOS_KPI: Record<string, string> = {
  FATURAMENTO: 'faturamento', 'VENDIDO (FILTRO)': 'faturamento', CONTAS: 'contas', 'TICKET MÉDIO': 'ticket', 'ITENS VENDIDOS': 'itens', 'MESAS ATENDIDAS': 'mesas',
  'TAXA DE SERVIÇO': 'taxa', CORTESIAS: 'cortesia', 'MAIOR CONTA': 'maior', 'ITENS CANCELADOS': 'canceladosQtd', 'VALOR CANCELADO': 'canceladosValor',
}
export type KpisRelatorio = Partial<Record<'faturamento' | 'ticket' | 'taxa' | 'cortesia' | 'maior' | 'canceladosValor', Cent> & Record<'contas' | 'itens' | 'mesas' | 'canceladosQtd', number>>

/** Cartões do topo da aba Visão geral dos Relatórios ("FATURAMENTO\n\nR$ 0,00\n\n..."). */
export function lerKpisRelatorio(texto: string): KpisRelatorio {
  const linhas = texto.split('\n').map((l) => l.trim()).filter((l) => l !== '')
  const out: Record<string, number> = {}
  for (let i = 0; i < linhas.length - 1; i++) {
    const chave = ROTULOS_KPI[linhas[i]]
    if (!chave || out[chave] !== undefined) continue
    const v = linhas[i + 1]
    out[chave] = /^R\$/.test(v) ? (cent(v) ?? NaN) : (inteiro(v) ?? NaN)
  }
  return out as KpisRelatorio
}

export type LinhaForma = { rotulo: string; contas: number; centavos: Cent }
/** Seção "Formas de pagamento" da Visão geral: "Crédito · 396\n58%\nR$ 85.325,75". */
export function lerFormas(texto: string): LinhaForma[] {
  const i = texto.indexOf('Formas de pagamento')
  if (i < 0) return []
  const resto = texto.slice(i)
  const fim = resto.search(/\nVendas por categoria/)
  const linhas = (fim > 0 ? resto.slice(0, fim) : resto).split('\n').map((l) => l.trim()).filter((l) => l !== '')
  const out: LinhaForma[] = []
  for (let k = 0; k < linhas.length; k++) {
    const m = linhas[k].match(/^(.+?) · (\d+)$/)
    if (!m) continue
    const valor = linhas.slice(k + 1, k + 4).find((l) => /^R\$/.test(l))
    if (valor) out.push({ rotulo: m[1], contas: Number(m[2]), centavos: cent(valor)! })
  }
  return out
}

/** "Mesas · 670 contas\n99%\nR$ 146.694,30" e "Balcão · 53 contas ...". */
export function lerMesasBalcao(texto: string): { mesa?: { contas: number; centavos: Cent }; balcao?: { contas: number; centavos: Cent } } {
  const linhas = texto.split('\n').map((l) => l.trim()).filter((l) => l !== '')
  const out: any = {}
  for (let k = 0; k < linhas.length; k++) {
    const m = linhas[k].match(/^(Mesas|Balcão) · (\d+) contas$/)
    if (!m) continue
    const valor = linhas.slice(k + 1, k + 4).find((l) => /^R\$/.test(l))
    if (valor) out[m[1] === 'Mesas' ? 'mesa' : 'balcao'] = { contas: Number(m[2]), centavos: cent(valor)! }
  }
  return out
}

export type LinhaHistorico = { dataHora: string; tipo: string; cliente: string; itens: number; centavos: Cent }
/** Linhas da tabela do Histórico por venda (colunas separadas por tabulação no innerText). */
export function lerLinhasHistorico(texto: string): LinhaHistorico[] {
  const out: LinhaHistorico[] = []
  for (const l of texto.split('\n')) {
    const m = l.match(/^(\d{2}\/\d{2}\/\d{4} \d{2}:\d{2})\t([^\t]+)\t([^\t]*)\t(\d+) (?:itens|item)\tR\$ ([\d.,]+)\s*$/)
    if (m) out.push({ dataHora: m[1], tipo: m[2].match(/^(Mesa|Balcão)/)?.[1] ?? m[2], cliente: m[3], itens: Number(m[4]), centavos: cent(`R$ ${m[5]}`)! })
  }
  return out
}

/** "R$ 237.694,31" / "1347" dos 3 cartões do topo do Histórico. */
export function lerKpisHistorico(texto: string): { faturamento?: Cent; vendas?: number; ticket?: Cent; registros?: number } {
  const m = texto.match(/Faturamento total\s*\n+\s*R\$ ([\d.,]+)\s*\n+\s*Vendas realizadas\s*\n+\s*([\d.]+)\s*\n+\s*Ticket médio\s*\n+\s*R\$ ([\d.,]+)/)
  const r = texto.match(/([\d.]+) registros?/)
  return { faturamento: m ? cent(`R$ ${m[1]}`)! : undefined, vendas: m ? inteiro(m[2])! : undefined, ticket: m ? cent(`R$ ${m[3]}`)! : undefined, registros: r ? inteiro(r[1])! : undefined }
}

/** Tabela de 3 colunas: "nome\tqtd\tR$ valor" (Por produto) ou "nome\tcontas\tR$ valor" (Por operador). */
export function lerTabela3(texto: string): { nome: string; n: number; centavos: Cent }[] {
  const out: { nome: string; n: number; centavos: Cent }[] = []
  for (const l of texto.split('\n')) {
    const m = l.match(/^([^\t]+)\t(\d+)\tR\$ ([\d.,]+)\s*$/)
    if (m) out.push({ nome: m[1].trim(), n: Number(m[2]), centavos: cent(`R$ ${m[3]}`)! })
  }
  return out
}

/** Tabela do Excel/Painel do Resumo: "Hoje ... R$ x ... Ticket médio R$ y Pedidos n Pedidos de mesa m" por bloco. */
export type BlocoResumo = { faturamento: Cent; ticket: Cent; pedidos: number; pedidosMesa: number }
export function lerResumo(texto: string): { hoje?: BlocoResumo; semana?: BlocoResumo; mes?: BlocoResumo; periodo?: { total: Cent; ticket: Cent; pedidos: number } } {
  const bloco = (rotulo: string): BlocoResumo | undefined => {
    const re = new RegExp(`${rotulo}\\s*\\n+\\s*R\\$ ([\\d.,]+)[\\s\\S]*?Ticket médio\\s*\\n\\s*R\\$ ([\\d.,]+)\\s*\\n\\s*Pedidos\\s*\\n\\s*(\\d+)\\s*\\n\\s*Pedidos de mesa\\s*\\n\\s*(\\d+)`)
    const m = texto.match(re)
    return m ? { faturamento: cent(`R$ ${m[1]}`)!, ticket: cent(`R$ ${m[2]}`)!, pedidos: Number(m[3]), pedidosMesa: Number(m[4]) } : undefined
  }
  const p = texto.match(/Total no período\s*\n+\s*R\$ ([\d.,]+)\s*\n+\s*Ticket médio\s*\n+\s*R\$ ([\d.,]+)\s*\n+\s*Número de pedidos\s*\n+\s*(\d+)/)
  return { hoje: bloco('Hoje'), semana: bloco('Esta semana'), mes: bloco('Este mês'), periodo: p ? { total: cent(`R$ ${p[1]}`)!, ticket: cent(`R$ ${p[2]}`)!, pedidos: Number(p[3]) } : undefined }
}

/** Tabela de exceções por operador: cabeçalho "Operador\t<tipos...>\tTotal" e linhas "nome\t3 · R$ 10,00\t—\t3". */
export function lerExcecoes(texto: string): { notasCanceladas?: { qtd: number; centavos: Cent }; porOperador: { operador: string; celulas: Record<string, { qtd: number; centavos: Cent }>; total: number }[] } {
  const linhas = texto.split('\n')
  const cab = linhas.findIndex((l) => /^Operador\t/.test(l))
  const porOperador: { operador: string; celulas: Record<string, { qtd: number; centavos: Cent }>; total: number }[] = []
  if (cab >= 0) {
    const cols = linhas[cab].split('\t').slice(1, -1).map((c) => c.trim())
    for (let i = cab + 1; i < linhas.length; i++) {
      const p = linhas[i].split('\t')
      if (p.length < cols.length + 2) break
      const celulas: Record<string, { qtd: number; centavos: Cent }> = {}
      cols.forEach((c, k) => {
        const m = (p[k + 1] ?? '').match(/^(\d+)(?:\s*·\s*R\$ ([\d.,]+))?/)
        if (m) celulas[c] = { qtd: Number(m[1]), centavos: m[2] ? cent(`R$ ${m[2]}`)! : 0 }
      })
      porOperador.push({ operador: p[0].trim(), celulas, total: Number(p[p.length - 1]) })
    }
  }
  const nc = texto.match(/Notas fiscais canceladas no período:\s*(\d+)\s*\(R\$ ([\d.,]+)\)/)
  return { notasCanceladas: nc ? { qtd: Number(nc[1]), centavos: cent(`R$ ${nc[2]}`)! } : undefined, porOperador }
}

/** Cartões da aba Notas fiscais: "Todas 1206 / Autorizadas 1200 / Canceladas 4 / Em contingência 0 / Com erro ou pendentes 2". */
export function lerContagemNotas(texto: string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [rot, k] of [['Todas', 'todas'], ['Autorizadas', 'autorizadas'], ['Canceladas', 'canceladas'], ['Em contingência', 'contingencia'], ['Com erro ou pendentes', 'erro']] as const) {
    const m = texto.match(new RegExp(`${rot} (\\d+)`))
    if (m) out[k] = Number(m[1])
  }
  const tot = texto.match(/(\d+) notas?\b/)
  if (tot) out.listadas = Number(tot[1])
  return out
}

/** Números do PDF do relatório (texto extraído com `pdftotext -layout`): cartões do topo e tabela "Formas de pagamento". */
export function lerPdfPainel(texto: string): { recebido?: Cent; contas?: number; ticket?: Cent; itens?: number; taxa?: Cent; formas: Record<string, Cent> } {
  const linhas = texto.split('\n').map((l) => l.trimEnd())
  const valoresApos = (rotulo: string): string[] => {
    const i = linhas.findIndex((l) => l.includes(rotulo))
    if (i < 0) return []
    const cab = linhas[i].trim().split(/\s{2,}/)
    for (let k = i + 1; k < Math.min(i + 4, linhas.length); k++) {
      if (linhas[k].trim() === '') continue
      const v = linhas[k].trim().split(/\s{2,}/)
      return cab.map((c, n) => (c === rotulo ? v[n] ?? '' : '')).filter((x) => x !== '')
    }
    return []
  }
  const celula = (cab: string, rotulo: string): string | undefined => {
    const i = linhas.findIndex((l) => l.includes(cab))
    if (i < 0) return undefined
    const cols = linhas[i].trim().split(/\s{2,}/)
    const n = cols.indexOf(rotulo)
    if (n < 0) return undefined
    for (let k = i + 1; k < Math.min(i + 4, linhas.length); k++) if (linhas[k].trim() !== '') return linhas[k].trim().split(/\s{2,}/)[n]
    return undefined
  }
  void valoresApos
  const formas: Record<string, Cent> = {}
  for (const [rot, k] of [['Crédito', 'CREDIT'], ['Débito', 'DEBIT'], ['PIX', 'PIX'], ['Dinheiro', 'CASH']] as const) {
    const m = texto.match(new RegExp(`^\\s*${rot}\\s+R\\$ ([\\d.,]+)\\s+[\\d.,]+%`, 'm'))
    if (m) formas[k] = cent(`R$ ${m[1]}`)!
  }
  const rec = celula('TOTAL RECEBIDO', 'TOTAL RECEBIDO'), tk = celula('TOTAL RECEBIDO', 'TICKET MÉDIO'), ct = celula('TOTAL RECEBIDO', 'CONTAS PAGAS'), it = celula('TOTAL RECEBIDO', 'ITENS VENDIDOS'), tx = celula('CARTÃO DE CRÉDITO', 'TAXA DE SERVIÇO')
  return { recebido: rec ? cent(rec)! : undefined, contas: ct ? inteiro(ct) ?? undefined : undefined, ticket: tk ? cent(tk)! : undefined, itens: it ? inteiro(it) ?? undefined : undefined, taxa: tx ? cent(tx)! : undefined, formas }
}
