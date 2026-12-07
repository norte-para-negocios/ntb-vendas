// Ticket 09 do portão de compatibilidade: o app do Android (tablet/celular) avisa a própria versão na MESMA tabela que o
// Windows usa (`app_instances`, migration 129, escrita direta com a chave anon, igual ao print-engine.js do desktop).
// Sem migration nova: só as 5 colunas que o Windows já grava. O painel de versões passa a enxergar o aparelho sozinho.
// REGRA Nº 1: avisar é só "melhor esforço". Falha, demora ou tabela ausente nunca atrapalha pedido, conta, caixa ou impressão:
// nada aqui é esperado por quem opera o aparelho, tudo tem tempo limite e erro engolido.

export type RestInforme = (caminho: string, init?: { method?: string; body?: unknown; prefer?: string }) => Promise<unknown>;
export type ArmazenamentoSimples = { getItem(k: string): string | null; setItem(k: string, v: string): void };

const CHAVE_ID = 'ntb-aparelho-id';
export const INTERVALO_INFORME_MS = 5 * 60_000;
export const LIMITE_INFORME_MS = 8_000;

const hex6 = () => Array.from({ length: 6 }, () => Math.floor(Math.random() * 16).toString(16)).join('').toUpperCase();

/** Nome estável deste aparelho no painel (guardado no aparelho). Sem armazenamento, vale só nesta abertura. */
export function idDoAparelho(storage: ArmazenamentoSimples | null): string {
  try {
    const salvo = storage?.getItem(CHAVE_ID);
    if (salvo && /^Android-[0-9A-F]{6}$/.test(salvo)) return salvo;
  } catch { /* segue para criar */ }
  const novo = `Android-${hex6()}`;
  try { storage?.setItem(CHAVE_ID, novo); } catch { /* sem armazenamento */ }
  return novo;
}

/** Linha de `app_instances` do aparelho; null quando não há versão confiável (build sem versão não polui o painel). */
export function linhaDeVersao(a: { storeId: string; machine: string; versao: string | undefined; agora: Date }) {
  const m = /^v?(\d+(?:\.\d+){1,3})$/.exec((a.versao || '').trim());
  if (!m || !a.storeId || !a.machine) return null;
  return { store_id: a.storeId, machine: a.machine, platform: 'android', app_version: m[1], last_seen_at: a.agora.toISOString() };
}

type Opcoes = { storeId: string; versao: string | undefined; rest: RestInforme; storage: ArmazenamentoSimples | null; agora?: () => Date; limiteMs?: number };

/** Avisa uma vez. Nunca lança; devolve se conseguiu. */
export async function informarVersaoDoAparelho(o: Opcoes): Promise<boolean> {
  let relogio: ReturnType<typeof setTimeout> | undefined;
  try {
    const linha = linhaDeVersao({ storeId: o.storeId, machine: idDoAparelho(o.storage), versao: o.versao, agora: (o.agora ?? (() => new Date()))() });
    if (!linha) return false;
    const envio = o.rest('app_instances?on_conflict=store_id,machine', { method: 'POST', prefer: 'resolution=merge-duplicates', body: linha });
    envio.catch?.(() => {});
    const limite = new Promise<never>((_, rej) => { relogio = setTimeout(() => rej(new Error('tempo esgotado')), o.limiteMs ?? LIMITE_INFORME_MS); });
    await Promise.race([envio, limite]);
    return true;
  } catch { return false; } finally { if (relogio) clearTimeout(relogio); }
}

/** Avisa já e repete no intervalo, sem esperar nada. Devolve a função que para. */
export function iniciarInformeDeVersao(o: Opcoes & { intervaloMs?: number }): () => void {
  void informarVersaoDoAparelho(o);
  const timer = setInterval(() => { void informarVersaoDoAparelho(o); }, o.intervaloMs ?? INTERVALO_INFORME_MS);
  return () => clearInterval(timer);
}
