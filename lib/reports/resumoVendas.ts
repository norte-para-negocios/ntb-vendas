// Números dos três cartões do Resumo (Hoje, Esta semana, Este mês) e do período escolhido. Pura, sem I/O.
// Regra única de contagem (ticket 36, F-27): "Pedidos" e "Pedidos de mesa" contam só a conta com valor (cortesia 100% ou conta fechada
// em zero não é venda), então os pedidos de mesa nunca passam dos pedidos.
import { getOrderDisplayTotal } from '../calc';
import type { Order } from '@/types';

export type EstatisticasDoPeriodo = { total: number; count: number; ticket: number; tableOrders: number };

export function estatisticasDoPeriodo(orders: Order[]): EstatisticasDoPeriodo {
  // Acumula em centavos inteiros para evitar erro de arredondamento de ponto flutuante somando muitos pedidos.
  const totalCents = orders.reduce((sum, o) => sum + Math.round(getOrderDisplayTotal(o) * 100), 0);
  const comValor = orders.filter((o) => getOrderDisplayTotal(o) > 0);
  const count = comValor.length;
  const ticket = count > 0 ? Math.round(totalCents / count) / 100 : 0;
  const tableOrders = comValor.filter((o) => o.order_type === 'table').length;
  return { total: totalCents / 100, count, ticket, tableOrders };
}
