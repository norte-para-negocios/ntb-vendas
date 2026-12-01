// Pedido feito SEM internet: quem imprime o papel (regra única, 01/12/2026, "o computador tem prioridade"):
//  - app do Windows: imprime direto na impressora de rede (como sempre);
//  - app do Android: manda primeiro para um computador da loja na rede local (/imprimir); SÓ se nenhum computador
//    aceitar, imprime direto (se "Este aparelho imprime" estiver ligado; senão o `direto` devolve 0);
//  - navegador: só o computador.
// Nunca os dois para o mesmo pedido: o direto do Android só roda depois de nenhum computador aceitar.
export async function imprimirPedidoSemInternet<T>(o: {
  plataforma: 'windows' | 'android' | 'navegador';
  tickets: T[];
  direto: (t: T) => Promise<number>;
  peloComputador: () => Promise<boolean>;
}): Promise<{ impressas: number; peloComputador: boolean }> {
  const diretoEmTodos = async () => { let n = 0; for (const t of o.tickets) n += await o.direto(t).catch(() => 0); return n; };
  if (o.plataforma === 'windows') return { impressas: await diretoEmTodos(), peloComputador: false };
  if (await o.peloComputador().catch(() => false)) return { impressas: 0, peloComputador: true };
  return { impressas: o.plataforma === 'android' ? await diretoEmTodos() : 0, peloComputador: false };
}

export function plataformaAtual(): 'windows' | 'android' | 'navegador' {
  if (typeof window === 'undefined') return 'navegador';
  const e = (window as { electronApp?: { plataforma?: string; printDirectNetwork?: unknown } }).electronApp;
  if (e?.plataforma === 'android') return 'android';
  return e?.printDirectNetwork ? 'windows' : 'navegador';
}
