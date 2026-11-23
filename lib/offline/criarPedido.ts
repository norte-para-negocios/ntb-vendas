import { supabase } from '../supabaseClient';
import { tokenDaSessaoLocal, provaDoLancador } from '../provaLancador';

type Resultado = { success: boolean; order_id?: string; message?: string; duplicado?: boolean };

// Chama a create_order_v3 (idempotente por p_client_request_id: o mesmo pedido reenviado devolve a resposta guardada em vez
// de criar outro). Se o banco ainda não tem a migration 162 (PGRST202), cai na create_order_secure sem o id.
// Rede/timeout PROPAGA (quem chama decide enfileirar); regra de negócio volta em { success: false }.
export async function chamarCriarPedido(entrada: Record<string, unknown>): Promise<Resultado> {
  // Migration 197: pedido de garçom leva o token da sessão e a prova da senha (a fila antiga, sem eles, pega os de agora).
  const payload = entrada.p_added_by_role === 'garcom' && entrada.p_token === undefined
    ? { ...entrada, p_token: tokenDaSessaoLocal(), p_prova: provaDoLancador(String(entrada.p_store_id), String(entrada.p_added_by_name ?? entrada.p_customer_name ?? '')) }
    : entrada;
  const { data, error } = await supabase.rpc('create_order_v3', payload);
  if (error && (error as { code?: string }).code === 'PGRST202') {
    // Banco sem a 197 (nem a 162): sem o id do pedido, sem token e sem prova.
    const { p_client_request_id: _ignorado, p_token: _t, p_prova: _p, ...semId } = payload;
    const r = await supabase.rpc('create_order_secure', semId);
    if (r.error) throw r.error;
    return (r.data ?? { success: false, message: 'Resposta vazia.' }) as Resultado;
  }
  if (error) throw error;
  return (data ?? { success: false, message: 'Resposta vazia.' }) as Resultado;
}
