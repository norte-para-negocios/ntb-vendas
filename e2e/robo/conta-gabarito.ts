// Gabarito da conta do salão do Norte Vendas (ticket 16): conta independente, SÓ função pura (sem banco, sem navegador, sem importar lib/calc.ts
// nem chamar RPC do Vendas). Tudo em CENTAVOS inteiros, para o gabarito não herdar o ruído de ponto flutuante do app.
//
// Regra do dono, em palavras (escrita daqui do AGENTS.md e das regras de conta; o código do app só serviu para CONFERIR a regra, nunca é importado):
//  1. Preço da linha = (preço do produto + adicionais) x quantidade. Preço do produto = promoção (se existir e for menor que o preço) senão o preço;
//     preço por horário vale o MENOR entre esse preço e as regras ativas do dia/horário (janela [de, até), vira a meia-noite se de > até).
//  2. Adicionais SOMAM; num grupo "maior" (Sabor 1 + Sabor 2) só o adicional mais caro é cobrado (empate: o primeiro).
//  3. Item cancelado fica fora da conta.
//  4. Desconto (cupom ou valor) sai do subtotal ANTES da taxa; cupom percentual arredonda em centavos, cupom fixo nunca passa do total.
//     (Hoje o cupom está desligado na tela do cliente: o gabarito guarda a regra para quando ligar.)
//  5. Taxa de serviço = percentual da loja (0 a 100%; ausente ou inválido = 10%) sobre o subtotal, em centavos, meio centavo para cima;
//     só cobra se a loja cobra e a mesa não teve a taxa tirada.
//  6. Divisão igual: as partes somam o total; diferem no máximo 1 centavo; o centavo que sobra vai para as ÚLTIMAS partes.
//  7. Divisão por pessoa: cada pessoa paga o que consumiu mais a taxa dela; o centavo de arredondamento sobra/falta na ÚLTIMA pessoa,
//     para a soma bater com o total da mesa.
//  8. Troco = só do dinheiro: dinheiro entregue menos o que o dinheiro precisava cobrir (total menos o que cartão/PIX já pagaram); nunca negativo.

export type Dinheiro = number // centavos inteiros

export type Horario = {
  dias: number[] | null // 0 = domingo .. 6 = sábado; null/vazio = todos
  de: string // 'HH:MM'
  ate: string
  precoCent?: Dinheiro | null // preço fixo do período
  descontoPct?: number | null // ou desconto percentual sobre o preço-base
}
export type ProdutoGab = { precoCent: Dinheiro; promoCent?: Dinheiro | null; horarios?: Horario[] }
export type OpcaoGab = { grupo: string; acrescimoCent: Dinheiro; regra?: 'soma' | 'maior' }
export type LinhaGab = { produto: ProdutoGab; quantidade: number; opcoes?: OpcaoGab[]; cancelado?: boolean }
export type Agora = { dia: number; minutos: number } // dia da semana e minutos desde 00:00, no fuso da loja

const minutosDe = (hhmm: string): number => {
  const [h, m] = hhmm.split(':')
  return Number(h) * 60 + Number(m || 0)
}

/** Divisão inteira arredondando meio para cima (valores não negativos). */
const meioParaCima = (numerador: number, denominador: number): number => Math.floor((2 * numerador + denominador) / (2 * denominador))

export function horarioVale(h: Horario, agora: Agora): boolean {
  const de = minutosDe(h.de)
  const ate = minutosDe(h.ate)
  const diaOk = (d: number) => !h.dias || h.dias.length === 0 || h.dias.includes(d)
  if (de <= ate) return agora.minutos >= de && agora.minutos < ate && diaOk(agora.dia)
  // vira a meia-noite: a parte depois da meia-noite pertence ao dia em que a janela começou
  return (agora.minutos >= de && diaOk(agora.dia)) || (agora.minutos < ate && diaOk((agora.dia + 6) % 7))
}

/** Preço de 1 unidade do produto (sem adicionais) no momento `agora`. */
export function precoDoProduto(p: ProdutoGab, agora: Agora): Dinheiro {
  const base = p.promoCent != null && p.promoCent < p.precoCent ? p.promoCent : p.precoCent
  let melhor = base
  for (const h of p.horarios ?? []) {
    if (!horarioVale(h, agora)) continue
    const candidato = h.precoCent != null ? h.precoCent : meioParaCima(base * (100 - (h.descontoPct ?? 0)), 100)
    if (candidato < melhor) melhor = candidato
  }
  return melhor
}

/** Soma dos adicionais cobrados: grupo 'maior' cobra só o mais caro (o primeiro em empate); os demais somam. */
export function adicionaisCobrados(opcoes: OpcaoGab[] = []): Dinheiro {
  let soma = 0
  let maior: OpcaoGab | null = null
  for (const o of opcoes) {
    if (o.regra === 'maior') {
      if (!maior || o.acrescimoCent > maior.acrescimoCent) maior = o
    } else soma += o.acrescimoCent
  }
  return soma + (maior?.acrescimoCent ?? 0)
}

export function precoUnitarioDaLinha(l: LinhaGab, agora: Agora): Dinheiro {
  return precoDoProduto(l.produto, agora) + adicionaisCobrados(l.opcoes)
}

export function totalDaLinha(l: LinhaGab, agora: Agora): Dinheiro {
  return l.cancelado ? 0 : precoUnitarioDaLinha(l, agora) * l.quantidade
}

export function subtotal(linhas: LinhaGab[], agora: Agora): Dinheiro {
  return linhas.reduce((s, l) => s + totalDaLinha(l, agora), 0)
}

/** Taxa da loja como fração em 1/10000 (0,1 = 1000). Ausente, negativa, acima de 100% ou não numérica = 10%. */
export function taxaDaLoja(valor: unknown): number {
  const v = typeof valor === 'number' && Number.isFinite(valor) && valor >= 0 && valor <= 1 ? valor : 0.1
  return Math.round(v * 10000)
}

export function taxaDeServico(subtotalCent: Dinheiro, taxa10000: number): Dinheiro {
  return meioParaCima(subtotalCent * taxa10000, 10000)
}

export type CupomGab = { tipo: 'percent' | 'fixed'; valor: number } // percent: 10 = 10%; fixed: reais
export function descontoDoCupom(c: CupomGab, baseCent: Dinheiro): Dinheiro {
  if (baseCent <= 0) return 0
  if (c.tipo === 'percent') return meioParaCima(baseCent * Math.round(c.valor * 100), 10000)
  return Math.min(Math.round(c.valor * 100), baseCent)
}

export type ContaGab = { subtotal: Dinheiro; desconto: Dinheiro; taxa: Dinheiro; total: Dinheiro }
export type RegrasConta = { taxa10000: number; cobraTaxa: boolean; taxaRetirada?: boolean; cupom?: CupomGab | null; descontoCent?: Dinheiro }

/** Conta fechada: subtotal dos itens vivos, desconto (cupom ou valor), taxa sobre o que sobra e total. */
export function contaDaMesa(linhas: LinhaGab[], regras: RegrasConta, agora: Agora): ContaGab {
  const sub = subtotal(linhas, agora)
  const descCupom = regras.cupom ? descontoDoCupom(regras.cupom, sub) : 0
  const desconto = Math.min(sub, descCupom + (regras.descontoCent ?? 0))
  const base = sub - desconto
  const taxa = regras.cobraTaxa && !regras.taxaRetirada ? taxaDeServico(base, regras.taxa10000) : 0
  return { subtotal: sub, desconto, taxa, total: base + taxa }
}

/** Divisão igual: n partes que somam o total; o centavo que sobra vai para as últimas partes. */
export function dividirIgual(totalCent: Dinheiro, pessoas: number): Dinheiro[] {
  if (!Number.isInteger(pessoas) || pessoas < 1) throw new Error('pessoas deve ser inteiro >= 1')
  const base = Math.floor(totalCent / pessoas)
  const sobra = totalCent - base * pessoas
  return Array.from({ length: pessoas }, (_, i) => (i >= pessoas - sobra ? base + 1 : base))
}

/** Divisão por pessoa: cada uma paga o subtotal dela + a taxa dela; a ÚLTIMA absorve o centavo para a soma bater com o total da mesa. */
export function dividirPorPessoa(subtotaisCent: Dinheiro[], regras: Pick<RegrasConta, 'taxa10000' | 'cobraTaxa' | 'taxaRetirada'>): Dinheiro[] {
  const cobra = regras.cobraTaxa && !regras.taxaRetirada
  const comTaxa = (s: Dinheiro) => s + (cobra ? taxaDeServico(s, regras.taxa10000) : 0)
  const totalMesa = comTaxa(subtotaisCent.reduce((a, b) => a + b, 0))
  let acumulado = 0
  return subtotaisCent.map((s, i) => {
    const parte = i === subtotaisCent.length - 1 ? totalMesa - acumulado : comTaxa(s)
    acumulado += parte
    return parte
  })
}

export type Pagamento = { forma: 'dinheiro' | 'credito' | 'debito' | 'pix' | string; valorCent: Dinheiro }

/** Quanto ainda falta pagar (nunca negativo): dinheiro entregue conta cheio, como na tela. */
export function faltaPagar(totalCent: Dinheiro, pagamentos: Pagamento[]): Dinheiro {
  return Math.max(0, totalCent - pagamentos.reduce((s, p) => s + p.valorCent, 0))
}

/** Troco: só do dinheiro. Dinheiro precisava cobrir (total - o que não é dinheiro); o que passar disso volta. */
export function troco(totalCent: Dinheiro, pagamentos: Pagamento[]): Dinheiro {
  const dinheiro = pagamentos.filter((p) => p.forma === 'dinheiro').reduce((s, p) => s + p.valorCent, 0)
  const outros = pagamentos.filter((p) => p.forma !== 'dinheiro').reduce((s, p) => s + p.valorCent, 0)
  return Math.max(0, dinheiro - Math.max(0, totalCent - outros))
}

// ---- Maquininha do cartão (migration 195; botões "Maquininha" na tela de pagamento, abaixo da bandeira) ----
/** Rótulos dos botões da maquininha, escritos aqui de propósito (o gabarito não importa o app). */
const ROTULOS_MAQUININHA: Record<string, string> = { getnet: 'GetNet', rede: 'Rede', cielo: 'Cielo', stone: 'Stone', pagseguro: 'PagSeguro', mercadopago: 'Mercado Pago', sumup: 'SumUp' }
export const rotuloMaquininha = (chave: string): string => ROTULOS_MAQUININHA[chave] ?? chave

/** Regra do app: loja com 0 maquininhas não mostra a escolha; com 1 ela já vem marcada; com 2 ou mais o caixa TEM de escolher (senão a tela recusa).
 *  `ordem` = quantos pagamentos de cartão o robô já lançou nesta loja: alterna entre as maquininhas da loja para exercitar todas. */
export function escolhaDeMaquininha(lista: string[], ordem: number): { exigida: boolean; clicar: string | null; esperada: string | null } {
  if (lista.length === 0) return { exigida: false, clicar: null, esperada: null }
  if (lista.length === 1) return { exigida: false, clicar: null, esperada: lista[0] }
  const escolhida = lista[ordem % lista.length]
  return { exigida: true, clicar: escolhida, esperada: escolhida }
}

/** O que ficou gravado em `payment_details.methods[].acquirer` dos pagamentos de CARTÃO, na ordem lançada ("sem" = sem maquininha). */
export function maquininhasDoPagamento(pd: unknown): string[] {
  const methods = (pd as { methods?: { method?: string; acquirer?: string | null }[] } | null)?.methods
  if (!Array.isArray(methods)) return []
  return methods.filter((m) => m?.method === 'CREDIT' || m?.method === 'DEBIT').map((m) => m.acquirer || 'sem')
}

// ---- Formatação (tela do app: "R$ 1.234,56") ----
export const brl = (c: Dinheiro): string => {
  const neg = c < 0
  const a = Math.abs(c)
  const reais = Math.floor(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  return `${neg ? '-' : ''}${reais},${String(a % 100).padStart(2, '0')}`
}
/** "R$ 1.234,56" ou "1234.56" -> centavos; texto sem número = null. */
export const centavosDeTexto = (t: string): Dinheiro | null => {
  const m = t.replace(/\s/g, '').match(/(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})(?!\d)/)
  if (!m) return null
  return Number(m[1].replace(/\./g, '')) * 100 + Number(m[2])
}
export const centavosDeReais = (r: number | string): Dinheiro => Math.round(Number(r) * 100)
