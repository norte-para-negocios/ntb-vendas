// Quanto do desconto da conta vai para uma NFC-e (ticket 03 do desconto-gerente, 15/12/2026). Pura, sem banco: a rota de emissão
// (app/api/fiscal/emitir/route.ts) lê o payment_details da venda e os valores dos itens e chama aqui.
import { descontoDoPedido } from '@/lib/descontoConta';

const centavos = (v: number) => Math.round(v * 100) / 100;

/**
 * Desconto (R$) que esta nota leva. `payment_details.discount.total_desconto` é o da CONTA inteira (várias comandas da mesma mesa
 * gravam o mesmo payment_details, e a nota da conta junta todas). Se a nota cobre só parte dos itens da venda (nota por pessoa, ou
 * itens já faturados em outra nota), leva a parte proporcional ao valor dos itens; senão, o desconto inteiro.
 * Pedido sem desconto (qualquer pedido antigo) devolve 0 e a nota sai como sempre.
 */
export function descontoDaNota(p: { paymentDetails: unknown; valorItensDaNota: number; valorItensDaVenda?: number | null }): number {
  const d = descontoDoPedido(p.paymentDetails);
  if (!d) return 0;
  const total = centavos(d.total_desconto);
  const venda = p.valorItensDaVenda;
  if (venda == null || !Number.isFinite(venda) || venda <= 0 || p.valorItensDaNota >= venda - 0.005) return total;
  if (!(p.valorItensDaNota > 0)) return 0;
  return centavos((total * p.valorItensDaNota) / venda);
}
