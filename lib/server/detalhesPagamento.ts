// Validação de shape de orders.payment_details (extraída de app/api/orders/pagamento-balcao/route.ts para ser testável; rota Next
// não pode exportar outra coisa além dos handlers). Ver o comentário original na rota sobre o porquê da validação estrita.
import { PAYMENT_METHOD_LABELS, CARD_BRAND_LABELS, MAQUININHA_LABELS } from '@/lib/labels';
import { ehMotivoDesconto, MOTIVO_TEXTO_MAX } from '@/lib/descontoConta';

// Cap arbitrário mas generoso — só impede payload absurdo.
const MAX_METHODS = 20;

export function isValidPaymentDetails(
  details: unknown
): details is { total: number; methods: { method: string; amount: number; brand?: string | null; acquirer?: string | null; courtesy_reason?: string | null; partner_name?: string | null; authorized_by?: string | null; authorization_id?: string | null }[]; emitir_nota?: boolean; cash_shift_id?: string; discount?: Record<string, unknown> } {
  if (!details || typeof details !== 'object') return false;
  const d = details as Record<string, unknown>;
  if (!Number.isFinite(d.total)) return false;
  if (!Array.isArray(d.methods)) return false;
  if (d.methods.length === 0 || d.methods.length > MAX_METHODS) return false;
  // Task 4 (2026-08-23): `emitir_nota`, quando presente, precisa ser
  // boolean de verdade — mesmo princípio de validação estrita de shape já
  // seguido no resto desta function (nunca confiar que o JSON que chegou
  // bate com o tipo TypeScript só porque o compilador achou bonito).
  if (d.emitir_nota !== undefined && typeof d.emitir_nota !== 'boolean') return false;
  // Task 2 (2026-08-23, plano frente-de-caixa, correção pós-revisão):
  // `cash_shift_id`, quando presente, precisa ser string — mesmo princípio
  // do `emitir_nota` acima. Sem esta checagem, o campo atravessava a
  // validação "de graça" (chaves desconhecidas não são rejeitadas aqui) e
  // qualquer shape (número, objeto, array) chegaria intacto até
  // `orders.payment_details`. Não valida formato UUID estrito — só o tipo,
  // suficiente pra impedir o shape errado de ser persistido.
  if (d.cash_shift_id !== undefined && typeof d.cash_shift_id !== 'string') return false;
  // Desconto (ticket 02, 15/12/2026): opcional; se vier, o shape tem de ser o de DescontoGravado (tipos e tamanhos, sem confiar no JSON).
  if (d.discount !== undefined && !descontoValido(d.discount)) return false;

  return d.methods.every((m) => {
    if (!m || typeof m !== 'object') return false;
    const method = m as Record<string, unknown>;
    if (typeof method.method !== 'string' || !(method.method in PAYMENT_METHOD_LABELS)) return false;
    if (!Number.isFinite(method.amount)) return false;
    if (method.brand !== undefined && method.brand !== null) {
      if (typeof method.brand !== 'string' || !(method.brand in CARD_BRAND_LABELS)) return false;
    }
    // Maquininha (migration 195): opcional, catálogo fechado, só em cartão de crédito/débito.
    if (method.acquirer !== undefined && method.acquirer !== null) {
      if (typeof method.acquirer !== 'string' || !Object.prototype.hasOwnProperty.call(MAQUININHA_LABELS, method.acquirer)) return false;
      if (method.method !== 'CREDIT' && method.method !== 'DEBIT') return false;
    }
    // Consumo sócios (214): nome do sócio, opcional, texto curto. Só valida o tipo; a tela exige o nome no app novo.
    if (method.partner_name !== undefined && method.partner_name !== null) {
      if (typeof method.partner_name !== 'string' || method.partner_name.length > 80) return false;
    }
    // Cortesia liberada pelo gerente (ticket 02): quem liberou e a linha de autorizacoes_gerente. Só tipo e tamanho.
    for (const campo of ['authorized_by', 'authorization_id'] as const) {
      const v = method[campo];
      if (v !== undefined && v !== null && (typeof v !== 'string' || v.length > 80)) return false;
    }
    return true;
  });
}

const opcional = (v: unknown, max: number) => v === undefined || v === null || (typeof v === 'string' && v.length <= max);

/** Shape de payment_details.discount (lib/descontoConta.ts, DescontoGravado). */
function descontoValido(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const x = raw as Record<string, unknown>;
  if (x.tipo !== 'PERCENT' && x.tipo !== 'VALUE') return false;
  if (!Number.isFinite(x.valor) || (x.valor as number) < 0) return false;
  if (!Number.isFinite(x.total_desconto) || (x.total_desconto as number) < 0) return false;
  if (x.total_bruto !== undefined && (!Number.isFinite(x.total_bruto) || (x.total_bruto as number) < 0)) return false;
  if (!ehMotivoDesconto(x.motivo)) return false;
  return opcional(x.motivo_texto, MOTIVO_TEXTO_MAX) && opcional(x.partner_name, 80)
    && opcional(x.autorizacao_id, 80) && typeof x.autorizado_por === 'string' && x.autorizado_por.length <= 80
    && opcional(x.autorizado_por_id, 80) && (x.liberacao_sem_internet === undefined || typeof x.liberacao_sem_internet === 'boolean');
}
