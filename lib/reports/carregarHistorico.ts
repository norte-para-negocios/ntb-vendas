// Histórico e Resumo do dono (Administração › Vendas). fetchSalesHistory devolve [] em QUALQUER erro e avisa pelo onError;
// antes só o erro de rede ganhava aviso, e tempo esgotado no banco (57014), API sem o schema (PGRST002) ou sessão recusada
// apareciam como "R$ 0,00 · 0 vendas", igual a uma loja sem venda (robô de faturamento v2/v3, 26/11/2026).
// Aqui todo erro vira falha (rede ou servidor) e nunca vendas vazias; erro do servidor é tentado de novo uma vez.
import type { Order } from '@/types';
import { isNetworkError } from '../offline/network';

export type FalhaHistorico = 'rede' | 'servidor';
export type CargaHistorico = { vendas: Order[]; falha: null } | { vendas: null; falha: FalhaHistorico };

const dormirMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function carregarHistorico(
  buscar: (onError: (e: unknown) => void) => Promise<Order[]>,
  opcoes: { esperaMs?: number; dormir?: (ms: number) => Promise<void> } = {},
): Promise<CargaHistorico> {
  const { esperaMs = 1500, dormir = dormirMs } = opcoes;
  const umaVez = async (): Promise<CargaHistorico> => {
    let erro: unknown = null;
    let falhou = false;
    const vendas = await buscar((e) => { falhou = true; erro = e; });
    if (!falhou) return { vendas, falha: null };
    return { vendas: null, falha: isNetworkError(erro) ? 'rede' : 'servidor' };
  };
  const primeira = await umaVez();
  if (primeira.falha !== 'servidor') return primeira;
  await dormir(esperaMs);
  return umaVez();
}
