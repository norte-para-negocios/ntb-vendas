// Payload do envio ao Omie montado a partir do nfeProc AUTORIZADO (não do contexto da emissão). Usado para notas que
// não passaram pelo envio síncrono da rota de emissão: promovidas de contingência e as recuperadas do incidente de
// out/2026. Mesmo formato do caminho online: itens do cupom sem a taxa de serviço (o caminho online nunca a mandou
// como item; vNF continua com ela), pagamentos e data/hora do próprio <dhEmi>.
import { createHash } from 'node:crypto';
import type { IncluirNfcePayload } from '@/lib/omie/nota-fiscal';
import { TPAG_VOUCHER } from '@/lib/fiscal/xml';

const tag = (xml: string, nome: string) => xml.match(new RegExp(`<${nome}>([^<]*)</${nome}>`))?.[1] ?? null;

export function payloadOmieDoNfeProc(nfeProc: string, opts: { codigoTaxa?: string | null } = {}): IncluirNfcePayload {
  const chave = nfeProc.match(/Id="NFe(\d{44})"/)?.[1];
  const prot = nfeProc.match(/<protNFe[\s\S]*?<nProt>([^<]+)<\/nProt>/)?.[1];
  const dhEmi = tag(nfeProc, 'dhEmi');
  if (!chave || !prot || !dhEmi) throw new Error('nfeProc sem chave, protocolo ou dhEmi');
  const itens = [...nfeProc.matchAll(/<det nItem="\d+">[\s\S]*?<prod>([\s\S]*?)<\/prod>/g)]
    .map((m) => ({
      cProd: tag(m[1], 'cProd') ?? '',
      xProd: tag(m[1], 'xProd') ?? '',
      ncm: tag(m[1], 'NCM') ?? '',
      cfop: tag(m[1], 'CFOP') ?? '5102',
      qCom: Number(tag(m[1], 'qCom')),
      vUnCom: Number(tag(m[1], 'vUnCom')),
      // Desconto rateado neste item (só aparece quando a nota tem desconto); sem a tag, o item sai como sempre.
      ...(Number(tag(m[1], 'vDesc')) > 0 ? { vDesc: Number(tag(m[1], 'vDesc')) } : {}),
    }))
    .filter((i) => !opts.codigoTaxa || i.cProd !== opts.codigoTaxa);
  const pagamentos = [...nfeProc.matchAll(/<detPag>([\s\S]*?)<\/detPag>/g)].map((m) => ({
    tPag: tag(m[1], 'tPag') ?? '01',
    vPag: Number(tag(m[1], 'vPag')),
  }));
  const vDescTotal = Number(nfeProc.match(/<ICMSTot>[\s\S]*?<vDesc>([^<]+)<\/vDesc>/)?.[1] ?? 0);
  return {
    chNFe: chave,
    nNF: Number(chave.slice(25, 34)),
    serie: Number(chave.slice(22, 25)),
    dEmi: dhEmi.slice(0, 10),
    hEmi: dhEmi.slice(11, 19),
    tpAmb: tag(nfeProc, 'tpAmb') === '2' ? 2 : 1,
    itens,
    pagamentos,
    nfceXml: nfeProc,
    nfceMd5: createHash('md5').update(nfeProc).digest('hex'),
    nfceProt: prot,
    vNF: Number(nfeProc.match(/<ICMSTot>[\s\S]*?<vNF>([^<]+)<\/vNF>/)?.[1]),
    ...(vDescTotal > 0 ? { vDesc: vDescTotal } : {}),
  };
}

const TPAG_DO_METODO: Record<string, string> = { CREDIT: '03', DEBIT: '04', PIX: '17', COURTESY: '90', CASH: '01', VOUCHER: TPAG_VOUCHER };

/**
 * Completa method/brand/acquirer dos pagamentos de cartão do payload (montado do nfeProc, que só tem tPag/vPag) com o que a venda
 * guardou (`orders.payment_details.methods`). Só completa se der para casar na mesma ordem dos <detPag>: mesma quantidade e mesmo
 * tPag em cada posição (cortesia e valor 0 não entram no XML, então saem da lista antes). Se não casar, devolve o payload como veio.
 */
export function completarPagamentosComVenda(
  payload: IncluirNfcePayload,
  methods: { method?: string; amount?: number; brand?: string | null; acquirer?: string | null }[] | null | undefined,
): IncluirNfcePayload {
  if (!Array.isArray(methods)) return payload;
  const reais = methods.filter((m) => m && m.method !== 'COURTESY' && Number(m.amount) > 0);
  if (reais.length !== payload.pagamentos.length) return payload;
  if (!reais.every((m, i) => TPAG_DO_METODO[m.method ?? ''] === payload.pagamentos[i].tPag)) return payload;
  return {
    ...payload,
    pagamentos: payload.pagamentos.map((p, i) => {
      const m = reais[i];
      const cartao = m.method === 'CREDIT' || m.method === 'DEBIT';
      return {
        ...p,
        ...(cartao ? { method: m.method } : {}),
        ...(cartao && m.brand ? { brand: m.brand } : {}),
        ...(cartao && m.acquirer ? { acquirer: m.acquirer } : {}),
      };
    }),
  };
}
