// Parte pura do robô de permissões do Vendas (ticket 17): a REGRA do dono escrita de forma independente (sem importar lib/rolePermissions.ts
// nem chamar RPC), a trava de senha (10 erros = 1 min), o que a auditoria de um cancelamento deve gravar e a tabela da matriz.
// Fontes da regra: AGENTS.md (R1, R2, R3/R4) e as migrations 158, 159, 178 e 183.

export type Pessoa = { role: string; permissions?: Record<string, any> }
export type MatrizSalva = Record<string, Record<string, unknown>> | null | undefined
export type AcaoServidor = 'cancelar_item' | 'cancelar_pedido' | 'trocar_mesa' | 'mover_item'

/** Quem pode AUTORIZAR a ação (operator_can_secure): dono/universal sempre; aberto nunca; "trocas" cobre as 4; "supervisiona_caixa" cobre
 *  cancelar pedido; depois a matriz salva da loja (boolean por função e ação); sem valor salvo, gerente faz as 4 e caixa cancela item e pedido. */
export function podeAutorizar(p: Pessoa, salva: MatrizSalva, acao: AcaoServidor): boolean {
  if (p.role === 'owner' || p.role === 'universal') return true
  if (p.role === 'open') return false
  const perm = p.permissions ?? {}
  if (perm.trocas === true) return true
  if (perm.supervisiona_caixa === true && acao === 'cancelar_pedido') return true
  const v = salva?.[p.role]?.[acao]
  if (typeof v === 'boolean') return v
  if (p.role === 'manager') return true
  if (p.role === 'cashier') return acao === 'cancelar_item' || acao === 'cancelar_pedido'
  return false
}

/** Tela: o botão "Trocar" (mesa) aparece só para quem tem a permissão. */
export const botaoTrocarMesaVisivel = (p: Pessoa, salva: MatrizSalva): boolean => podeAutorizar(p, salva, 'trocar_mesa')
/** Tela: "Mover item" aparece para quem tem a permissão e também no modo Aberto (que pede a senha de quem autoriza). */
export const botaoMoverItemVisivel = (p: Pessoa, salva: MatrizSalva): boolean => p.role === 'open' || podeAutorizar(p, salva, 'mover_item')

/** R2: aba liberada para a pessoa. Dono sempre; Aberto só Mesas; Caixa (aba) só com a chave true; garçom e caixa só com a chave true; gerente a menos que false. */
export function abaLiberada(p: Pessoa, aba: string): boolean {
  if (p.role === 'owner' || p.role === 'universal') return true
  if (p.role === 'open') return aba === 'tables'
  const perm = p.permissions ?? {}
  if (aba === 'caixa') return perm.caixa === true
  if (p.role === 'waiter' || p.role === 'cashier') return perm[aba] === true
  return perm[aba] !== false
}

export type ResultadoTrava = 'ok' | 'invalida' | 'travada'
/** Modelo da trava de senha por loja (store_open_mode_attempts): 10 erros seguidos travam por 60 s; acerto zera. A 10ª tentativa ainda responde "inválida". */
export class TravaSenha {
  erros = 0
  private ateMs = 0
  constructor(private limite = 10, private bloqueioMs = 60_000) {}
  tentar(certa: boolean, agoraMs: number): ResultadoTrava {
    if (this.ateMs > agoraMs) return 'travada'
    if (certa) { this.erros = 0; this.ateMs = 0; return 'ok' }
    this.erros++
    if (this.erros >= this.limite) { this.erros = 0; this.ateMs = agoraMs + this.bloqueioMs }
    return 'invalida'
  }
  segundosRestantes(agoraMs: number): number { return Math.max(0, Math.ceil((this.ateMs - agoraMs) / 1000)) }
}

/** Valor que sai da conta num cancelamento: preço gravado do item x quantidade que saiu (centavos). */
export const valorCancelado = (precoCent: number, quantidade: number): number => precoCent * quantidade

/** Rótulo que o servidor grava em solicitado_por quando o cancelamento vem do modo Aberto (sem nome). Escrito aqui de propósito: o gabarito não importa lib/ do app. */
export const ROTULO_MODO_ABERTO = 'Pedido pelo modo Aberto'
export type EntradaAuditoria = { autorizador: string; solicitante: string | null; produto: string; quantidadeCancelada: number; quantidadeOriginal: number; precoCent: number; motivo: string }
/** O que a ocorrência 'item_cancelado' (cash_shift_audit_events.details) deve guardar: quem autorizou sempre, quem pediu só se for outra pessoa (sem nome = modo Aberto, grava o rótulo), e "parcial/de" quando saiu só parte. */
export function auditoriaEsperada(e: EntradaAuditoria): Record<string, unknown> {
  const o: Record<string, unknown> = { autorizado_por: e.autorizador }
  const quem = (e.solicitante ?? '').trim()
  if (!quem) o.solicitado_por = ROTULO_MODO_ABERTO
  else if (quem !== e.autorizador) o.solicitado_por = quem
  o.produto = e.produto
  o.quantidade = e.quantidadeCancelada
  o.valor = valorCancelado(e.precoCent, e.quantidadeCancelada) / 100
  o.motivo = e.motivo
  if (e.quantidadeCancelada < e.quantidadeOriginal) { o.parcial = true; o.de = e.quantidadeOriginal }
  return o
}

export type TipoSenha = 'errada' | 'outra-loja' | 'vazia' | 'de-pessoa'
export type RespostaEsperada = { success: true } | { success: false; error: 'invalid' | 'sem_permissao' }
/** Resposta esperada do cancelamento com senha, por tipo de senha digitada. */
export function esperadoCancelarComSenha(tipo: TipoSenha, dona: Pessoa | null, salva: MatrizSalva, acao: AcaoServidor): RespostaEsperada {
  if (tipo !== 'de-pessoa' || !dona) return { success: false, error: 'invalid' }
  return podeAutorizar(dona, salva, acao) ? { success: true } : { success: false, error: 'sem_permissao' }
}

export const estadoDoCargo = (b: boolean): 'sim' | 'não' => (b ? 'sim' : 'não')

const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
export function tabelaMd(cab: string[], linhas: string[][]): string {
  return [`| ${cab.map(esc).join(' | ')} |`, `|${cab.map(() => '---').join('|')}|`, ...linhas.map((l) => `| ${l.map(esc).join(' | ')} |`)].join('\n')
}

/** Quem recebe pagamento (e portanto escolhe "Cortesia"): dono/universal sempre; Aberto nunca; loja SEM o módulo Caixa liberada a todos; com o módulo, só quem tem a chave `caixa`. */
export function podeReceberPagamento(p: Pessoa, moduloCaixaLigado: boolean): boolean {
  if (p.role === 'owner' || p.role === 'universal') return true
  if (p.role === 'open') return false
  if (!moduloCaixaLigado) return true
  return p.permissions?.caixa === true
}
/** Quem lança/edita taxa na conta: dono, universal ou quem tem a chave `caixa` (mais restrito que receber pagamento, de propósito). */
export function podeLancarTaxa(p: Pessoa): boolean {
  if (p.role === 'owner' || p.role === 'universal') return true
  if (p.role === 'open') return false
  return p.permissions?.caixa === true
}

// ---- Matriz consolidada (vira e2e/robo/matriz-permissoes.md) ----
export type Observacao = { loja: string; cargo: string; acao: string; canal: 'RPC' | 'tela'; esperado: string; observado: string; ok: boolean; nota?: string }
export const CARGOS_MATRIZ = ['garçom', 'caixa (sem trocas)', 'caixa (com trocas)', 'gerente', 'dono', 'Aberto'] as const
export const ORDEM_ACOES = ['cancelar item', 'cancelar parte de item', 'cancelar pedido', 'cancelar no KDS', 'trocar mesa', 'mover item', 'desconto (cortesia)', 'abrir caixa', 'fechar caixa', 'abrir/fechar caixa', 'mexer no cardápio', 'mexer nas configurações (Administração)']

/** Junta as lojas: uma célula por ação x canal x cargo. Igual nas lojas = "sim"/"não"; diferente = "ODARA sim, ZZ não". Divergência da regra leva "✘ (esperado X)". */
export function consolidarMatriz(obs: Observacao[]): { acao: string; canal: string; celulas: Record<string, { esperado: string; texto: string; ok: boolean }> }[] {
  const chaves = new Map<string, Observacao[]>()
  for (const o of obs) {
    const acao = ORDEM_ACOES.find((a) => o.acao === a) ?? (o.acao.startsWith('cancelar item') ? 'cancelar item' : o.acao)
    if (!CARGOS_MATRIZ.includes(o.cargo as any)) continue
    const k = `${acao}\u0000${o.canal}`
    chaves.set(k, [...(chaves.get(k) ?? []), { ...o, acao }])
  }
  const rank = (a: string) => { const i = ORDEM_ACOES.indexOf(a); return i < 0 ? 99 : i }
  return [...chaves.entries()].map(([k, lista]) => {
    const [acao, canal] = k.split('\u0000')
    const celulas: Record<string, { esperado: string; texto: string; ok: boolean }> = {}
    for (const cargo of CARGOS_MATRIZ) {
      const os = lista.filter((o) => o.cargo === cargo)
      if (!os.length) continue
      const obsv = [...new Set(os.map((o) => o.observado))]
      const esp = [...new Set(os.map((o) => o.esperado))]
      const ok = os.every((o) => o.ok)
      const base = obsv.length === 1 ? obsv[0] : os.map((o) => `${o.loja} ${o.observado}`).join(', ')
      celulas[cargo] = { esperado: esp.join('/'), ok, texto: ok ? base : `${base} ✘ (esperado ${esp.join('/')})` }
    }
    return { acao, canal, celulas }
  }).sort((a, b) => rank(a.acao) - rank(b.acao) || a.canal.localeCompare(b.canal) || a.acao.localeCompare(b.acao))
}
export function matrizMd(obs: Observacao[], tipo: 'observado' | 'esperado'): string {
  const linhas = consolidarMatriz(obs).map((l) => [l.acao, l.canal, ...CARGOS_MATRIZ.map((c) => (l.celulas[c] ? (tipo === 'esperado' ? l.celulas[c].esperado : l.celulas[c].texto) : '-'))])
  return tabelaMd(['Ação', 'Canal', ...CARGOS_MATRIZ], linhas)
}
