// Leitura da cópia local (SÓ SELECT) para o gabarito do faturamento (ticket 20): lê direto das TABELAS (orders, order_items, products, tables, stores,
// fiscal_notas, cash_shift_audit_events). Não usa RPC nem lib do Vendas. Fala só com 127.0.0.1:54430.
import { conectar, type Banco } from './conta-dados.ts'
import { centavos, taxaSobre, type PedidoGab, type LojaGab, type FormaGab, type ItemGab } from './fat-gabarito.ts'
import { taxaDaLoja } from './conta-gabarito.ts'

export { conectar, type Banco }

export type LojaFat = { id: string; slug: string; nome: string; loja: LojaGab }
export async function lerLojas(db: Banco): Promise<LojaFat[]> {
  const rs = (await db.query('select id, slug, name, config from public.stores order by slug')).rows
  return rs.map((r: any) => ({ id: r.id, slug: r.slug, nome: r.name, loja: { cobraTaxa: !!r.config?.charge_service_fee, taxa10000: taxaDaLoja(r.config?.service_fee_rate) } }))
}

const num = (v: unknown) => (v == null ? null : Number(v))
function formasDe(pd: any): FormaGab[] | null {
  if (!pd || !Array.isArray(pd.methods)) return null
  return pd.methods.map((m: any) => ({ metodo: String(m.method), centavos: centavos(m.amount), bandeira: m.brand ?? null }))
}

/** Pedidos da loja (todos os status) criados a partir de `desdeIso` (UTC), com itens, produto e mesa. */
export async function lerPedidos(db: Banco, lojaId: string, desdeIso = '2000-01-01T00:00:00Z'): Promise<PedidoGab[]> {
  const os = (await db.query(
    `select o.id, o.table_id, o.status, o.order_type, o.created_at, o.updated_at, o.coupon_discount, o.customer_name, o.payment_details, t.number as mesa
       from public.orders o left join public.tables t on t.id = o.table_id
      where o.store_id = $1 and o.created_at >= $2 order by o.created_at, o.id`, [lojaId, desdeIso])).rows
  const is = (await db.query(
    `select i.order_id, i.quantity, i.price_at_time, i.status, i.added_by_name, i.added_by_role, i.selected_options,
            p.id as pid, p.name as pname, p.category_id, p.fee_type
       from public.order_items i join public.orders o on o.id = i.order_id left join public.products p on p.id = i.product_id
      where o.store_id = $1 and o.created_at >= $2`, [lojaId, desdeIso])).rows
  const porPedido = new Map<string, ItemGab[]>()
  for (const r of is) {
    const it: ItemGab = {
      produtoId: r.pid ?? null, produto: r.pname ?? 'Produto Indisponível', categoriaId: r.category_id ?? null, qtd: Number(r.quantity),
      precoCent: centavos(r.price_at_time), cancelado: r.status === 'canceled', taxa: r.fee_type === 'percent' || r.fee_type === 'fixed' ? r.fee_type : null,
      lancouNome: r.added_by_name ?? null, lancouPapel: r.added_by_role ?? null,
      opcoes: Array.isArray(r.selected_options) ? r.selected_options.map((o: any) => String(o.name)) : [],
    }
    ;(porPedido.get(r.order_id) ?? porPedido.set(r.order_id, []).get(r.order_id)!).push(it)
  }
  return os.map((o: any): PedidoGab => {
    const pd = o.payment_details
    return {
      id: o.id, mesaId: o.table_id, mesaNumero: o.mesa != null ? String(o.mesa) : null, tipo: o.order_type, status: o.status, criadoEm: new Date(o.created_at).toISOString(),
      descontoCent: centavos(o.coupon_discount), clienteNome: o.customer_name, atualizadoEm: o.updated_at ? new Date(o.updated_at).toISOString() : null,
      pagamento: pd && typeof pd === 'object' ? {
        paymentId: pd.payment_id ?? null, emitirNota: pd.emitir_nota === true, formas: formasDe(pd), totalCent: typeof pd.total === 'number' ? centavos(pd.total) : null,
        operadorId: pd.operador_id ?? null, operadorNome: pd.operador_nome ?? null, turnoId: pd.cash_shift_id ?? null, pagoEm: typeof pd.pago_em === 'string' ? pd.pago_em : null,
      } : null,
      itens: porPedido.get(o.id) ?? [],
    }
  })
}

export type NotaGab = { id: string; orderId: string | null; status: string; modelo: string; ambiente: string; valorCent: number; criadoEm: string; motivo: string | null; canceladaEm: string | null }
export async function lerNotas(db: Banco, lojaId: string): Promise<NotaGab[]> {
  const rs = (await db.query('select id, order_id, status, modelo, ambiente, valor_total, created_at, motivo_erro, cancelada_em from public.fiscal_notas where store_id = $1', [lojaId])).rows
  return rs.map((r: any) => ({ id: r.id, orderId: r.order_id, status: r.status, modelo: r.modelo, ambiente: r.ambiente, valorCent: centavos(num(r.valor_total)), criadoEm: new Date(r.created_at).toISOString(), motivo: r.motivo_erro, canceladaEm: r.cancelada_em ? new Date(r.cancelada_em).toISOString() : null }))
}

export type EventoGab = { operador: string; tipo: string; quando: string; valorCent: number; produto: string | null }
export async function lerEventos(db: Banco, lojaId: string, deIso: string, ateIso: string): Promise<EventoGab[]> {
  const rs = (await db.query(
    `select operator_name, event_type, created_at, details from public.cash_shift_audit_events where store_id = $1 and created_at >= $2 and created_at < $3 order by created_at desc`, [lojaId, deIso, ateIso])).rows
  return rs.map((r: any) => ({ operador: r.operator_name, tipo: r.event_type, quando: new Date(r.created_at).toISOString(), valorCent: /^-?[0-9]+(\.[0-9]+)?$/.test(String(r.details?.valor ?? '')) ? centavos(r.details.valor) : 0, produto: r.details?.produto ?? null }))
}

export { taxaSobre }
