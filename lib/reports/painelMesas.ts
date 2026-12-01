// Gráficos de ocupação do Painel (M13 da revisão do Vendas). Ocupação por hora, mapa de calor e funil contam QUANDO A MESA CHEGOU (a hora em que o
// pedido abriu); só o faturamento conta pelo pagamento (F-02). Por isso cada venda do Painel leva `chegada_em` (a hora em que abriu) ao lado do `created_at`,
// que no Painel vale o instante do pagamento. Funções puras, sem tela.
export type VendaDoPainel = { created_at: string; chegada_em?: string; table_id?: string | null };

/** Hora de chegada: `chegada_em` quando o Painel guardou; senão `created_at` (venda sem a troca). */
export const chegadaDaVenda = (o: VendaDoPainel): string => o.chegada_em ?? o.created_at;

/** Marca a venda com a hora de chegada e troca `created_at` pelo instante do pagamento (só faturamento olha para ele). */
export function comPagamentoNoPainel<T extends { created_at: string }>(o: T, instantePagamento: string): T & { chegada_em: string } {
  return { ...o, chegada_em: o.created_at, created_at: instantePagamento || o.created_at };
}

export function ocupacaoPorHora(vendas: VendaDoPainel[]): { hour: string; count: number }[] {
  if (vendas.length === 0) return [];
  const map = new Map<number, number>();
  let minHour = 23, maxHour = 0;
  vendas.forEach((o) => {
    const hour = new Date(chegadaDaVenda(o)).getHours();
    map.set(hour, (map.get(hour) || 0) + 1);
    if (hour < minHour) minHour = hour;
    if (hour > maxHour) maxHour = hour;
  });
  const result: { hour: string; count: number }[] = [];
  for (let h = minHour; h <= maxHour; h++) result.push({ hour: `${h}h`, count: map.get(h) || 0 });
  return result;
}

export function mapaDeCalor(vendas: VendaDoPainel[]): { hours: number[]; grid: number[][]; max: number } {
  if (vendas.length === 0) return { hours: [], grid: [], max: 0 };
  let minHour = 23, maxHour = 0;
  const counts = new Map<string, number>();
  vendas.forEach((o) => {
    const d = new Date(chegadaDaVenda(o));
    const hour = d.getHours();
    if (hour < minHour) minHour = hour;
    if (hour > maxHour) maxHour = hour;
    const key = `${d.getDay()}-${hour}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  const hours: number[] = [];
  for (let h = minHour; h <= maxHour; h++) hours.push(h);
  let max = 0;
  const grid = [0, 1, 2, 3, 4, 5, 6].map((day) => hours.map((h) => {
    const v = counts.get(`${day}-${h}`) || 0;
    if (v > max) max = v;
    return v;
  }));
  return { hours, grid, max };
}

export type SessaoDeMesa = { table_id: string; opened_at: string; closed_at?: string | null };

/** Funil: mesas abertas, mesas que chegaram a ter pedido dentro da sessão (pela hora de chegada do pedido) e mesas fechadas. */
export function funilDeMesas(sessoes: SessaoDeMesa[], vendasDeMesa: VendaDoPainel[]): { opened: number; withOrder: number; closed: number } {
  const withOrder = sessoes.filter((s) => vendasDeMesa.some((o) => {
    const t = new Date(chegadaDaVenda(o)).getTime();
    return o.table_id === s.table_id && t > new Date(s.opened_at).getTime() && (!s.closed_at || t < new Date(s.closed_at).getTime());
  })).length;
  return { opened: sessoes.length, withOrder, closed: sessoes.filter((s) => s.closed_at).length };
}
