// Erro do SERVIDOR (tempo esgotado no banco 57014, 5xx do gateway...) ao conferir quem é o operador no F5.
// Diferente de "o servidor respondeu e a pessoa/loja não existe" (null) e de "sem rede" (cache): aqui não dá para saber,
// então quem restaura a sessão NÃO pode apagá-la (lentidão do banco no F5 deslogava o operador).
export class ErroServidorIndeterminado extends Error {
  readonly causa?: unknown;
  constructor(mensagem: string, causa?: unknown) {
    super(mensagem);
    this.name = 'ErroServidorIndeterminado';
    this.causa = causa;
  }
}

export const ehErroServidorIndeterminado = (e: unknown): e is ErroServidorIndeterminado =>
  e instanceof ErroServidorIndeterminado || (!!e && typeof e === 'object' && (e as { name?: unknown }).name === 'ErroServidorIndeterminado');

const dormirMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Repete `fn` quando ela lança ErroServidorIndeterminado (uma espera por tentativa extra); qualquer outro erro sobe na hora.
export async function comRetentativaDeServidor<T>(fn: () => Promise<T>, esperasMs: number[] = [1500, 4000], dormir: (ms: number) => Promise<void> = dormirMs): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!ehErroServidorIndeterminado(e) || i >= esperasMs.length) throw e;
      await dormir(esperasMs[i]);
    }
  }
}
