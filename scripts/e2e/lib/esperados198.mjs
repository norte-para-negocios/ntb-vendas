// Portão (01/12/2026, decisão do Joaquim: "faz oq achar melhor", opção b): com a migration 198 DESFEITA no banco, o app
// novo tenta a função nova e cai sozinho no caminho antigo. A 1ª tentativa dá 404 (PGRST202, ou 42883 na
// close_cash_shift_v2, que chama uma base que sumiu). Esses 404 são ESPERADOS só enquanto a 198 não está no banco e só
// nestas funções; com a 198 aplicada, voltam a reprovar. Qualquer outro erro continua reprovando.

// true = só conta quando a chamada levou p_token (a função antiga sem p_token existe e não pode dar 404).
export const FUNCOES_DA_198 = {
  create_order_v3: false,
  move_table_v2: false,
  close_cash_shift_v2: false,
  open_cash_shift_secure: true,
  close_cash_shift_secure: true,
};

/** SQL que diz se a 198 NÃO está no banco ('t'): sem a base do fechamento de caixa e sem p_prova no create_order_v3. */
export const SQL_SEM_198 = `select (select count(*) from pg_proc where proname = '_close_cash_shift_secure_base') = 0
  and not exists (select 1 from pg_proc where proname = 'create_order_v3' and pg_get_function_identity_arguments(oid) like '%p_prova%');`;

const rpcDe = (texto) => String(texto).match(/\/rest\/v1\/rpc\/(\w+)/)?.[1] ?? null;

/** Separa os erros: devolve o Set dos que são esperados pela 198 desfeita (http 404 + o console 404 do mesmo aparelho). */
export function esperadosPela198(erros, sem198) {
  const esperados = new Set();
  if (!sem198) return esperados;
  const saldo = new Map(); // aparelho -> quantos "Failed to load resource: 404" de console ainda podem ser desta regra
  for (const e of erros) {
    if (e.tipo !== 'http' || e.status !== 404 || !/^404 POST /.test(e.texto)) continue;
    const fn = rpcDe(e.texto);
    if (!fn || !(fn in FUNCOES_DA_198)) continue;
    if (FUNCOES_DA_198[fn] && !e.comToken) continue;
    esperados.add(e);
    saldo.set(e.nome, (saldo.get(e.nome) ?? 0) + 1);
  }
  for (const e of erros) {
    if (e.tipo !== 'console' || !/status of 404/.test(e.texto)) continue;
    const n = saldo.get(e.nome) ?? 0;
    if (n > 0) { esperados.add(e); saldo.set(e.nome, n - 1); }
  }
  return esperados;
}
