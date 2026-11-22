// Parte pura do `npm run robo:tudo` (ticket 25): lê os relatórios de falhas de cada robô e gera uma ASSINATURA por falha, para provar que duas rodadas dão a mesma lista.
// Sem rede, sem banco, sem navegador. A assinatura NÃO inclui valores (esperado/mostrado), prints, ids de pedido nem número de mesa: isso muda de rodada para rodada
// (os robôs criam pedidos novos); o que tem de repetir é o QUE falhou, ONDE e EM QUE PASSO.

export type FalhaLida = { gravidade: number; loja: string; cargo: string; tamanho: string; tela: string; passo: string; esperado: string; mostrado: string; print: string }

/** Divide uma linha de tabela markdown em células, respeitando `\|` (barra escapada dentro da célula). */
export function celulas(linha: string): string[] {
  const t = linha.trim()
  if (!t.startsWith('|')) return []
  const saida: string[] = []
  let atual = ''
  for (let i = 1; i < t.length; i++) {
    const c = t[i]
    if (c === '\\' && t[i + 1] === '|') { atual += '|'; i++; continue }
    if (c === '|') { saida.push(atual.trim()); atual = ''; continue }
    atual += c
  }
  if (atual.trim()) saida.push(atual.trim())
  return saida
}

/** Lê as falhas de um `falhas*.md` no formato do robô (colunas: Gravidade | Loja | Cargo | Tamanho | Tela | Passo | Esperado | Mostrado | Print). */
export function lerTabelaDeFalhas(md: string): FalhaLida[] {
  const falhas: FalhaLida[] = []
  for (const linha of md.split('\n')) {
    const c = celulas(linha)
    if (c.length < 8) continue
    const g = c[0].match(/^([123])\s/)
    if (!g) continue
    falhas.push({ gravidade: Number(g[1]), loja: c[1], cargo: c[2], tamanho: c[3], tela: c[4], passo: c[5], esperado: c[6], mostrado: c[7], print: c[8] ?? '' })
  }
  return falhas
}

/** `erp-ao-vivo.md` lista falhas como `- [gravidade 1, tipo] loja › tela › passo: esperado X; mostrado Y`. */
export function lerFalhasErpAoVivo(md: string): FalhaLida[] {
  const falhas: FalhaLida[] = []
  const bloco = md.split('## Falhas')[1]?.split('\n## ')[0] ?? ''
  for (const linha of bloco.split('\n')) {
    const m = linha.match(/^- \[gravidade ([123]), ([^\]]+)\] (.+?) › (.+?) › (.+?): esperado (.*?); mostrado (.*)$/)
    if (m) falhas.push({ gravidade: Number(m[1]), loja: m[3], cargo: 'robô', tamanho: '-', tela: m[4], passo: m[5], esperado: m[6], mostrado: m[7], print: '' })
  }
  return falhas
}

/** `perdidas.md`: a lista de falhas é uma tabela `| Loja | Pedido | Data | Valor | Situação | ...`. A linha vira uma falha de gravidade 1 (venda perdida, parcial, em dobro, cancelada com baixa ou nota que não chegou). */
export function lerPerdidas(md: string): FalhaLida[] {
  const falhas: FalhaLida[] = []
  const bloco = md.split('## Lista de falhas')[1] ?? ''
  for (const linha of bloco.split('\n')) {
    const c = celulas(linha)
    if (c.length < 8 || c[0] === 'Loja' || /^-+$/.test(c[0])) continue
    falhas.push({ gravidade: 1, loja: c[0], cargo: '-', tamanho: '-', tela: `pedido ${c[1]}`, passo: c[4], esperado: c[6], mostrado: c[7], print: '' })
  }
  return falhas
}

/** Tira do texto o que varia entre rodadas sem ser a falha em si. */
export function normalizar(s: string): string {
  return s
    .replace(/Mesa \d+/g, 'Mesa N')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, 'UUID')
    .replace(/\(pedido [0-9a-f]{8}\)/g, '(pedido X)')
    .replace(/há \d+ dia/g, 'há N dia')
    .replace(/\b\d{2}\/\d{2}\/\d{4}\b/g, 'DD/MM/AAAA') // rodadas em dias diferentes (o robô de faturamento fala do "hoje" e de dias do dump)
    .replace(/\s+/g, ' ')
    .trim()
}

export function assinatura(robo: string, f: FalhaLida): string {
  // perdidas: o pedido FAZ parte da identidade (é um registro fixo do dump); nos outros robôs o número da mesa não faz.
  const tela = robo === 'perdidas' ? f.tela : normalizar(f.tela)
  return [robo, f.gravidade, normalizar(f.loja), normalizar(f.cargo), f.tamanho, tela, normalizar(f.passo)].join(' | ')
}

export type Comparacao = { iguais: boolean; total: [number, number]; soNaPrimeira: string[]; soNaSegunda: string[] }

/** Compara duas listas de assinaturas como CONJUNTOS (ordem não importa); repetidas contam (mesma assinatura 2 vezes é 2). */
export function compararListas(a: string[], b: string[]): Comparacao {
  const contar = (l: string[]) => { const m = new Map<string, number>(); for (const s of l) m.set(s, (m.get(s) ?? 0) + 1); return m }
  const ma = contar(a), mb = contar(b)
  const soA: string[] = [], soB: string[] = []
  for (const [s, n] of ma) { const d = n - (mb.get(s) ?? 0); for (let i = 0; i < d; i++) soA.push(s) }
  for (const [s, n] of mb) { const d = n - (ma.get(s) ?? 0); for (let i = 0; i < d; i++) soB.push(s) }
  return { iguais: soA.length === 0 && soB.length === 0, total: [a.length, b.length], soNaPrimeira: soA.sort(), soNaSegunda: soB.sort() }
}

export type FaseTudo = { robo: string; arquivo: string; ler: (md: string) => FalhaLida[] }
