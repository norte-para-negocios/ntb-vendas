// Consumo sócios: o nome do sócio é digitado na hora (decisão do Joaquim, 15/12/2026), sem cadastro. Para o mesmo sócio não
// virar grafias diferentes, a tela sugere os nomes já usados na loja: os do histórico de pedidos já carregado
// (payment_details.methods[].partner_name) e os lembrados neste aparelho. Nada aqui chama o servidor.

/** Chave de comparação: sem acento, sem maiúscula, espaços únicos. "  João  Silva" = "joao silva". */
export const chaveDoSocio = (nome: string): string =>
  nome.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Nome para gravar: sem espaço sobrando nas pontas e no meio. */
export const limparNomeDoSocio = (nome: string): string => nome.replace(/\s+/g, ' ').trim();

type PedidoLike = { payment_details?: unknown } | null | undefined;

/** Nomes de sócios já usados nos pedidos dados (mais usado primeiro; grafias iguais contam como um só). */
export function nomesDeSocios(pedidos: PedidoLike[] | null | undefined): string[] {
  const achados = new Map<string, { nome: string; vezes: number }>();
  for (const o of pedidos ?? []) {
    const pd = (o?.payment_details ?? null) as { methods?: { method?: string; partner_name?: string | null }[]; discount?: { partner_name?: string | null } | null } | null;
    // Nome do sócio vem da forma Consumo sócios e do desconto com motivo Sócio (ticket 02).
    const nomes = [...(Array.isArray(pd?.methods) ? pd.methods.map((m) => m?.partner_name) : []), pd?.discount?.partner_name];
    for (const bruto of nomes) {
      const nome = limparNomeDoSocio(String(bruto ?? ''));
      if (!nome) continue;
      const k = chaveDoSocio(nome);
      const a = achados.get(k);
      if (a) a.vezes++; else achados.set(k, { nome, vezes: 1 });
    }
  }
  return [...achados.values()].sort((a, b) => b.vezes - a.vezes || a.nome.localeCompare(b.nome)).map((x) => x.nome);
}

/** Junta listas de nomes sem repetir (a primeira grafia vista vence). */
export function juntarNomes(...listas: string[][]): string[] {
  const vistos = new Set<string>();
  const out: string[] = [];
  for (const nome of listas.flat()) {
    const k = chaveDoSocio(nome);
    if (!k || vistos.has(k)) continue;
    vistos.add(k);
    out.push(limparNomeDoSocio(nome));
  }
  return out;
}

const chaveLocal = (storeId: string) => `norte:socios:${storeId}`;

/** Nomes lembrados neste aparelho (localStorage). Sem armazenamento = lista vazia. */
export function lerSociosLembrados(storeId: string): string[] {
  try {
    const bruto = typeof localStorage !== 'undefined' ? localStorage.getItem(chaveLocal(storeId)) : null;
    const v = bruto ? JSON.parse(bruto) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

/** Lembra um nome (o mais recente primeiro, no máximo 50). Se já existe com outra grafia, mantém a grafia anterior. */
export function lembrarSocio(storeId: string, nome: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const lista = juntarNomes(lerSociosLembrados(storeId), [nome]);
    const k = chaveDoSocio(nome);
    const ordenada = [lista.find((n) => chaveDoSocio(n) === k) ?? nome, ...lista.filter((n) => chaveDoSocio(n) !== k)].slice(0, 50);
    localStorage.setItem(chaveLocal(storeId), JSON.stringify(ordenada));
  } catch { /* sem persistência: só não sugere depois */ }
}

/**
 * Sugestões do campo: o que já foi usado nos pedidos + o lembrado aqui, filtrado pelo que a pessoa digitou. Se o nome digitado
 * bate com um já usado (sem diferenciar maiúscula/acento), `nomeCanonico` devolve a grafia existente para gravar igual.
 */
export function sugerirSocios(todos: string[], digitado: string): string[] {
  const k = chaveDoSocio(digitado);
  return todos.filter((n) => !k || chaveDoSocio(n).includes(k));
}
export function nomeCanonico(todos: string[], digitado: string): string {
  const limpo = limparNomeDoSocio(digitado);
  const k = chaveDoSocio(limpo);
  return todos.find((n) => chaveDoSocio(n) === k) ?? limpo;
}
