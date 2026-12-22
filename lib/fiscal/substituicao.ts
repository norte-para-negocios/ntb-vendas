// Conferência das duas NFC-e antes do cancelamento por substituição (evento 110112): repete aqui, sem rede, o que a
// SEFAZ exige (rejeições 910 a 920 da NT 2018.004), para barrar antes de enviar.
export interface ResumoNota {
  chave: string | null; tpEmis: string | null; dhEmi: string | null; vNF: string | null; vICMS: string | null; destinatario: string | null; itens: string[];
}

export function resumoDaNota(xml: string): ResumoNota {
  const tag = (t: string, de = xml) => de.match(new RegExp(`<${t}>([^<]*)</${t}>`))?.[1] ?? null;
  const total = xml.match(/<ICMSTot>[\s\S]*?<\/ICMSTot>/)?.[0] ?? '';
  const dest = xml.match(/<dest>[\s\S]*?<\/dest>/)?.[0] ?? '';
  return {
    chave: xml.match(/Id="NFe(\d{44})"/)?.[1] ?? null,
    tpEmis: tag('tpEmis'),
    dhEmi: tag('dhEmi'),
    vNF: tag('vNF', total),
    vICMS: tag('vICMS', total),
    destinatario: tag('CNPJ', dest) ?? tag('CPF', dest),
    itens: (xml.match(/<det [\s\S]*?<\/det>/g) ?? []).map((d) => ['cProd', 'NCM', 'qCom', 'vProd'].map((t) => tag(t, d)).join('|')),
  };
}

const DUAS_HORAS_MS = 2 * 60 * 60 * 1000;

export function impedimentosDaSubstituicao(cancelada: ResumoNota, substituta: ResumoNota): string[] {
  const bloqueios: string[] = [];
  if (cancelada.tpEmis !== '1') bloqueios.push('a nota a cancelar não é de emissão normal');
  if (substituta.tpEmis !== '9') bloqueios.push('a nota substituta não é de contingência');
  const dif = Math.abs(new Date(cancelada.dhEmi ?? '').getTime() - new Date(substituta.dhEmi ?? '').getTime());
  if (!(dif <= DUAS_HORAS_MS)) bloqueios.push('mais de 2 horas entre as emissões');
  if (cancelada.vNF === null || cancelada.vNF !== substituta.vNF) bloqueios.push('valor total diferente');
  if (cancelada.vICMS !== substituta.vICMS) bloqueios.push('valor do ICMS diferente');
  if (cancelada.destinatario !== substituta.destinatario) bloqueios.push('destinatário diferente');
  if ([...cancelada.itens].sort().join('\n') !== [...substituta.itens].sort().join('\n')) bloqueios.push('itens diferentes');
  else if (cancelada.itens.join('\n') !== substituta.itens.join('\n')) bloqueios.push('mesmos itens em ordem diferente'); // 919, confirmado em homologação na SVRS em 21/12/2026
  return bloqueios;
}

// Prazo nacional: 168 horas da autorização. A UF pode reduzir; confirmar com a contabilidade.
export function limiteSubstituicao(autorizadaEm: string): Date {
  return new Date(new Date(autorizadaEm).getTime() + 168 * 60 * 60 * 1000);
}
