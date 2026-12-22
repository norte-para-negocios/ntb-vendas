// Fechamento sem internet no app do Windows: o fechamento entra na fila e, logo depois, o computador faz a NFC-e em
// contingência e a põe na fila também. Se a internet volta entre as duas coisas, quem sincroniza precisa ESPERAR a nota do
// computador antes de pedir outra ao servidor (Sertão 20/12/2026: 1 s de queda, duas notas autorizadas). Com teto: se o
// computador não fizer a nota, o servidor emite como sempre.
export const ESPERA_NOTA_DO_COMPUTADOR_MS = 20_000;
const PASSO_MS = 500;

export async function esperarNotaDoComputador(p: {
  paymentId: string | undefined;
  /** createdAt do fechamento na fila: a espera conta daí, então fechamento antigo não espera nada. */
  criadaEm: number;
  /** O aparelho que fechou faz nota sem internet (payload do fechamento). Ausente (fila de versão antiga) = não espera. */
  notaNoComputador: boolean;
  lerFila: () => Promise<{ type: string; payload: Record<string, unknown> }[]>;
  agora?: () => number;
  dormir?: (ms: number) => Promise<void>;
}): Promise<boolean> {
  if (!p.paymentId) return false;
  const agora = p.agora ?? Date.now;
  const dormir = p.dormir ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  // Conta também os passos: relógio do computador atrasado no meio da espera não prende a fila.
  for (let passos = 0; ; passos++) {
    const fila = await p.lerFila();
    if (fila.some((a) => a.type === 'registrar_nota_offline' && a.payload.paymentId === p.paymentId)) return true;
    if (!p.notaNoComputador || agora() - p.criadaEm >= ESPERA_NOTA_DO_COMPUTADOR_MS || passos * PASSO_MS >= ESPERA_NOTA_DO_COMPUTADOR_MS) return false;
    await dormir(PASSO_MS);
  }
}
