// Quem pode liberar Desconto e Cortesia sem digitar a senha de outra pessoa: dono, gerente, conta universal (Master) ou quem
// tem a permissão de administração. Mesmo critério do servidor (autorizar_gerente_secure, migration 215). Modo Aberto nunca.
type PessoaLike = { role?: string | null; permissions?: { admin?: boolean | null } | null } | null | undefined;

export function ehGerente(u: PessoaLike): boolean {
  if (!u || !u.role || u.role === 'open') return false;
  return u.role === 'owner' || u.role === 'manager' || u.role === 'universal' || u.permissions?.admin === true;
}

/** Forma de pagamento que só o gerente libera (Cortesia e Consumo sócios). Voucher não. */
export const formaPedeLiberacao = (id: string): boolean => id === 'COURTESY' || id === 'COURTESY_SOCIOS';
