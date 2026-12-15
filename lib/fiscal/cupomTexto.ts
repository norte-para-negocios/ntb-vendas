// Cupom fiscal COMPLETO (DANFE NFC-e) em texto, para impressora térmica de REDE (01/12/2026, Joy Sushi Bar: a impressora
// do cupom é de rede e recebia só um resumo sem itens nem QR). Montado do nfeProc AUTORIZADO (o mesmo XML de onde sai o
// PDF), sem dependência de Node: roda no app (Windows, Android, navegador).
// O QR Code vai numa linha própria `@@QR@@<url>`: o motor de impressão (toEscPos do Windows e do Android) troca pelo
// comando nativo ESC/POS (GS ( k, modelo 2). No modo driver (sem ESC/POS) a linha vira só a URL (`semMarcadorDeQr`).

export const MARCADOR_QR = '@@QR@@';

const desescapar = (s: string) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
  .trim();
const tag = (xml: string, nome: string): string | null => {
  const m = xml.match(new RegExp(`<${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</${nome}>`));
  return m ? desescapar(m[1]) : null;
};
const bloco = (xml: string, nome: string) => xml.match(new RegExp(`<${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</${nome}>`))?.[1] ?? '';
const num = (v: string | null) => (v ? Number(v) : 0);
const brl = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qtd = (v: number) => (Number.isInteger(v) ? String(v) : v.toLocaleString('pt-BR', { maximumFractionDigits: 4 }));
const dataHora = (iso: string | null) => {
  const m = iso?.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}:${m[6]}` : '';
};
const cnpj = (v: string) => (v.length === 14 ? v.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : v);
const cpf = (v: string) => (v.length === 11 ? v.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4') : v);

const FORMAS: Record<string, string> = {
  '01': 'Dinheiro', '02': 'Cheque', '03': 'Cartão de Crédito', '04': 'Cartão de Débito', '05': 'Crédito Loja',
  '10': 'Vale Alimentação', '11': 'Vale Refeição', '12': 'Vale Presente', '13': 'Vale Combustível', '15': 'Boleto',
  '16': 'Depósito', '17': 'PIX', '18': 'Transferência', '19': 'Fidelidade', '90': 'Sem pagamento', '99': 'Outros',
};

function quebrar(texto: string, w: number): string[] {
  const out: string[] = [];
  let linha = '';
  for (const palavra of texto.split(/\s+/).filter(Boolean)) {
    if (!linha) linha = palavra;
    else if (linha.length + 1 + palavra.length <= w) linha += ` ${palavra}`;
    else { out.push(linha); linha = palavra; }
    while (linha.length > w) { out.push(linha.slice(0, w)); linha = linha.slice(w); }
  }
  if (linha) out.push(linha);
  return out.length ? out : [''];
}
const centro = (t: string, w: number) => quebrar(t, w).map((l) => ' '.repeat(Math.max(0, Math.floor((w - l.length) / 2))) + l);
const esqDir = (e: string, d: string, w: number) => {
  const espaco = w - e.length - d.length;
  return espaco >= 1 ? e + ' '.repeat(espaco) + d : [...quebrar(e, w), ' '.repeat(Math.max(0, w - d.length)) + d].join('\n');
};

/** Texto do DANFE NFC-e (modelo 65) a partir do nfeProc autorizado. `colunas`: 48 (80 mm) ou 32 (58 mm). */
export function montarCupomNfceTexto(nfeProc: string, colunas = 48): string {
  const w = colunas;
  const chave = nfeProc.match(/Id="NFe(\d{44})"/)?.[1];
  if (!chave) throw new Error('XML sem chave de acesso');
  const ide = bloco(nfeProc, 'ide');
  const emit = bloco(nfeProc, 'emit');
  const ender = bloco(emit, 'enderEmit');
  const dest = bloco(nfeProc, 'dest');
  const tot = bloco(nfeProc, 'ICMSTot');
  const supl = bloco(nfeProc, 'infNFeSupl');
  const prot = bloco(nfeProc, 'infProt');
  const dupla = '='.repeat(w);
  const simples = '-'.repeat(w);
  const L: string[] = [];

  // Emitente
  centro(tag(emit, 'xNome') || '', w).forEach((l) => L.push(l));
  L.push(...centro(`CNPJ: ${cnpj(tag(emit, 'CNPJ') || '')}  IE: ${tag(emit, 'IE') || ''}`, w));
  const endereco = [
    [tag(ender, 'xLgr'), tag(ender, 'nro')].filter(Boolean).join(', '),
    tag(ender, 'xCpl'), tag(ender, 'xBairro'),
    [tag(ender, 'xMun'), tag(ender, 'UF')].filter(Boolean).join('/'),
    tag(ender, 'CEP') ? `CEP ${tag(ender, 'CEP')}` : null,
  ].filter(Boolean).join(' - ');
  L.push(...centro(endereco, w));
  L.push(dupla);
  L.push(...centro('DANFE NFC-e - Documento Auxiliar da Nota Fiscal de Consumidor Eletrônica', w));
  L.push(dupla);
  if (tag(ide, 'tpAmb') === '2') { L.push(...centro('EMITIDA EM AMBIENTE DE HOMOLOGAÇÃO - SEM VALOR FISCAL', w)); L.push(simples); }
  if (tag(ide, 'tpEmis') && tag(ide, 'tpEmis') !== '1') { L.push(...centro('EMITIDA EM CONTINGÊNCIA', w)); L.push(simples); }

  // Itens
  L.push('CÓD   DESCRIÇÃO');
  L.push(esqDir('QTD UN x VL UNIT', 'VL TOTAL', w));
  L.push(simples);
  const itens = [...nfeProc.matchAll(/<det nItem="\d+">[\s\S]*?<prod>([\s\S]*?)<\/prod>/g)].map((m) => m[1]);
  for (const p of itens) {
    quebrar(`${tag(p, 'cProd') || ''} ${tag(p, 'xProd') || ''}`, w).forEach((l) => L.push(l));
    L.push(esqDir(`  ${qtd(num(tag(p, 'qCom')))} ${tag(p, 'uCom') || 'UN'} x ${brl(num(tag(p, 'vUnCom')))}`, brl(num(tag(p, 'vProd'))), w));
  }
  L.push(simples);

  // Totais
  const vProd = num(tag(tot, 'vProd'));
  const vDesc = num(tag(tot, 'vDesc'));
  const vAcresc = num(tag(tot, 'vOutro')) + num(tag(tot, 'vFrete')) + num(tag(tot, 'vSeg'));
  const vNF = num(tag(tot, 'vNF'));
  L.push(esqDir('QTD. TOTAL DE ITENS', String(itens.length), w));
  L.push(esqDir('VALOR TOTAL R$', brl(vProd), w));
  if (vDesc > 0) L.push(esqDir('DESCONTOS R$', brl(vDesc), w));
  if (vAcresc > 0) L.push(esqDir('ACRÉSCIMOS R$', brl(vAcresc), w));
  L.push(esqDir('VALOR A PAGAR R$', brl(vNF), w));
  L.push(esqDir('FORMA DE PAGAMENTO', 'VALOR PAGO R$', w));
  for (const m of nfeProc.matchAll(/<detPag>([\s\S]*?)<\/detPag>/g)) {
    const t = tag(m[1], 'tPag') || '99';
    L.push(esqDir((t === '99' && tag(m[1], 'xPag')) || FORMAS[t] || tag(m[1], 'xPag') || 'Outros', brl(num(tag(m[1], 'vPag'))), w));
  }
  const troco = num(tag(nfeProc, 'vTroco'));
  if (troco > 0) L.push(esqDir('TROCO R$', brl(troco), w));
  const trib = num(tag(tot, 'vTotTrib'));
  if (trib > 0) L.push(esqDir('Tributos (Lei 12.741/2012) R$', brl(trib), w));
  L.push(simples);

  // Consulta pela chave
  L.push(...centro('Consulte pela Chave de Acesso em', w));
  L.push(...centro(tag(supl, 'urlChave') || '', w));
  const grupos = chave.match(/\d{4}/g) || [];
  L.push(...centro(grupos.slice(0, 6).join(' '), w), ...centro(grupos.slice(6).join(' '), w));
  L.push(simples);

  // Consumidor
  const doc = tag(dest, 'CPF') ? `CPF ${cpf(tag(dest, 'CPF')!)}` : tag(dest, 'CNPJ') ? `CNPJ ${cnpj(tag(dest, 'CNPJ')!)}` : tag(dest, 'idEstrangeiro') ? `ID ${tag(dest, 'idEstrangeiro')}` : null;
  if (doc) {
    L.push(...centro(`CONSUMIDOR ${doc}`, w));
    if (tag(dest, 'xNome')) L.push(...centro(tag(dest, 'xNome')!, w));
  } else {
    L.push(...centro('CONSUMIDOR NÃO IDENTIFICADO', w));
  }
  L.push(simples);

  // Identificação e autorização
  L.push(...centro(`NFC-e nº ${tag(ide, 'nNF') || ''}  Série ${tag(ide, 'serie') || ''}  ${dataHora(tag(ide, 'dhEmi'))}`, w));
  if (tag(prot, 'nProt')) {
    L.push(...centro(`Protocolo de autorização: ${tag(prot, 'nProt')}`, w));
    L.push(...centro(`Data de autorização: ${dataHora(tag(prot, 'dhRecbto'))}`, w));
  }
  L.push('');
  L.push(...centro('Consulta via leitor de QR Code', w));
  const qr = tag(supl, 'qrCode');
  if (qr) L.push(`${MARCADOR_QR}${qr}`);
  L.push('');
  return L.join('\n');
}

/** Impressora sem ESC/POS (modo driver): a linha do QR vira só a URL (a pessoa digita ou consulta pela chave). */
export const semMarcadorDeQr = (texto: string, colunas = 48) =>
  texto.split('\n').map((l) => (l.startsWith(MARCADOR_QR) ? quebrar(l.slice(MARCADOR_QR.length), colunas).join('\n') : l)).join('\n');

/** Conteúdo do cupom para uma impressora de REDE: completo (do XML autorizado) ou, sem XML ou com XML inválido, o resumo. */
export function conteudoCupomDeRede(printer: { print_mode?: string | null; paper_width_mm?: number | null }, xml: string | null, resumo: string): string {
  if (!xml) return resumo;
  const colunas = printer.paper_width_mm === 58 || printer.paper_width_mm === 48 ? 32 : 48;
  try {
    const texto = montarCupomNfceTexto(xml, colunas);
    return printer.print_mode === 'raw' ? texto : semMarcadorDeQr(texto, colunas);
  } catch (e) {
    console.error('cupom completo falhou, vai o resumo:', e);
    return resumo;
  }
}
