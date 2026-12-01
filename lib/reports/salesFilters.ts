// Filtros combináveis do histórico de vendas (relatórios, 2026-10-04). Todos os filtros ativos se combinam (E).
import type { Order } from '@/types';
import { getPaymentMethodLabel } from '../labels';
import { localDayAndMinutes } from '../priceSchedule';
import { instanteDoPagamento, diaDoPagamento, mesDoPagamento } from '../faturamento';

export interface SalesFilters {
  operator: string;
  method: string;
  brand: string;
  table: string;
  status: 'all' | 'delivered' | 'canceled';
  invoice: 'all' | 'with' | 'without';
  hourFrom: string;
  hourTo: string;
}

export const EMPTY_FILTERS: SalesFilters = { operator: '', method: '', brand: '', table: '', status: 'all', invoice: 'all', hourFrom: '', hourTo: '' };

const toMinutes = (t: string): number => { const [h, m] = t.split(':'); return Number(h) * 60 + Number(m || 0); };

export function applySalesFilters(orders: Order[], f: SalesFilters): Order[] {
  return orders.filter((o) => {
    const pd = (o.payment_details ?? null) as { operador_nome?: string; emitir_nota?: boolean; methods?: { method: string; brand?: string }[] } | null;
    const methods = Array.isArray(pd?.methods) ? pd!.methods! : [];
    if (f.operator && pd?.operador_nome !== f.operator) return false;
    if (f.method && !methods.some((m) => m.method === f.method)) return false;
    if (f.brand && !methods.some((m) => m.brand === f.brand)) return false;
    if (f.table && String((o as any).tables?.number ?? '') !== f.table) return false;
    if (f.status !== 'all' && o.status !== f.status) return false;
    // "Com nota" = nota fiscal autorizada de fato (ticket 36, F-28), não o marcador emitir_nota do pagamento. Servidor sem a migration 201
    // não manda o campo: nesse caso vale o marcador de antes.
    if (f.invoice !== 'all') {
      const comNota = typeof o.nota_autorizada === 'boolean' ? o.nota_autorizada : pd?.emitir_nota === true;
      const semNota = typeof o.nota_autorizada === 'boolean' ? !o.nota_autorizada : !!pd && pd.emitir_nota === false;
      if (f.invoice === 'with' ? !comNota : !semNota) return false;
    }
    if (f.hourFrom || f.hourTo) {
      // M12: a faixa de horário é a do PAGAMENTO (o servidor acha a venda por ele); conta antiga sem pagamento gravado cai na hora do pedido
      const { minutes } = localDayAndMinutes(new Date(instanteDoPagamento(o) || o.created_at), 'America/Bahia');
      if (f.hourFrom && minutes < toMinutes(f.hourFrom)) return false;
      if (f.hourTo && minutes > toMinutes(f.hourTo)) return false;
    }
    return true;
  });
}

export function describeFilters(f: SalesFilters): { key: keyof SalesFilters; label: string }[] {
  const chips: { key: keyof SalesFilters; label: string }[] = [];
  if (f.operator) chips.push({ key: 'operator', label: `Operador: ${f.operator}` });
  if (f.method) chips.push({ key: 'method', label: `Forma: ${getPaymentMethodLabel(f.method)}` });
  if (f.brand) chips.push({ key: 'brand', label: `Bandeira: ${f.brand}` });
  if (f.table) chips.push({ key: 'table', label: `Mesa ${f.table}` });
  if (f.status !== 'all') chips.push({ key: 'status', label: f.status === 'canceled' ? 'Canceladas' : 'Entregues' });
  if (f.invoice !== 'all') chips.push({ key: 'invoice', label: f.invoice === 'with' ? 'Com nota' : 'Sem nota' });
  if (f.hourFrom || f.hourTo) chips.push({ key: 'hourFrom', label: `Horário ${f.hourFrom || '00:00'}–${f.hourTo || '23:59'}` });
  return chips;
}

export const activeFilterCount = (f: SalesFilters): number => describeFilters(f).length;

/**
 * Período do Histórico (mês, dia inicial e final em AAAA-MM-DD): vale pelo dia do PAGAMENTO no fuso de São Paulo, como o servidor
 * (fetch_sales_history_secure) e os relatórios. Antes comparava com a hora em que o pedido abriu (M12 da revisão do Vendas).
 */
export function filtrarPorPeriodoDoPagamento<T extends Order>(orders: T[], p: { month?: string; start?: string; end?: string }): T[] {
  return orders.filter((o) => {
    if (p.month && mesDoPagamento(o) !== p.month) return false;
    if (p.start || p.end) {
      const dia = diaDoPagamento(o);
      if (p.start && dia < p.start) return false;
      if (p.end && dia > p.end) return false;
    }
    return true;
  });
}
