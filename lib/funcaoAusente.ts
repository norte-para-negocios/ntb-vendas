// "A função não existe no servidor": PGRST202 (PostgREST não acha a assinatura) ou 42883 (Postgres: a função chamada,
// ou uma que ela chama por dentro, não existe; o PostgREST devolve HTTP 404). Nos dois casos NADA foi gravado
// (a assinatura não existe, ou a transação da chamada foi desfeita), então é seguro cair na função antiga.
// Qualquer outro erro (rede, recusa de negócio, tempo esgotado) NÃO cai: pode ter executado.
export function funcaoNaoExiste(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === 'PGRST202' || code === '42883';
}
