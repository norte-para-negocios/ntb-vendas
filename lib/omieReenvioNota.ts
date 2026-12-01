// lib/omieReenvioNota.ts — F-12 (ticket 35): NFC-e autorizada cujo envio ao Omie ficou "vazio" (omie_status nulo) é reenviada pelo job do servidor.
// O envio da emissão roda depois da resposta (`after()` em app/api/fiscal/emitir) e some se o servidor reinicia no meio; antes nada repetia e a nota
// ficava fora do Omie para sempre (Sertão, 13/11: R$ 142,78 de diferença no mês). Qualquer resultado gravado (ok, na_fila, ignorada, erro) NÃO repete:
// na_fila é do Estoque (ele reenvia sozinho) e erro é do gerente. O Omie recusa a mesma chave duas vezes ("já importada" vira ok no ERP), então repetir é seguro.
import type { SupabaseClient } from '@supabase/supabase-js';
import { payloadOmieDoNfeProc } from '@/lib/fiscal/payloadOmieDoXml';
import { enviarNfceAutorizadaAoOmie, registrarEnvioOmie } from '@/lib/omieEnvioServidor';
import { interpretarErroEnvioNfce } from '@/lib/omieEnvio';

export interface NotaParaReenvio { modelo: string | null; status: string | null; omie_status: string | null; xml_path: string | null; created_at: string }

export const CARENCIA_MIN_REENVIO_OMIE = 10;
export const JANELA_HORAS_REENVIO_OMIE = 72;

/** NFC-e autorizada, com o XML guardado, sem resultado de envio ao Omie, já fora da carência (o envio da emissão pode ainda estar em andamento) e dentro da janela. */
export function notaPrecisaReenvioOmie(n: NotaParaReenvio, agoraMs: number, opts: { carenciaMin?: number; horas?: number } = {}): boolean {
  if (n.modelo !== '65' || n.status !== 'autorizada' || !n.xml_path) return false;
  if (n.omie_status) return false;
  const idade = agoraMs - Date.parse(n.created_at);
  if (!Number.isFinite(idade)) return false;
  return idade >= (opts.carenciaMin ?? CARENCIA_MIN_REENVIO_OMIE) * 60_000 && idade <= (opts.horas ?? JANELA_HORAS_REENVIO_OMIE) * 3600_000;
}

/**
 * Reenvia as notas que precisam (no máximo `limite` por ciclo). Só loja de estoque 'omie' e ativa (`soLoja` restringe a uma, para testes).
 * Resultado gravado na própria nota por `enviarNfceAutorizadaAoOmie`; falha antes de enviar (XML sumiu) vira 'erro' com o motivo, para não repetir sem fim.
 * Cópia local: o bloqueio do Omie grava o motivo na nota e nada sai (ver omieEnvioServidor).
 */
export async function reenviarNotasSemEnvioOmie(admin: SupabaseClient, opts: { soLoja?: string | null; limite?: number; horas?: number } = {}): Promise<number> {
  const horas = opts.horas ?? (Number(process.env.NOTA_OMIE_REENVIO_HORAS) || JANELA_HORAS_REENVIO_OMIE);
  let lojas = admin.from('stores').select('id').eq('stock_mode', 'omie').eq('is_active', true);
  if (opts.soLoja) lojas = lojas.eq('id', opts.soLoja);
  const { data: omie } = await lojas;
  const ids = ((omie ?? []) as { id: string }[]).map((l) => l.id);
  if (!ids.length) return 0;
  const desde = new Date(Date.now() - horas * 3600_000).toISOString();
  const ate = new Date(Date.now() - CARENCIA_MIN_REENVIO_OMIE * 60_000).toISOString();
  const { data: notas } = await admin.from('fiscal_notas').select('id, store_id, modelo, status, omie_status, xml_path, created_at')
    .in('store_id', ids).eq('modelo', '65').eq('status', 'autorizada').is('omie_status', null).not('xml_path', 'is', null)
    .gte('created_at', desde).lte('created_at', ate).order('created_at').limit(opts.limite ?? 5);
  let n = 0;
  for (const nota of (notas ?? []) as (NotaParaReenvio & { id: string; store_id: string })[]) {
    if (!notaPrecisaReenvioOmie(nota, Date.now(), { horas })) continue;
    if (await reenviarUmaNota(admin, nota)) n++;
  }
  return n;
}

export interface DepsReenvio {
  baixarXml: (admin: SupabaseClient, caminho: string) => Promise<string>;
  enviar: typeof enviarNfceAutorizadaAoOmie;
}
const depsPadrao: DepsReenvio = {
  baixarXml: async (admin, caminho) => {
    const { data: arq, error } = await admin.storage.from('fiscal-documentos').download(caminho);
    if (error || !arq) throw new Error(`XML da nota não encontrado para reenviar ao Omie${error?.message ? `: ${error.message}` : ''}`);
    return arq.text();
  },
  enviar: enviarNfceAutorizadaAoOmie,
};

/** Reenvia UMA nota (o XML guardado vira o envio). Devolve true se o envio foi tentado e o resultado ficou gravado na nota. Nunca lança. */
export async function reenviarUmaNota(admin: SupabaseClient, nota: { id: string; store_id: string; xml_path: string | null }, deps: DepsReenvio = depsPadrao): Promise<boolean> {
  try {
    const xml = await deps.baixarXml(admin, nota.xml_path as string);
    const { data: taxa } = await admin.from('products').select('omie_codigo').eq('store_id', nota.store_id).eq('fee_type', 'percent').not('omie_codigo', 'is', null).limit(1).maybeSingle();
    const payload = payloadOmieDoNfeProc(xml, { codigoTaxa: taxa?.omie_codigo });
    const r = await deps.enviar(admin, nota.store_id, nota.id, payload);
    if (r) return true;
    // loja de Omie sem nenhuma integração configurada: não há para onde enviar; marca para a nota não ocupar a fila do ciclo para sempre
    await registrarEnvioOmie(admin, nota.id, { status: 'ignorada', erro: 'Loja sem integração com o Omie configurada: nada a reenviar' });
    return false;
  } catch (e) {
    console.error(`Envio da NFC-e ao Omie (reenvio): falha na nota ${nota.id}:`, e);
    await registrarEnvioOmie(admin, nota.id, interpretarErroEnvioNfce(e)).catch(() => {});
    return false;
  }
}
