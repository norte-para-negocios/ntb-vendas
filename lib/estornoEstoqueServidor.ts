// lib/estornoEstoqueServidor.ts — lado servidor da fila de estorno no ERP (service role; nunca importar do browser).
// Regras puras em lib/estornoEstoque.ts; tabela e gatilhos na migration 199. Chamado pelo ciclo da baixa (baixaEstoqueRetry).
import type { SupabaseClient } from '@supabase/supabase-js';
import { itensDoEstorno, montarCorpoEstorno, interpretarRespostaEstorno, proximaTentativaEstorno, decidirEsperaDaBaixa, MAX_TENTATIVAS_ESTORNO, type LinhaItemEstorno, type ResultadoEnvioEstorno } from '@/lib/estornoEstoque';

interface LinhaEstorno { id: string; store_id: string; order_id: string; item_id: string | null; tipo: 'item' | 'pedido'; tentativas: number; updated_at?: string; created_at?: string }

const timeoutMs = () => Number(process.env.BAIXA_ESTOQUE_TIMEOUT_MS) || 60000;

async function salvar(admin: SupabaseClient, l: LinhaEstorno, r: ResultadoEnvioEstorno | { status: 'adiar'; erro: string; minutos: number }) {
  const agora = new Date();
  const adiar = r.status === 'adiar';
  const tentativas = adiar ? l.tentativas : l.tentativas + 1;
  const proxima = r.status === 'ok' || r.status === 'manual' ? null : adiar ? new Date(agora.getTime() + r.minutos * 60000) : proximaTentativaEstorno(tentativas);
  await admin.from('integracao_estornos').update({
    status: adiar ? 'pending' : r.status, tentativas, ultimo_erro: 'erro' in r ? r.erro ?? null : null,
    resultado: 'detalhe' in r ? r.detalhe ?? null : null,
    // esgotou as tentativas: fica `erro` com a hora no futuro distante (só o gerente reabre)
    proxima_tentativa: (proxima ?? new Date(agora.getTime() + 3650 * 86400000)).toISOString(),
    em_processamento_ate: null, resolvido_em: r.status === 'ok' || r.status === 'manual' ? agora.toISOString() : null, updated_at: agora.toISOString(),
  }).eq('id', l.id);
}

/** Processa UMA linha: confere a baixa, monta o corpo, chama o ERP e grava o resultado. */
export async function processarEstorno(admin: SupabaseClient, l: LinhaEstorno): Promise<'ok' | 'erro' | 'manual' | 'adiada'> {
  // Só estorna depois que a baixa deu ok: senão a baixa pendente sairia DEPOIS do estorno e deixaria a saída no ledger.
  const { data: baixa } = await admin.from('integracao_baixas').select('status, tentativas').eq('order_id', l.order_id).maybeSingle();
  if (!baixa) { await salvar(admin, l, { status: 'ok', detalhe: { sem_baixa: true } }); return 'ok'; }
  const espera = decidirEsperaDaBaixa({ status: String(baixa.status), tentativas: Number(baixa.tentativas) || 0 }, l.created_at);
  if (espera.acao === 'manual') { await salvar(admin, l, { status: 'manual', erro: espera.motivo, detalhe: { baixa: baixa.status } }); return 'manual'; }
  if (espera.acao === 'esperar') { await salvar(admin, l, { status: 'adiar', erro: `Esperando a baixa do pedido (${baixa.status})`, minutos: espera.minutos }); return 'adiada'; }

  const { data: pedido } = await admin.from('orders').select('status').eq('id', l.order_id).maybeSingle();
  const { count: vivos } = await admin.from('order_items').select('id', { count: 'exact', head: true }).eq('order_id', l.order_id).neq('status', 'canceled');
  let itens: ReturnType<typeof itensDoEstorno> = [];
  if (l.item_id) {
    const { data: item } = await admin.from('order_items').select('quantity, selected_options, product:products(omie_codigo, fee_type)').eq('id', l.item_id).maybeSingle();
    if (item) itens = itensDoEstorno(item as unknown as LinhaItemEstorno);
  }
  const corpo = montarCorpoEstorno({ pedidoId: l.order_id, tipo: l.tipo, itemId: l.item_id, pedidoCancelado: pedido?.status === 'canceled', itensVivos: vivos ?? 0, itens });
  if (!corpo) { await salvar(admin, l, { status: 'ok', detalhe: { sem_itens_com_codigo: true } }); return 'ok'; }

  const { data: secret } = await admin.from('store_ntb_estoque_secrets').select('ntb_estoque_url, ntb_estoque_api_key, ativo').eq('store_id', l.store_id).maybeSingle();
  let r: ResultadoEnvioEstorno;
  if (!secret?.ativo || !secret.ntb_estoque_url || !secret.ntb_estoque_api_key) {
    r = { status: 'erro', erro: !secret ? 'Loja sem integração com o Estoque configurada' : 'Integração com o Estoque desativada' };
  } else {
    try {
      const res = await fetch(`${String(secret.ntb_estoque_url).replace(/\/$/, '')}/api/integracao/venda/estornar`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret.ntb_estoque_api_key}` },
        body: JSON.stringify(corpo), signal: AbortSignal.timeout(timeoutMs()),
      });
      r = interpretarRespostaEstorno(res.status, await res.json().catch(() => null), { parcialEnviado: 'estornoRef' in corpo });
    } catch (e) {
      r = { status: 'erro', erro: e instanceof Error ? e.message : 'Falha ao falar com o Estoque' };
    }
  }
  await salvar(admin, l, r);
  return r.status;
}

export interface ResumoEstornos { processados: number; ok: number; erro: number; manual: number; adiados: number; reenfileirados: number }

/**
 * Varredura (migration 208): enfileira o estorno que o gatilho da 199 deixou de gravar (ele engole erro para nunca derrubar o cancelamento).
 * Devolve quantas linhas criou. Erro na varredura nunca impede de processar a fila que já existe.
 */
export async function varrerEstornosFaltando(admin: SupabaseClient, soLojas: string[] | null): Promise<number> {
  let n = 0;
  for (const loja of soLojas?.length ? soLojas : [null]) {
    try {
      const { data, error } = await admin.rpc('varrer_estornos_faltando_secure', { p_store_id: loja });
      if (error) { console.error('Estorno no Estoque: erro na varredura:', error.message); continue; }
      n += Number(data) || 0;
    } catch (e) { console.error('Estorno no Estoque: erro na varredura:', e); }
  }
  return n;
}

/** Ciclo do job: linhas prontas (pendentes ou com erro e já na hora), uma por vez, na ordem em que foram canceladas. */
export async function processarEstornosPendentes(admin: SupabaseClient, soLojas: string[] | null, limite = 20): Promise<ResumoEstornos> {
  const resumo: ResumoEstornos = { processados: 0, ok: 0, erro: 0, manual: 0, adiados: 0, reenfileirados: 0 };
  resumo.reenfileirados = await varrerEstornosFaltando(admin, soLojas);
  const agora = new Date();
  let q = admin.from('integracao_estornos').select('id, store_id, order_id, item_id, tipo, tentativas, updated_at, created_at')
    .in('status', ['pending', 'erro']).lt('tentativas', MAX_TENTATIVAS_ESTORNO)
    .lte('proxima_tentativa', agora.toISOString())
    .or(`em_processamento_ate.is.null,em_processamento_ate.lt.${agora.toISOString()}`)
    .order('created_at', { ascending: true }).limit(limite);
  if (soLojas?.length) q = q.in('store_id', soLojas);
  const { data, error } = await q;
  if (error) throw new Error(`listar estornos: ${error.message}`);
  for (const l of (data ?? []) as LinhaEstorno[]) {
    // trava da linha (5 min), otimista: só pega se ninguém mexeu na linha desde a leitura
    const { data: pegou } = await admin.from('integracao_estornos').update({ em_processamento_ate: new Date(agora.getTime() + 5 * 60000).toISOString(), updated_at: new Date().toISOString() })
      .eq('id', l.id).eq('updated_at', l.updated_at!).select('id');
    if (!pegou?.length) continue;
    try {
      const r = await processarEstorno(admin, l);
      resumo.processados++;
      if (r === 'adiada') resumo.adiados++; else resumo[r]++;
    } catch (e) {
      console.error(`Estorno no Estoque: erro ao processar ${l.id}:`, e);
      await admin.from('integracao_estornos').update({ em_processamento_ate: null }).eq('id', l.id);
    }
  }
  return resumo;
}
