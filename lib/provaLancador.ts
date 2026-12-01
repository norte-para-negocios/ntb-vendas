// Migration 198: a conferência de senha do modo Aberto devolve uma PROVA (não é sessão) de que aquela pessoa digitou a senha dela.
// Guardada por loja + nome neste aparelho (30 dias, como a cópia das senhas) para o pedido, inclusive o da fila sem internet.
// Módulo à parte (sem importar lib/api.ts) para a fila offline usar sem ciclo de importação.
import { CHAVE_TOKEN_LOJA, CHAVE_TOKEN_ADMIN } from './atorAtual';

const CHAVE_PROVAS = 'ntb-provas-lancador-v1';
const chaveProva = (storeId: string, nome: string) => `${storeId}::${nome.trim().toLowerCase()}`;
export const guardarProvaDoLancador = (storeId: string, nome: string | undefined, prova: unknown) => {
  try {
    if (!nome || typeof prova !== 'string' || !prova) return;
    const mapa = JSON.parse(window.localStorage.getItem(CHAVE_PROVAS) || '{}');
    mapa[chaveProva(storeId, nome)] = { prova, em: Date.now() };
    window.localStorage.setItem(CHAVE_PROVAS, JSON.stringify(mapa));
  } catch { /* sem armazenamento: segue sem prova */ }
};
export const provaDoLancador = (storeId: string, nome?: string | null): string | null => {
  try {
    if (!nome || typeof window === 'undefined') return null;
    const x = JSON.parse(window.localStorage.getItem(CHAVE_PROVAS) || '{}')[chaveProva(storeId, nome)];
    return x && Date.now() - x.em < 29 * 24 * 60 * 60 * 1000 ? x.prova : null;
  } catch { return null; }
};

const lerLocal = (k: string): string | null => { try { return typeof window === 'undefined' ? null : window.localStorage.getItem(k); } catch { return null; } };
/** Token da sessão deste aparelho (lojista, senão Master) para quem não pode importar lib/api.ts. */
export const tokenDaSessaoLocal = (): string | null => lerLocal(CHAVE_TOKEN_LOJA) || lerLocal(CHAVE_TOKEN_ADMIN);
