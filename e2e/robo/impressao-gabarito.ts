// Gabarito da impressão do Norte Vendas (ticket 18): SÓ função pura (sem banco, sem navegador, sem importar lib/print.ts nem lib/impressaoIdade.ts).
// Regras do dono, em palavras (do AGENTS.md "Impressão" e do ticket; o código do app só serve para CONFERIR, nunca é importado):
//  1. PEDIDO = papel do local de preparo (Cozinha, Bar, Chapa...): um papel por local e por pedido confirmado (itens do mesmo pedido e do mesmo local saem juntos).
//  2. COMANDA = a conta com preços ao cliente: sai 1 vez ao pedir a conta (automática) e 1 a cada toque em Imprimir (manual). Abrir/fechar tela não imprime.
//  3. COMPROVANTE = 1 por pagamento fechado. CUPOM FISCAL = só de nota AUTORIZADA (nota bloqueada/com erro: 0). FECHAMENTO = 1 por caixa fechado.
//  4. CANCELAMENTO = 1 aviso no local de preparo do item cancelado. Trocar mesa, mover item, F5, cair/voltar internet, trocar de aba, tempo real, abrir telas = 0.
//  5. Teto de idade da impressão automática: item mais velho que 60 min NUNCA sai sozinho; 60 min exatos ainda saem; data inválida não sai; futuro sai.
// O gabarito ainda lê o TEXTO do papel (itens, quantidades, total) para comparar com a conta do ticket 16 (conta-gabarito.ts).

export type TipoPapel = 'pedido' | 'cancelamento' | 'comanda' | 'comprovante' | 'fechamento' | 'cupom_fiscal'
/** Papéis esperados: `pedido` e `cancelamento` por local ({ Cozinha: 1 }) ou número total; os demais, número. */
export type Esperado = Partial<Record<TipoPapel, number | Record<string, number>>>
export type PapelFila = { tipo: TipoPapel; local: string; titulo: string; conteudo: string }

const SOMA = (v: number | Record<string, number> | undefined): number => (typeof v === 'number' ? v : Object.values(v ?? {}).reduce((a, b) => a + b, 0))

/** Tipo do papel pelo título que o app grava na fila e pelo conteúdo (só o cancelamento é reconhecido pelo texto). */
export function classificarPapel(titulo: string, conteudo = ''): TipoPapel {
  if (/^Confer[eê]ncia/i.test(titulo)) return 'comanda'
  if (/^Comprovante/i.test(titulo)) return 'comprovante'
  if (/^Fechamento/i.test(titulo)) return 'fechamento'
  if (/^Cupom Fiscal/i.test(titulo)) return 'cupom_fiscal'
  if (/\*\*\* PEDIDO CANCELADO \*\*\*|CANCELAMENTO -/i.test(`${titulo}\n${conteudo}`)) return 'cancelamento'
  return 'pedido'
}

/** Resumo da fila: pedido e cancelamento por local; os outros tipos pelo total. */
export function resumirFila(papeis: Pick<PapelFila, 'tipo' | 'local'>[]): Esperado {
  const out: Record<string, number | Record<string, number>> = {}
  for (const p of papeis) {
    if (p.tipo === 'pedido' || p.tipo === 'cancelamento') {
      const m = (out[p.tipo] as Record<string, number>) ?? ((out[p.tipo] = {}) as Record<string, number>)
      m[p.local] = (m[p.local] ?? 0) + 1
    } else out[p.tipo] = ((out[p.tipo] as number) ?? 0) + 1
  }
  return out as Esperado
}

/** Tira o que é zero e ordena as chaves: duas formas de dizer "nada" ficam iguais. */
export function normalizarEsperado(e: Esperado = {}): Esperado {
  const out: Record<string, number | Record<string, number>> = {}
  for (const k of Object.keys(e).sort()) {
    const v = (e as any)[k] as number | Record<string, number>
    if (SOMA(v) <= 0) continue
    out[k] = typeof v === 'number' ? v : Object.fromEntries(Object.entries(v).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b)))
  }
  return out as Esperado
}
export const textoEsperado = (e: Esperado): string => {
  const n = normalizarEsperado(e)
  const partes = Object.entries(n).map(([k, v]) => (typeof v === 'number' ? `${v} ${k}` : `${SOMA(v)} ${k} (${Object.entries(v).map(([l, q]) => `${l} ${q}`).join(', ')})`))
  return partes.length ? partes.join('; ') : 'nenhum papel'
}
/** Compara esperado x obtido. Devolve null se iguais, senão a frase da diferença (papel a mais ou a menos). */
export function compararPapeis(esperado: Esperado, obtido: Esperado): string | null {
  const e = textoEsperado(esperado), o = textoEsperado(obtido)
  return e === o ? null : `esperado ${e}; saiu ${o}`
}

// ---------- leitura do papel (texto puro das impressoras térmicas) ----------
export type LinhaPedido = { quantidade: number; nome: string }
const NUM = /^\d{1,3}(?:\.\d{3})*,\d{2}$|^\d+,\d{2}$/
const cent = (t: string): number => Math.round(Number(t.replace(/\./g, '').replace(',', '.')) * 100)

/** Papel de PEDIDO (cozinha/bar/local): cabeçalho (local), identificador (MESA n) e as linhas "Nx produto". Linha de continuação (4 espaços) emenda no nome; "+ opção" vai para as opções. */
export function lerPedido(texto: string): { local: string; identificador: string; itens: (LinhaPedido & { opcoes: string })[]; cancelamento: boolean; pedidoCurto: string | null } {
  const linhas = texto.split('\n').map((l) => l.replace(/\s+$/, ''))
  const cancelamento = linhas.some((l) => /PEDIDO CANCELADO/.test(l))
  const cab = linhas.map((l) => l.trim()).filter((l) => l && !/^[=-]+$/.test(l))
  const local = (cab.find((l) => /^CANCELAMENTO - /.test(l))?.replace(/^CANCELAMENTO - /, '') ?? cab[1] ?? '').trim()
  const identificador = (linhas.map((l) => l.trim().match(/^(MESA \S+|BALC[ÃA]O)\b/)).find(Boolean)?.[1] ?? '').trim()
  const itens: (LinhaPedido & { opcoes: string })[] = []
  let atual: (LinhaPedido & { opcoes: string }) | null = null
  for (const l of linhas) {
    const m = l.match(/^(?:CANCELAR: )?(\d+)x (.+)$/)
    if (m) { atual = { quantidade: Number(m[1]), nome: m[2].trim(), opcoes: '' }; itens.push(atual); continue }
    if (!atual) continue
    if (/^-+$/.test(l.trim())) { atual = null; continue }
    const t = l.trim()
    if (/^\+ /.test(t)) atual.opcoes += (atual.opcoes ? ', ' : '') + t.slice(2)
    else if (/^(OBS:|\*\* ALERGIA)/.test(t)) continue
    else if (/^\s{4}/.test(l) && t) atual.nome += ` ${t}`
  }
  return { local, identificador, itens, cancelamento, pedidoCurto: texto.match(/Pedido #(\S+)/)?.[1] ?? null }
}

export type LinhaConta = { quantidade: number; nome: string; totalCent: number }
export type ContaLida = { tipo: 'comanda' | 'comprovante' | 'desconhecido'; rotulo: string; itens: LinhaConta[]; subtotalCent: number | null; taxaCent: number | null; totalCent: number | null; formas: { forma: string; valorCent: number }[]; trocoCent: number | null }

/** Papel de COMANDA (CONFERÊNCIA DE CONSUMO) ou COMPROVANTE (COMPROVANTE DE PAGAMENTO): itens (qtd, nome, valor), subtotal, taxa, total, formas de pagamento e troco. */
export function lerConta(texto: string): ContaLida {
  const linhas = texto.split('\n').map((l) => l.replace(/\s+$/, ''))
  const tipo = linhas.some((l) => /COMPROVANTE DE PAGAMENTO/.test(l)) ? 'comprovante' : linhas.some((l) => /CONFER[ÊE]NCIA DE CONSUMO/.test(l)) ? 'comanda' : 'desconhecido'
  const iCab = linhas.findIndex((l) => /QTD\s+ITEM\s+VALOR/.test(l))
  const rotulo = (iCab > 3 ? linhas[iCab - 3] : '').trim()
  const out: ContaLida = { tipo, rotulo, itens: [], subtotalCent: null, taxaCent: null, totalCent: null, formas: [], trocoCent: null }
  let fase: 'cab' | 'itens' | 'resumo' | 'pagto' = 'cab'
  let atual: LinhaConta | null = null
  const valorNoFim = (l: string) => { const m = l.trim().match(/(?:R\$ )?(\d[\d.]*,\d{2})$/); return m && NUM.test(m[1]) ? { cent: cent(m[1]), resto: l.trim().slice(0, l.trim().length - m[0].length).trim() } : null }
  for (const l of linhas) {
    const t = l.trim()
    if (fase === 'cab') { if (/QTD\s+ITEM\s+VALOR/.test(l)) fase = 'itens'; continue }
    if (fase === 'itens') {
      if (/^-+$/.test(t)) { if (atual || out.itens.length) { fase = 'resumo' } continue }
      const m = l.match(/^(\d+)x\s+(.*)$/)
      if (m) {
        const v = valorNoFim(m[2])
        atual = { quantidade: Number(m[1]), nome: (v ? v.resto : m[2]).trim(), totalCent: v ? v.cent : 0 }
        out.itens.push(atual)
        continue
      }
      if (atual && /^\s{4}/.test(l) && t && !/^(Cliente:|Atendentes?:)/.test(t)) { atual.nome += ` ${t}` }
      continue
    }
    if (fase === 'resumo' || fase === 'pagto') {
      let v = valorNoFim(l)
      if (/^Subtotal/.test(t) && v) out.subtotalCent = v.cent
      else if (/^Taxa de Servi[cç]o/.test(t) && v) out.taxaCent = v.cent
      else if (/^TOTAL\b/.test(t) && v) out.totalCent = v.cent
      else if (/^FORMA DE PAGAMENTO/.test(t)) fase = 'pagto'
      else if (fase === 'pagto' && /^Troco\b/.test(t) && v) out.trocoCent = v.cent
      else if (fase === 'pagto' && v && !/^-+$/.test(t)) { v = v ?? null; if (v) out.formas.push({ forma: v.resto, valorCent: v.cent }) }
    }
  }
  return out
}

/** Linhas do papel somadas por nome (o mesmo produto pode vir em linhas separadas): { nome => { quantidade, totalCent } }. */
export function somarPorNome(itens: LinhaConta[]): Map<string, { quantidade: number; totalCent: number }> {
  const m = new Map<string, { quantidade: number; totalCent: number }>()
  for (const i of itens) { const k = i.nome.replace(/\s+/g, ' ').trim(); const a = m.get(k) ?? { quantidade: 0, totalCent: 0 }; a.quantidade += i.quantidade; a.totalCent += i.totalCent; m.set(k, a) }
  return m
}

export type ItemGabarito = { nome: string; quantidade: number; totalCent: number }
/** Confere a conta lida do papel com o gabarito (itens somados por produto, subtotal, taxa, total). Devolve as divergências, uma frase cada. */
export function conferirConta(lida: ContaLida, gab: { itens: ItemGabarito[]; subtotalCent: number; taxaCent: number; totalCent: number; cobraTaxa: boolean }): string[] {
  const dif: string[] = []
  const papel = somarPorNome(lida.itens)
  const brl = (c: number | null) => (c == null ? 'ausente' : `R$ ${(c / 100).toFixed(2).replace('.', ',')}`)
  for (const g of gab.itens) {
    // o nome no papel pode trazer as opções junto ("Pizza + Bacon"): casa pelo começo do nome do gabarito
    const achados = [...papel.entries()].filter(([n]) => n === g.nome || n.startsWith(g.nome))
    const q = achados.reduce((s, [, a]) => s + a.quantidade, 0), v = achados.reduce((s, [, a]) => s + a.totalCent, 0)
    if (!achados.length) dif.push(`item "${g.nome}" não está no papel`)
    else {
      if (q !== g.quantidade) dif.push(`"${g.nome}": papel ${q}x, gabarito ${g.quantidade}x`)
      if (v !== g.totalCent) dif.push(`"${g.nome}": papel ${brl(v)}, gabarito ${brl(g.totalCent)}`)
    }
  }
  const nomesGab = gab.itens.map((g) => g.nome)
  for (const [n, a] of papel) if (!nomesGab.some((g) => n === g || n.startsWith(g))) dif.push(`item a mais no papel: ${a.quantidade}x "${n}" (${brl(a.totalCent)})`)
  if (lida.subtotalCent !== null && lida.subtotalCent !== gab.subtotalCent) dif.push(`subtotal: papel ${brl(lida.subtotalCent)}, gabarito ${brl(gab.subtotalCent)}`)
  if (gab.cobraTaxa && lida.taxaCent !== gab.taxaCent) dif.push(`taxa de serviço: papel ${brl(lida.taxaCent)}, gabarito ${brl(gab.taxaCent)}`)
  if (lida.totalCent !== gab.totalCent) dif.push(`TOTAL: papel ${brl(lida.totalCent)}, gabarito ${brl(gab.totalCent)}`)
  return dif
}

/** Confere um papel de pedido com os itens esperados daquele local (nome e quantidade; ordem livre). */
export function conferirPedido(lido: ReturnType<typeof lerPedido>, esperado: { nome: string; quantidade: number }[], mesa: number): string[] {
  const dif: string[] = []
  if (lido.identificador !== `MESA ${mesa}`) dif.push(`identificador: papel "${lido.identificador}", esperado "MESA ${mesa}"`)
  const papel = new Map<string, number>()
  for (const i of lido.itens) { const k = i.nome.replace(/\s+/g, ' ').trim(); papel.set(k, (papel.get(k) ?? 0) + i.quantidade) }
  for (const e of esperado) {
    const q = [...papel.entries()].filter(([n]) => n === e.nome || n.startsWith(e.nome)).reduce((s, [, x]) => s + x, 0)
    if (q !== e.quantidade) dif.push(`"${e.nome}": papel ${q}x, esperado ${e.quantidade}x`)
  }
  for (const [n, q] of papel) if (!esperado.some((e) => n === e.nome || n.startsWith(e.nome))) dif.push(`item a mais no papel: ${q}x "${n}"`)
  return dif
}

/** Fechamento de caixa: lê "Contas pagas", "Total vendido" e "Dinheiro contado" do papel. */
export function lerFechamento(texto: string): { contasPagas: number | null; totalVendidoCent: number | null; dinheiroContadoCent: number | null } {
  const val = (re: RegExp) => { const m = texto.match(re); return m && NUM.test(m[1]) ? cent(m[1]) : null }
  const c = texto.match(/Contas pagas\s+(\d+)/)
  return { contasPagas: c ? Number(c[1]) : null, totalVendidoCent: val(/Total vendido\s+(\d[\d.]*,\d{2})/), dinheiroContadoCent: val(/Dinheiro contado\s+(\d[\d.]*,\d{2})/) }
}

/** Regra do teto de idade (item novo de impressão automática): 60 min exatos ainda imprimem; mais que isso, não; data inválida, não; futuro, sim. */
export function imprimeSozinhoPorIdade(idadeMin: number | null): boolean {
  if (idadeMin === null || !Number.isFinite(idadeMin)) return false
  return idadeMin <= 60
}

/** Tabela das ações do salão e do que deve sair (a fonte do `esperado` do robô e do README do ticket 18). */
export const PAPEIS_POR_ACAO: { acao: string; esperado: Esperado }[] = [
  { acao: 'abrir telas / entrar / voltar para a mesa', esperado: {} },
  { acao: 'lançar 3 itens de 3 locais num pedido', esperado: { pedido: { Cozinha: 1, Bar: 1, Chapa: 1 } } },
  { acao: 'lançar 2 itens do mesmo local num pedido', esperado: { pedido: { Cozinha: 1 } } },
  { acao: 'cancelar um item (aviso ao local)', esperado: { cancelamento: { Cozinha: 1 } } },
  { acao: 'mover item / trocar mesa', esperado: {} },
  { acao: 'tocar em Pedir conta e desistir', esperado: {} },
  { acao: 'pedir conta (comanda automática)', esperado: { comanda: 1 } },
  { acao: 'botão Imprimir da comanda (manual)', esperado: { comanda: 1 } },
  { acao: 'pagar (comprovante); nota bloqueada não gera cupom', esperado: { comprovante: 1 } },
  { acao: 'fechar o caixa', esperado: { fechamento: 1 } },
  { acao: 'F5, cair e voltar a internet, trocar de aba, tempo real, aparelho novo', esperado: {} },
]
