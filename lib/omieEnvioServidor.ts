import { mensagemBloqueioOmie, sefazSimulada } from '@/lib/bloqueioAmbiente';
// lib/omieEnvioServidor.ts — envio da NFC-e autorizada ao Omie e registro do resultado na nota (migration 157).
// Servidor apenas (service role). Regras de interpretação em lib/omieEnvio.ts (testadas).
import type { SupabaseClient } from '@supabase/supabase-js';
import { ehOmie } from '@/lib/modoEstoque';
import { incluirNfceDireto, type IncluirNfcePayload } from '@/lib/omie/nota-fiscal';
import { interpretarEnvioNfceEstoque, interpretarErroEnvioNfce, ENVIO_OMIE_OK, type ResultadoEnvioOmie } from '@/lib/omieEnvio';

/** Grava o resultado do envio ao Omie na nota. Nunca muda o status fiscal da nota. */
export async function registrarEnvioOmie(admin: SupabaseClient, notaId: string | null, r: ResultadoEnvioOmie) {
  if (!notaId) { console.error('Envio da NFC-e ao Omie: nota sem id para registrar o resultado:', r); return; }
  const { error } = await admin.from('fiscal_notas').update({ omie_status: r.status, omie_erro: r.erro ?? null, omie_em: new Date().toISOString() }).eq('id', notaId);
  if (error) console.error('Envio da NFC-e ao Omie: falha ao gravar o resultado na nota:', error.message);
}

/**
 * Caminho A: loja com NTB Estoque ativo (rota /api/integracao/nota-fiscal dele, que responde 200 até quando falha: o corpo
 * é que manda). Caminho B: loja só com chave Omie direta. Nem A nem B: loja sem Omie, nada a registrar.
 * O resultado (ok / na fila do Estoque / erro) é gravado na nota; nunca lança.
 */
export async function enviarNfceAutorizadaAoOmie(admin: SupabaseClient, storeId: string, notaId: string | null, payload: IncluirNfcePayload): Promise<ResultadoEnvioOmie | null> {
  // Cópia local (NTB_OMIE_BLOQUEADO=1): nem o Estoque nem o Omie direto são chamados; o motivo fica na nota. Em produção: null.
  // Com o simulador de SEFAZ ligado (ticket 21) a nota segue ao ERP LOCAL (a guarda de saída só deixa passar 127.0.0.1:3107);
  // o Omie direto continua barrado por omieRequest. Sem o simulador: bloqueio de sempre.
  const bloqueio = sefazSimulada(process.env) ? null : mensagemBloqueioOmie(process.env, 'o envio da NFC-e');
  if (bloqueio) {
    const r: ResultadoEnvioOmie = { status: 'erro', erro: bloqueio };
    await registrarEnvioOmie(admin, notaId, r).catch(() => {});
    return r;
  }
  try {
    // Modo de estoque (migration 168): o envio ao Omie só existe para loja 'omie'. Estoque próprio e sem estoque nunca falam com o Omie.
    const { data: lojaModo } = await admin.from('stores').select('stock_mode').eq('id', storeId).maybeSingle();
    if (!ehOmie(lojaModo?.stock_mode)) return null;

    const { data: ntbEstoqueSecret } = await admin
      .from('store_ntb_estoque_secrets')
      .select('ntb_estoque_url, ntb_estoque_api_key, ativo')
      .eq('store_id', storeId)
      .maybeSingle();

    if (ntbEstoqueSecret?.ativo) {
      const res = await fetch(`${ntbEstoqueSecret.ntb_estoque_url.replace(/\/$/, '')}/api/integracao/nota-fiscal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ntbEstoqueSecret.ntb_estoque_api_key}` },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(60000),
      });
      const json = await res.json().catch(() => null);
      const r = interpretarEnvioNfceEstoque(res.status, json);
      await registrarEnvioOmie(admin, notaId, r);
      return r;
    }

    const { data: omieSecret } = await admin
      .from('store_omie_secrets')
      .select('omie_app_key, omie_app_secret')
      .eq('store_id', storeId)
      .maybeSingle();
    if (omieSecret) {
      await incluirNfceDireto({ appKey: omieSecret.omie_app_key, appSecret: omieSecret.omie_app_secret }, payload);
      await registrarEnvioOmie(admin, notaId, ENVIO_OMIE_OK);
      return ENVIO_OMIE_OK;
    }
    return null;
  } catch (e) {
    console.error('Envio de NFC-e pra Omie falhou (nota já autorizada, sem impacto no status):', e);
    const r = interpretarErroEnvioNfce(e);
    await registrarEnvioOmie(admin, notaId, r).catch(() => {});
    return r;
  }
}
