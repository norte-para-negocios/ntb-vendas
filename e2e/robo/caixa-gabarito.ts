// Gabarito do caixa e do fechamento do Vendas (ticket 19): refaz o resumo de um turno (`cash_shifts`) a partir dos pagamentos, sangrias,
// suprimentos, trocos e cancelamentos DO TURNO. SÓ função pura, em centavos inteiros: não importa lib/faturamento.ts, lib/caixaResumo.ts nem chama RPC.
//
// Regra do dono, em palavras (escrita do AGENTS.md "Caixa por operador" e "Faturamento certo e fechamento destrinchado"; o código do app só serviu para CONFERIR):
//  1. Um turno só enxerga o que foi pago COM ELE: pagamento de outro turno (mesmo do mesmo operador, em outro dia) ou de outro operador não entra.
//  2. O que cada forma recebeu é o LÍQUIDO: dinheiro entregue menos o troco. O troco só sai do dinheiro (conta-gabarito.troco).
//  3. Cortesia não é faturamento: aparece à parte, fora do "Total vendido" e do ticket médio. Conta toda de cortesia não conta como conta paga.
//  4. Pagamento estornado/cancelado sai do turno inteiro (formas, bandeiras, total e dinheiro esperado).
//  5. Dinheiro esperado na gaveta = fundo de troco + dinheiro líquido recebido + suprimentos - sangrias.
//  6. Diferença = dinheiro contado - dinheiro esperado (sobra positiva, falta negativa).
//  7. Ticket médio = total vendido / contas pagas, em centavos, meio centavo para cima. Sem conta paga = sem ticket.
//  8. Cartão: cada bandeira separada por tipo (crédito/débito); só crédito e débito têm bandeira.
import { troco, type Pagamento } from './conta-gabarito.ts'

export type FormaCaixa = Pagamento & { bandeira?: string | null }
export type ContaPaga = {
  id: string
  turno: string
  operador: string
  /** Total da conta (itens - desconto + taxa), o que os pagamentos precisavam cobrir. Serve para achar o troco. */
  totalCent: number
  formas: FormaCaixa[]
  /** Pagamento estornado/cancelado depois de feito. */
  estornada?: boolean
  /** Decomposição da conta (opcional; usada pelo "fechamento destrinchado"). Itens vivos, taxa de serviço e o que foi cancelado antes de pagar. */
  itensCent?: number
  qtdItens?: number
  taxaCent?: number
  canceladoCent?: number
  canceladoQtd?: number
}
export type MovimentoCaixa = { turno: string; tipo: 'sangria' | 'suprimento'; valorCent: number }
export type TurnoGab = { id: string; operador: string; fundoCent: number }

export type ResumoTurno = {
  /** Líquido por forma: dinheiro/credito/debito/pix/cortesia (só as que tiveram valor). */
  porForma: Record<string, number>
  /** Crédito e débito por bandeira, chave "credito|visa". */
  porCartao: Record<string, number>
  contas: number
  /** Total vendido = formas sem cortesia, líquido. */
  vendidoCent: number
  cortesiaCent: number
  ticketMedioCent: number | null
  sangriaCent: number
  suprimentoCent: number
  dinheiroEsperadoCent: number
  porOperador: Record<string, { contas: number; vendidoCent: number }>
}

/** Líquido de uma conta: as formas com o troco já descontado do dinheiro (o troco sai todo do dinheiro). */
export function liquidoDaConta(c: ContaPaga): FormaCaixa[] {
  let resta = troco(c.totalCent, c.formas)
  return c.formas.map((f) => {
    if (f.forma !== 'dinheiro' || resta <= 0) return f
    const tira = Math.min(resta, f.valorCent)
    resta -= tira
    return { ...f, valorCent: f.valorCent - tira }
  })
}

const meioParaCima = (n: number, d: number) => Math.floor((2 * n + d) / (2 * d))

export function resumoDoTurno(turno: TurnoGab, contas: ContaPaga[], movimentos: MovimentoCaixa[]): ResumoTurno {
  const porForma: Record<string, number> = {}
  const porCartao: Record<string, number> = {}
  const porOperador: Record<string, { contas: number; vendidoCent: number }> = {}
  let vendido = 0, cortesia = 0, n = 0
  for (const c of contas) {
    if (c.turno !== turno.id || c.estornada) continue
    const formas = liquidoDaConta(c)
    let daConta = 0
    for (const f of formas) {
      if (f.valorCent === 0) continue
      porForma[f.forma] = (porForma[f.forma] ?? 0) + f.valorCent
      if (f.forma === 'cortesia') { cortesia += f.valorCent; continue }
      daConta += f.valorCent
      if ((f.forma === 'credito' || f.forma === 'debito') && f.bandeira) { const k = `${f.forma}|${f.bandeira}`; porCartao[k] = (porCartao[k] ?? 0) + f.valorCent }
    }
    vendido += daConta
    if (daConta > 0) {
      n++
      const o = (porOperador[c.operador] ??= { contas: 0, vendidoCent: 0 })
      o.contas++; o.vendidoCent += daConta
    }
  }
  const mov = movimentos.filter((m) => m.turno === turno.id)
  const sangria = mov.filter((m) => m.tipo === 'sangria').reduce((s, m) => s + m.valorCent, 0)
  const suprimento = mov.filter((m) => m.tipo === 'suprimento').reduce((s, m) => s + m.valorCent, 0)
  return {
    porForma, porCartao, contas: n, vendidoCent: vendido, cortesiaCent: cortesia,
    ticketMedioCent: n > 0 ? meioParaCima(vendido, n) : null,
    sangriaCent: sangria, suprimentoCent: suprimento,
    dinheiroEsperadoCent: turno.fundoCent + (porForma.dinheiro ?? 0) + suprimento - sangria,
    porOperador,
  }
}

/** Diferença do fechamento: contado - esperado. */
export const diferencaDoCaixa = (contadoCent: number, esperadoCent: number) => contadoCent - esperadoCent

export type FaturamentoTurno = { itensCent: number; qtdItens: number; taxaCent: number; taxaContas: number; canceladoCent: number; canceladoQtd: number; faturadoCent: number }

/** Fechamento destrinchado: itens - desconto + taxa + ... = faturado. Sem desconto nem cortesia nos roteiros do robô; só conta paga (não estornada, com valor recebido). */
export function faturamentoDoTurno(turno: TurnoGab, contas: ContaPaga[]): FaturamentoTurno {
  const f: FaturamentoTurno = { itensCent: 0, qtdItens: 0, taxaCent: 0, taxaContas: 0, canceladoCent: 0, canceladoQtd: 0, faturadoCent: 0 }
  for (const c of contas) {
    if (c.turno !== turno.id || c.estornada) continue
    const liquido = liquidoDaConta(c).filter((x) => x.forma !== 'cortesia').reduce((s, x) => s + x.valorCent, 0)
    if (liquido <= 0) continue
    f.itensCent += c.itensCent ?? 0
    f.qtdItens += c.qtdItens ?? 0
    f.taxaCent += c.taxaCent ?? 0
    if ((c.taxaCent ?? 0) > 0) f.taxaContas++
    f.canceladoCent += c.canceladoCent ?? 0
    f.canceladoQtd += c.canceladoQtd ?? 0
    f.faturadoCent += liquido
  }
  return f
}

// ---- Leitura do PAPEL do fechamento (texto da fila print_jobs ou do navegador) ----
export type LinhaPapel = { rotulo: string; valorCent: number | null; texto: string }
const NUM_PAPEL = /^(.*?)\s+(-?\d[\d.]*,\d{2}|-|\d+)$/
const centDe = (t: string): number => { const neg = t.startsWith('-'); const m = t.replace('-', '').match(/^(\d[\d.]*),(\d{2})$/); return m ? (neg ? -1 : 1) * (Number(m[1].replace(/\./g, '')) * 100 + Number(m[2])) : NaN }
/** Divide o papel em seções ("*** Resumo de Vendas ***") e cada linha em rótulo + valor (centavos; contagem inteira vira valor em unidades, "-" = sem valor). */
export function lerSecoesDoPapel(texto: string): Record<string, LinhaPapel[]> {
  const out: Record<string, LinhaPapel[]> = { '': [] }
  let atual = ''
  for (const bruta of texto.split(/\r?\n/)) {
    const l = bruta.trimEnd()
    const h = l.match(/^\*\*\* (.+) \*\*\*$/)
    if (h) { atual = h[1]; out[atual] = []; continue }
    if (!l.trim() || /^[=\-]+$/.test(l.trim())) continue
    const m = l.trim().match(NUM_PAPEL)
    if (!m) { out[atual].push({ rotulo: l.trim(), valorCent: null, texto: l.trim() }); continue }
    const v = m[2] === '-' ? null : /,/.test(m[2]) ? centDe(m[2]) : Number(m[2])
    out[atual].push({ rotulo: m[1].trim(), valorCent: v, texto: l.trim() })
  }
  return out
}
