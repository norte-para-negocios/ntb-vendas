// lib/estornoEstoque.ts — regras PURAS do estorno no ERP quando item/pedido já baixado é cancelado (F-07, F-10, ticket 33).
// Fila: tabela integracao_estornos (migration 199). Servidor: lib/estornoEstoqueServidor.ts.
// O ERP confere o que já saiu (estorno repetido não devolve em dobro); aqui só se decide O QUE mandar e como ler a resposta.
import { proximaTentativa } from '@/lib/baixaEstoque';

/** Depois disso só o gerente reabre (a linha fica `erro`, visível). */
export const MAX_TENTATIVAS_ESTORNO = 8;

export interface ItemEstorno { codigo: string; quantidade: number }

export interface LinhaItemEstorno {
  quantity: number;
  selected_options: { omie_codigo?: string | null }[] | null;
  product: { omie_codigo: string | null; fee_type?: string | null } | null;
}

/** Itens do estorno de UMA linha cancelada: o produto e os adicionais com código do estoque (taxa/serviço não mexe no estoque). */
export function itensDoEstorno(linha: LinhaItemEstorno): ItemEstorno[] {
  const out = new Map<string, number>();
  const somar = (codigo: string | null | undefined) => { if (codigo) out.set(codigo, (out.get(codigo) ?? 0) + linha.quantity); };
  if (!linha.product?.fee_type) somar(linha.product?.omie_codigo);
  for (const o of linha.selected_options ?? []) somar(o.omie_codigo);
  return [...out].map(([codigo, quantidade]) => ({ codigo, quantidade }));
}

export type CorpoEstorno = { pedidoRef: string } | { pedidoRef: string; estornoRef: string; itens: ItemEstorno[] };

/**
 * Venda inteira (pedido cancelado, ou item cancelado que deixou o pedido sem nenhum item vivo) vai como estorno completo;
 * senão só o item cancelado vai ao ERP, com a id da linha como chave de idempotência. Sem itens com código: nada a estornar (null).
 */
export function montarCorpoEstorno(p: { pedidoId: string; tipo: 'item' | 'pedido'; itemId: string | null; pedidoCancelado: boolean; itensVivos: number; itens: ItemEstorno[] }): CorpoEstorno | null {
  if (p.tipo === 'pedido' || p.pedidoCancelado || p.itensVivos === 0 || !p.itemId) return { pedidoRef: p.pedidoId };
  if (!p.itens.length) return null;
  return { pedidoRef: p.pedidoId, estornoRef: p.itemId, itens: p.itens };
}

export type ResultadoEnvioEstorno = { status: 'ok' | 'erro' | 'manual'; erro?: string; detalhe?: unknown };

/** Lê a resposta do ERP. Estorno é idempotente no ERP, então qualquer falha é segura de repetir (nunca vira "incerto"). */
export function interpretarRespostaEstorno(http: number, json: unknown, opts: { parcialEnviado?: boolean } = {}): ResultadoEnvioEstorno {
  const j = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
  if (http < 200 || http >= 300) return { status: 'erro', erro: `O Estoque respondeu HTTP ${http}${typeof j.error === 'string' ? `: ${j.error}` : typeof j.reason === 'string' ? `: ${j.reason}` : ''}` };
  if (j.parcial_nao_suportado === true) return { status: 'manual', erro: typeof j.reason === 'string' ? j.reason : 'Estorno de item não é suportado nesta loja: conferir no Estoque', detalhe: j };
  if (j.ok === false) return { status: 'erro', erro: typeof j.reason === 'string' ? j.reason : 'O Estoque não conseguiu estornar tudo', detalhe: j };
  // Estorno de ITEM: um ERP antigo só lê `pedidoRef`, estorna a venda inteira e responde ok sem `parcial`. Só vale como ok com a prova
  // da versão nova (`parcial: true`) ou quando o ERP nada fez (`skipped`). Sem prova: manual (o gerente confere o que saiu no Estoque).
  if (opts.parcialEnviado && j.parcial !== true && j.skipped !== true) {
    return { status: 'manual', erro: 'O Estoque respondeu sem confirmar o estorno do item (versão antiga: pode ter estornado a venda inteira): conferir no Estoque', detalhe: j };
  }
  return { status: 'ok', detalhe: j };
}

/** Próxima tentativa (mesma espera da baixa: 2, 4, 8... no máximo 60 min); null quando esgotou. */
export function proximaTentativaEstorno(tentativas: number, agora: number = Date.now()): Date | null {
  return tentativas >= MAX_TENTATIVAS_ESTORNO ? null : proximaTentativa(tentativas, agora);
}
