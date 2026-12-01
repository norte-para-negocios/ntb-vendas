// Tamanho da letra do papel de PEDIDO (cozinha/bar) nas térmicas em modo Direto (ESC/POS), 01/12/2026, pedido do dono.
// Por loja: `stores.config.tamanho_letra_pedido`. Sem a chave = "Extra grande" (letra dupla, como sempre foi).
//   80 mm                                   58 mm
//   Pequeno      Fonte A normal   48 col     32 col
//   Médio        Fonte A alta     48 col     32 col
//   Grande       Fonte B dupla    32 col     21 col
//   Extra grande Fonte A dupla    24 col     16 col  (o de antes)
// Como chega à impressora sem mudar a fila: o texto do pedido começa com o comando ESC/POS do tamanho (`prefixoDoTamanho`).
// O motor novo (Windows e Android, `toEscPos`) reconhece o prefixo e não liga a letra dupla automática; um motor ANTIGO
// manda o prefixo cru para a impressora depois do próprio comando dele, então o tamanho também vale lá. "Extra grande"
// não tem prefixo: o papel sai byte a byte igual ao de antes. Só impressora em modo Direto (`print_mode='raw'`); no modo
// driver o texto vai sem comando nenhum (não muda).

export type TamanhoLetra = 'pequeno' | 'medio' | 'grande' | 'extra';
export const TAMANHOS_LETRA: { valor: TamanhoLetra; rotulo: string }[] = [
  { valor: 'pequeno', rotulo: 'Pequeno' },
  { valor: 'medio', rotulo: 'Médio' },
  { valor: 'grande', rotulo: 'Grande' },
  { valor: 'extra', rotulo: 'Extra grande' },
];
export const CHAVE_TAMANHO_LETRA = 'tamanho_letra_pedido';

export function tamanhoDaLoja(config: unknown): TamanhoLetra {
  const v = (config as Record<string, unknown> | null | undefined)?.[CHAVE_TAMANHO_LETRA];
  return v === 'pequeno' || v === 'medio' || v === 'grande' ? v : 'extra';
}

const colunasFonteA = (mm?: number | null) => (mm === 58 || mm === 48 ? 32 : 48);

/** Colunas do pedido em modo Direto para o tamanho escolhido. */
export function colunasDoTamanho(mm: number | null | undefined, tamanho: TamanhoLetra): number {
  const a = colunasFonteA(mm);
  if (tamanho === 'pequeno' || tamanho === 'medio') return a;
  if (tamanho === 'grande') return a === 48 ? 32 : 21; // Fonte B (64 / 42 colunas) em largura dupla
  return a / 2;
}

/** Comando ESC/POS no começo do texto (vazio no "Extra grande"). */
export const PREFIXOS_TAMANHO: Record<TamanhoLetra, string> = {
  pequeno: '\x1d!\x00',
  medio: '\x1d!\x01',
  grande: '\x1bM\x01\x1d!\x11',
  extra: '',
};
export const prefixoDoTamanho = (t: TamanhoLetra) => PREFIXOS_TAMANHO[t];

/** O texto já traz o tamanho? (o motor não liga a letra dupla automática). */
export const temPrefixoDeTamanho = (texto: string) => Object.values(PREFIXOS_TAMANHO).some((p) => p && texto.startsWith(p));

/** Texto sem os comandos (para mostrar na tela ou imprimir pelo navegador). */
export const semComandosDeTamanho = (texto: string) => texto.replace(/\x1bM[\x00\x01]|\x1d![\x00-\x7f]/g, '');

// Última leitura da loja guardada no aparelho: a Estação de impressão relê `stores.config` a cada ciclo
// (fetchImpressaoPausada, lib/api.ts) e grava aqui; quem monta o pedido lê daqui (vale sem internet também).
const chaveCache = (storeId: string) => `ntb-tamanho-letra:${storeId}`;
const memoria = new Map<string, TamanhoLetra>();
export function lembrarTamanhoDaLoja(storeId: string, config: unknown): void {
  const t = tamanhoDaLoja(config);
  memoria.set(storeId, t);
  try { if (typeof window !== 'undefined') window.localStorage.setItem(chaveCache(storeId), t); } catch { /* sem armazenamento */ }
}
export function tamanhoGuardado(storeId: string): TamanhoLetra {
  const m = memoria.get(storeId);
  if (m) return m;
  try { if (typeof window !== 'undefined') return tamanhoDaLoja({ [CHAVE_TAMANHO_LETRA]: window.localStorage.getItem(chaveCache(storeId)) }); } catch { /* */ }
  return 'extra';
}
