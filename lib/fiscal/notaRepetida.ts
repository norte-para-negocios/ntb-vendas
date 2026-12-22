// Uma venda = um documento na SEFAZ (Sertão 20/12/2026: 2031/2 e 6/70 autorizadas para a mesma venda). A contingência feita no
// computador da loja só vai à SEFAZ se a venda (mesma âncora order_id, mesma pessoa) ainda não tem outra nota autorizada.
import type { getSupabaseAdmin } from '@/lib/supabaseAdmin';

export interface NotaDaVenda { id?: string; store_id: string; order_id: string | null; ambiente: string; pessoa_identificador?: string | null }
export interface NotaAutorizada { id: string; numero: number | null; serie: number | null }

/** Lança se o banco não responder: quem chama deixa a nota na fila e tenta depois, nunca envia sem saber. */
export async function notaQueJaCobreAVenda(admin: ReturnType<typeof getSupabaseAdmin>, nota: NotaDaVenda): Promise<NotaAutorizada | null> {
  if (!nota.order_id) return null;
  let q = admin.from('fiscal_notas').select('id, numero, serie')
    .eq('store_id', nota.store_id).eq('order_id', nota.order_id).eq('ambiente', nota.ambiente).eq('status', 'autorizada');
  q = nota.pessoa_identificador ? q.eq('pessoa_identificador', nota.pessoa_identificador) : q.is('pessoa_identificador', null);
  if (nota.id) q = q.neq('id', nota.id);
  const { data, error } = await q.limit(1);
  if (error) throw new Error(`não deu para conferir se a venda já tem nota: ${error.message}`);
  return (data?.[0] as NotaAutorizada | undefined) ?? null;
}

export function motivoNaoEnviada(outra: Pick<NotaAutorizada, 'numero' | 'serie'>): string {
  return `A venda já tem a nota ${outra.numero} (série ${outra.serie}) autorizada. Esta, feita sem internet, não foi enviada à SEFAZ para não duplicar. Avise a contabilidade para inutilizar o número.`;
}
