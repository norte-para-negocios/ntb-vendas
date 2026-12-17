// Desconto na conta (ticket 02 do desconto-gerente, 15/12/2026). Funções puras, sem tela e sem servidor.
//
// O desconto é sobre o TOTAL A RECEBER da conta (itens + taxa de serviço, o que a tela mostra como "Total a receber").
// payment_details.total passa a ser o valor COBRADO (já com o desconto); o desconto fica em payment_details.discount.
// Regras:
//  - arredonda em centavos (meio centavo para cima), sem arredondamento "inteligente" do resto;
//  - nunca zera a conta: sobra sempre pelo menos R$ 0,01 para pagar com qualquer forma (conta 100% sem cobrança é Cortesia);
//  - nunca fica abaixo do que já foi lançado em formas de pagamento;
//  - desconto que sobra centavo (99%) é venda normal: o resto se paga com qualquer forma, e estoque/fechamento seguem iguais.
import { centavos } from '@/lib/calc';

export type TipoDesconto = 'PERCENT' | 'VALUE';
export type MotivoDesconto = 'SOCIO' | 'CLIENTE' | 'OUTRO';

export const MOTIVOS_DESCONTO: Record<MotivoDesconto, string> = { SOCIO: 'Sócio', CLIENTE: 'Cliente', OUTRO: 'Outro' };
export const MOTIVO_TEXTO_MAX = 60;
export const MOTIVO_TEXTO_MIN = 3;
/** Menor valor que sempre sobra para cobrar. */
export const SOBRA_MINIMA = 0.01;

/** Desconto como fica gravado em orders.payment_details.discount. Todos os campos novos; pedido antigo não tem. */
export interface DescontoGravado {
  tipo: TipoDesconto;
  valor: number;
  total_desconto: number;
  /** Total da conta antes do desconto (itens + taxa). */
  total_bruto: number;
  motivo: MotivoDesconto;
  motivo_texto?: string;
  /** Motivo Sócio: nome do sócio digitado na hora (mesmo campo de Consumo sócios). */
  partner_name?: string;
  /** Linha de autorizacoes_gerente; null quando o gerente já estava logado ou a liberação foi sem internet. */
  autorizacao_id: string | null;
  autorizado_por: string;
  autorizado_por_id?: string | null;
  /** true quando a senha do gerente foi conferida pelo cache do aparelho, sem internet. */
  liberacao_sem_internet?: boolean;
}

export const ehMotivoDesconto = (m: unknown): m is MotivoDesconto => typeof m === 'string' && Object.prototype.hasOwnProperty.call(MOTIVOS_DESCONTO, m);

/** Maior desconto possível: deixa pelo menos R$ 0,01 e nunca fica abaixo do que já foi lançado. */
export function limiteDoDesconto(bruto: number, jaLancado = 0): number {
  if (!Number.isFinite(bruto) || bruto <= 0) return 0;
  const piso = Math.max(SOBRA_MINIMA, Number.isFinite(jaLancado) ? jaLancado : 0);
  return Math.max(0, centavos(bruto - piso));
}

export interface ResultadoDesconto {
  /** Desconto em reais, já em centavos e dentro do limite. */
  desconto: number;
  /** O que se cobra depois do desconto. */
  liquido: number;
  /** true se o valor pedido passou do limite e foi cortado nele. */
  limitado: boolean;
}

/** Aceita número ou texto da tela ("12,5"). NaN = inválido. */
export function lerValorDigitado(texto: string | number): number {
  if (typeof texto === 'number') return texto;
  const t = texto.trim().replace(/\s/g, '').replace(/^R\$/i, '').replace('%', '');
  if (!t) return NaN;
  // "1.234,56" e "1234,56" e "1234.56"
  const normal = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  return /^\d+(\.\d+)?$/.test(normal) ? Number(normal) : NaN;
}

export function calcularDesconto(p: { bruto: number; tipo: TipoDesconto; valor: number; jaLancado?: number }): ResultadoDesconto {
  const bruto = Number.isFinite(p.bruto) && p.bruto > 0 ? centavos(p.bruto) : 0;
  const limite = limiteDoDesconto(bruto, p.jaLancado ?? 0);
  let pedido = 0;
  if (Number.isFinite(p.valor) && p.valor > 0) {
    pedido = p.tipo === 'PERCENT' ? centavos((bruto * Math.min(p.valor, 100)) / 100) : centavos(p.valor);
  }
  const desconto = Math.min(pedido, limite);
  return { desconto, liquido: centavos(bruto - desconto), limitado: pedido > limite + 1e-9 };
}

/** Erro de preenchimento (texto para a tela) ou null. */
export function validarDescontoDigitado(p: { tipo: TipoDesconto; valor: number; motivo: MotivoDesconto | ''; motivoTexto: string; socio: string; bruto: number; jaLancado?: number }): string | null {
  if (!Number.isFinite(p.valor) || p.valor <= 0) return 'Digite o valor do desconto.';
  if (p.tipo === 'PERCENT' && p.valor > 100) return 'O percentual vai de 0 a 100.';
  if (limiteDoDesconto(p.bruto, p.jaLancado ?? 0) <= 0) return 'Não há valor na conta para dar desconto. Para conta sem cobrança, use Cortesia.';
  if (!p.motivo) return 'Escolha o motivo do desconto.';
  if (p.motivo === 'OUTRO' && p.motivoTexto.trim().length < MOTIVO_TEXTO_MIN) return 'Escreva o motivo (pelo menos 3 letras).';
  if (p.motivo === 'SOCIO' && !p.socio.replace(/\s+/g, ' ').trim()) return 'Digite o nome do sócio.';
  return null;
}

export interface LiberacaoGerente {
  /** Nome de quem liberou. */
  autorizado_por: string;
  autorizado_por_id?: string | null;
  /** Linha criada em autorizacoes_gerente (null: gerente logado, ou conferência sem internet). */
  autorizacao_id: string | null;
  sem_internet?: boolean;
}

export function montarDescontoGravado(p: {
  bruto: number; tipo: TipoDesconto; valor: number; motivo: MotivoDesconto; motivoTexto?: string; socio?: string; liberacao: LiberacaoGerente; jaLancado?: number;
}): DescontoGravado {
  const { desconto } = calcularDesconto({ bruto: p.bruto, tipo: p.tipo, valor: p.valor, jaLancado: p.jaLancado });
  const texto = (p.motivoTexto ?? '').replace(/\s+/g, ' ').trim().slice(0, MOTIVO_TEXTO_MAX);
  const socio = (p.socio ?? '').replace(/\s+/g, ' ').trim();
  return {
    tipo: p.tipo,
    valor: p.tipo === 'PERCENT' ? Math.min(p.valor, 100) : centavos(p.valor),
    total_desconto: desconto,
    total_bruto: centavos(p.bruto),
    motivo: p.motivo,
    ...(p.motivo === 'OUTRO' && texto ? { motivo_texto: texto } : {}),
    ...(p.motivo === 'SOCIO' && socio ? { partner_name: socio } : {}),
    autorizacao_id: p.liberacao.autorizacao_id,
    autorizado_por: p.liberacao.autorizado_por,
    ...(p.liberacao.autorizado_por_id ? { autorizado_por_id: p.liberacao.autorizado_por_id } : {}),
    ...(p.liberacao.sem_internet ? { liberacao_sem_internet: true } : {}),
  };
}

/** Texto curto para a tela e o comprovante: "Sócio · Maria", "Outro · aniversário". */
export function rotuloDoDesconto(d: Pick<DescontoGravado, 'motivo' | 'motivo_texto' | 'partner_name'>): string {
  const base = MOTIVOS_DESCONTO[d.motivo] ?? String(d.motivo);
  const extra = d.motivo === 'SOCIO' ? d.partner_name : d.motivo === 'OUTRO' ? d.motivo_texto : '';
  return extra ? `${base} · ${extra}` : base;
}

/** O desconto (se houver e se for coerente) lido de um payment_details qualquer, de pedido novo ou antigo. */
export function descontoDoPedido(paymentDetails: unknown): DescontoGravado | null {
  const d = (paymentDetails as { discount?: unknown } | null | undefined)?.discount as Partial<DescontoGravado> | undefined;
  if (!d || typeof d !== 'object') return null;
  if (!Number.isFinite(d.total_desconto) || (d.total_desconto as number) <= 0) return null;
  return d as DescontoGravado;
}

/** Quanto falta pagar: total a receber menos o lançado, nunca negativo. Mistura qualquer forma (voucher, cortesia, cartão...). */
export function faltaPagar(liquido: number, lancado: number): number {
  return Math.max(0, centavos(liquido - lancado));
}

/**
 * Pode finalizar? Conta com valor precisa de pelo menos uma forma de pagamento lançada (mesmo quando só sobra R$ 0,01 depois de um
 * desconto de 99%), e o que falta tem de ser zero. Com desconto não há tolerância de 1 centavo: o resto se paga inteiro, sem
 * arredondar sozinho. Sem desconto, a tolerância de sempre (1 centavo de ruído de ponto flutuante).
 */
export function podeFinalizarConta(p: { liquido: number; lancado: number; formas: number; comDesconto: boolean }): boolean {
  const tolerancia = p.comDesconto ? 0.004 : 0.01;
  if (centavos(p.liquido - p.lancado) > tolerancia) return false; // em centavos: sem ruído de ponto flutuante (100 - 99,99 = 0,0100000000000051)
  if (p.liquido > 0 && p.formas === 0) return false;
  return true;
}
