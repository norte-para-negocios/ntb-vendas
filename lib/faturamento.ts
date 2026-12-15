// Faturamento de uma venda (conta paga), igual ao fechamento do turno no banco (migration 173).
// Regras (pedido do Joaquim, 08/10, achadas nos dados reais do Sertão):
// - o valor da venda é o que foi PAGO (soma das formas), não payment_details.total (em várias contas ele não inclui os 10%)
//   nem orders.total (não desconta item cancelado);
// - CORTESIA não é faturamento: sai do valor e aparece à parte;
// - conta fechada em zero (tudo cancelado) vale 0 e não conta como conta paga;
// - pedidos da mesma conta (ex.: pedido da taxa lançada pelo caixa) somam UMA vez.
// Cada conta fecha exatamente: itens - desconto + taxa de serviço + outras taxas + pago a mais - cortesia = recebido.
// Desconto liberado pelo gerente (desconto-gerente, 15/12/2026): payment_details.discount. As formas gravadas já somam o valor COBRADO
// (líquido), então o faturamento já é líquido sem mudar nada; o desconto entra na conta abaixo para a taxa de serviço não sumir.

import { resolveServiceFeeRate } from './calc';

export const CORTESIA = 'COURTESY';

type Metodo = { method?: string; amount?: number | string; brand?: string | null };
export type DescontoDaConta = {
  total_desconto?: number; motivo?: string; motivo_texto?: string; partner_name?: string; autorizado_por?: string; tipo?: string; valor?: number; total_bruto?: number;
};
type Pd = { payment_id?: string; pago_em?: string; total?: number; methods?: Metodo[]; operador_id?: string; cash_shift_id?: string; discount?: DescontoDaConta } | null | undefined;
type ItemLike = { quantity: number; price_at_time: number | string; status?: string; product?: { fee_type?: string | null } | null };
export type VendaLike = {
  id: string;
  table_id?: string | null;
  status?: string;
  created_at?: string;
  /** Instante da conta que o servidor usou para achar a venda (fetch_sales_history_secure, migration 199). */
  pago_em_conta?: string | null;
  /** Existe nota fiscal AUTORIZADA ligada ao pedido (fetch_sales_history_secure, migration 201). Ausente em servidor sem a 201. */
  nota_autorizada?: boolean;
  coupon_discount?: number | string | null;
  payment_details?: Pd | Record<string, unknown> | null;
  order_items?: ItemLike[] | null;
};

const arred = (n: number) => Math.round(n * 100 + (n >= 0 ? 1e-6 : -1e-6)) / 100;
const pdDe = (o: VendaLike) => (o.payment_details ?? null) as Pd;

/** Formas de pagamento gravadas, ou null em venda antiga sem esse registro. */
export function metodosDoPagamento(o: VendaLike): Metodo[] | null {
  const m = pdDe(o)?.methods;
  return Array.isArray(m) ? m : null;
}

const somaMetodos = (ms: Metodo[], filtro: (m: Metodo) => boolean) => ms.filter(filtro).reduce((s, m) => s + (Number(m.amount) || 0), 0);

const ativos = (o: VendaLike) => (o.order_items ?? []).filter((i) => i.status !== 'canceled');
const somaItens = (itens: ItemLike[]) => itens.reduce((s, i) => s + Number(i.price_at_time) * i.quantity, 0);

/** Desconto liberado pelo gerente nesta venda (payment_details.discount), ou null. Pedido antigo e app antigo não têm. */
export function descontoDoGerente(o: VendaLike): (DescontoDaConta & { total_desconto: number }) | null {
  const d = pdDe(o)?.discount;
  if (!d || typeof d !== 'object') return null;
  const v = Number(d.total_desconto);
  return Number.isFinite(v) && v > 0 ? { ...d, total_desconto: arred(v) } : null;
}

/** Cortesia registrada no pagamento da venda. */
export function cortesiaDaVenda(o: VendaLike): number {
  const ms = metodosDoPagamento(o);
  return ms ? arred(somaMetodos(ms, (m) => m.method === CORTESIA)) : 0;
}

/** Valor faturado da venda: o que foi pago, sem cortesia. Venda antiga sem formas gravadas: total gravado ou itens. */
export function valorFaturado(o: VendaLike): number {
  const ms = metodosDoPagamento(o);
  if (ms) return arred(somaMetodos(ms, (m) => m.method !== CORTESIA));
  const t = pdDe(o)?.total;
  if (typeof t === 'number' && Number.isFinite(t)) return t;
  return arred(somaItens(ativos(o)));
}

/**
 * Regra única de contagem (ticket 32, F-05): a conta paga conta igual na tela, no Excel e no PDF. O valor é o faturado
 * (venda sem forma de pagamento gravada vale o total gravado ou os itens) e só conta quando é maior que zero (cortesia e conta zerada não contam).
 */
export function contaComoPaga(o: VendaLike): { conta: boolean; recebido: number } {
  const recebido = valorFaturado(o);
  return { conta: recebido > 0, recebido };
}

const diaSP = (iso: string): string => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });

/**
 * Instante em que a venda vale nos relatórios: o do pagamento (`pago_em_conta` que o servidor manda; senão `pago_em` gravado no
 * pagamento; senão, conta antiga sem esse registro, a hora em que o pedido foi aberto). Nunca regrava nada.
 */
export function instanteDoPagamento(o: VendaLike): string {
  const pe = pdDe(o)?.pago_em;
  return o.pago_em_conta || (typeof pe === 'string' && pe ? pe : '') || o.created_at || '';
}
/**
 * Data e hora que o Histórico mostra na linha da venda: o instante do pagamento quando o pagamento o gravou (`pago_em`);
 * conta antiga, sem esse registro, continua mostrando a hora do pedido principal (empate de itens: o mais antigo).
 */
export function instanteNoHistorico(o: VendaLike): string {
  const pe = pdDe(o)?.pago_em;
  return (typeof pe === 'string' && pe ? pe : '') || o.created_at || '';
}
/** Dia (AAAA-MM-DD) do pagamento no fuso de São Paulo. Venda sem nenhuma data devolve ''. */
export const diaDoPagamento = (o: VendaLike): string => { const i = instanteDoPagamento(o); return i ? diaSP(i) : ''; };
/** Mês (AAAA-MM) do pagamento no fuso de São Paulo: 21h de 31/10 é outubro, mesmo sendo 01/11 em UTC. */
export const mesDoPagamento = (o: VendaLike): string => diaDoPagamento(o).slice(0, 7);

/** Mesma chave do banco (_chave_conta_paga): payment_id, senão mesa + formas + total + operador + turno. */
export function chaveContaPaga(o: VendaLike): string {
  const pd = pdDe(o);
  if (pd?.payment_id) return pd.payment_id;
  if (!pd || !Array.isArray(pd.methods)) return `pedido|${o.id}`;
  return `${o.table_id ?? o.id}|${JSON.stringify(pd.methods)}|${pd.total ?? ''}|${pd.operador_id ?? ''}|${pd.cash_shift_id ?? ''}`;
}

/**
 * Junta os pedidos da mesma conta numa venda só (itens somados). A venda fica com o id do pedido principal
 * (o que tem mais itens que não são taxa; empate: o mais antigo da lista), então reimprimir/detalhar segue funcionando.
 */
export function agruparPorConta<T extends VendaLike>(vendas: T[]): T[] {
  const grupos = new Map<string, T[]>();
  const ordem: string[] = [];
  for (const v of vendas) {
    const k = chaveContaPaga(v);
    const g = grupos.get(k);
    if (g) g.push(v); else { grupos.set(k, [v]); ordem.push(k); }
  }
  return ordem.map((k) => {
    // pedidos do mais antigo ao mais novo: no empate de itens o principal é o mais antigo (a hora do Histórico é a dele)
    const g = [...grupos.get(k)!].sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
    if (g.length === 1) return g[0];
    const qtdProdutos = (v: T) => ativos(v).filter((i) => !i.product?.fee_type).length;
    const principal = g.reduce((a, b) => (qtdProdutos(b) > qtdProdutos(a) ? b : a));
    // dia da conta: o pago_em gravado (o primeiro, do pedido mais antigo); sem ele, o pedido mais antigo da conta
    const quando = g.map((v) => v.pago_em_conta || (typeof pdDe(v)?.pago_em === 'string' ? pdDe(v)!.pago_em : '')).find(Boolean) || g[0].created_at;
    const desconto = g.reduce((s, v) => s + (Number(v.coupon_discount) || 0), 0);
    return {
      ...principal,
      pago_em_conta: principal.pago_em_conta || quando,
      coupon_discount: desconto || principal.coupon_discount,
      order_items: [principal, ...g.filter((v) => v !== principal)].flatMap((v) => v.order_items ?? []),
      nota_autorizada: g.some((v) => v.nota_autorizada === true) ? true : principal.nota_autorizada,
      pedidos_da_conta: g.map((v) => v.id),
    } as T;
  });
}

export type ConfigTaxa = { cobraTaxa: boolean; percentual: number };

export type Decomposicao = {
  /** Desconto liberado pelo gerente (separado do cupom em `desconto`). itens - desconto - descontoGerente + taxa + ... = bruto. */
  descontoGerente: number;
  itens: number; desconto: number; taxa: number; outras: number; excesso: number; cortesia: number; recebido: number; bruto: number;
};

/**
 * Decompõe UMA conta (já agrupada). Taxa de serviço = taxa lançada como item + o que foi pago acima dos itens, até o
 * percentual da loja; o que passar disso é "pago a mais". Conta 100% cortesia não tem taxa.
 */
export function decomporVenda(o: VendaLike, cfg: ConfigTaxa = { cobraTaxa: true, percentual: 0.1 }): Decomposicao {
  const its = ativos(o);
  const itens = arred(somaItens(its.filter((i) => !i.product?.fee_type)));
  const taxaItem = arred(somaItens(its.filter((i) => i.product?.fee_type === 'percent')));
  const outras = arred(somaItens(its.filter((i) => i.product?.fee_type === 'fixed')));
  const desconto = arred(Number(o.coupon_discount) || 0);
  const descontoGerente = descontoDoGerente(o)?.total_desconto ?? 0;
  const ms = metodosDoPagamento(o);
  const bruto = ms ? arred(somaMetodos(ms, () => true)) : valorFaturado(o);
  const recebido = ms ? arred(somaMetodos(ms, (m) => m.method !== CORTESIA)) : bruto;
  const cortesia = arred(bruto - recebido);
  if (recebido <= 0) return { descontoGerente, itens, desconto, taxa: 0, outras, excesso: 0, cortesia, recebido, bruto };
  const taxaAuto = Math.max(arred(bruto - (itens - desconto - descontoGerente) - taxaItem - outras), 0);
  const teto = arred(Math.max(itens - desconto, 0) * cfg.percentual) + 0.01;
  const taxaAutoOk = cfg.cobraTaxa ? Math.min(taxaAuto, teto) : 0;
  return { descontoGerente, itens, desconto, taxa: arred(taxaAutoOk + taxaItem), outras, excesso: Math.max(arred(taxaAuto - taxaAutoOk), 0), cortesia, recebido, bruto };
}

/** Configuração de taxa a partir de stores.config (liga/desliga + percentual via resolveServiceFeeRate). */
export function configTaxaDaLoja(config: { charge_service_fee?: boolean } & Parameters<typeof resolveServiceFeeRate>[0] | null | undefined): ConfigTaxa {
  return { cobraTaxa: !!config?.charge_service_fee, percentual: resolveServiceFeeRate(config) };
}
