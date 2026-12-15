// rodar com: npx tsx scripts/testes/notaComDesconto.test.ts
// Ticket 03 do desconto-gerente (15/12/2026): NFC-e e envio ao Omie com o desconto da conta. Sem SEFAZ, sem certificado de verdade:
// só XML montado em memória (o offline usa um certificado gerado na hora, sem valor nenhum).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import forge from 'node-forge';
import { montarXmlNota, pagamentosDoXml, ratearDescontoNosItens, type MontarXmlParams, type ItemNota } from '../../lib/fiscal/xml';
import { descontoDaNota } from '../../lib/fiscal/descontoDaNota';
import { montarPayloadIncluirNfce } from '../../lib/omie/nota-fiscal';
import { payloadOmieDoNfeProc } from '../../lib/fiscal/payloadOmieDoXml';
import { montarCupomNfceTexto } from '../../lib/fiscal/cupomTexto';
import { emitirNfceOffline, type KitContingencia } from '../../lib/fiscal/emitirOffline';
import { montarDescontoGravado } from '../../lib/descontoConta';
import { CENARIOS, normalizar } from './fixtures/cenariosXmlSemDesconto';

const soma = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;
const cent = (v: number) => Math.round(v * 100);
const valores = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}>([^<]+)</${tag}>`, 'g'))].map((m) => Number(m[1]));
const totalTag = (xml: string, tag: string) => Number(xml.match(new RegExp(`<ICMSTot>[\\s\\S]*?<${tag}>([^<]+)</${tag}>`))![1]);
const prods = (xml: string) => [...xml.matchAll(/<prod>([\s\S]*?)<\/prod>/g)].map((m) => m[1]);
const detPags = (xml: string) => [...xml.matchAll(/<detPag>([\s\S]*?)<\/detPag>/g)].map((m) => Number(m[1].match(/<vPag>([^<]+)<\/vPag>/)![1]));

// ---------------------------------------------------------------------------------------------------------------------------------
// 1. SEM desconto o XML sai IDÊNTICO ao de antes (golden gerado com o xml.ts do commit 2047187), com desconto ausente, 0 ou inválido
const golden = JSON.parse(readFileSync(new URL('./fixtures/xmlSemDesconto.golden.json', import.meta.url), 'utf8')) as Record<string, { xml: string; valorTotalComTaxa: number }>;
assert.equal(Object.keys(golden).length, Object.keys(CENARIOS).length);
for (const [nome, params] of Object.entries(CENARIOS)) {
  for (const desconto of [undefined, 0, -5, NaN]) {
    const r = montarXmlNota({ ...params, desconto });
    assert.equal(normalizar(r.xml), golden[nome].xml, `${nome}: XML sem desconto mudou (desconto=${desconto})`);
    assert.equal(r.valorTotalComTaxa, golden[nome].valorTotalComTaxa, `${nome}: vNF mudou`);
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 2. Rateio nos itens
const it = (cProd: string, qCom: number, vUnCom: number): ItemNota => ({ cProd, xProd: `P${cProd}`, ncm: '22030000', qCom, vUnCom });
assert.deepEqual(ratearDescontoNosItens([it('1', 3, 10)], 10), { total: 10, porItem: [10] });
// resto dos centavos no ÚLTIMO item: 10,00 em 3 itens iguais = 3,33 + 3,33 + 3,34
assert.deepEqual(ratearDescontoNosItens([it('1', 1, 10), it('2', 1, 10), it('3', 1, 10)], 10), { total: 10, porItem: [3.33, 3.33, 3.34] });
// item de valor 0 no fim não recebe o resto: vai para o último item com valor
assert.deepEqual(ratearDescontoNosItens([it('1', 1, 10), it('2', 1, 10), it('3', 1, 0)], 5.01), { total: 5.01, porItem: [2.5, 2.51, 0] });
// desconto maior que os produtos (o resto saiu da taxa): limita nos produtos e nunca passa do vProd de cada item
assert.deepEqual(ratearDescontoNosItens([it('1', 1, 10), it('2', 1, 5)], 99), { total: 15, porItem: [10, 5] });
// nada a ratear
assert.deepEqual(ratearDescontoNosItens([it('1', 1, 10)], 0), { total: 0, porItem: [0] });
assert.deepEqual(ratearDescontoNosItens([it('1', 1, 10)], undefined), { total: 0, porItem: [0] });
// Mil combinações aleatórias: soma dos itens = total, nenhum item passa do próprio vProd, nada negativo
let seed = 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
for (let n = 0; n < 1000; n++) {
  const itens = Array.from({ length: 1 + Math.floor(rnd() * 6) }, (_, k) => it(String(k), 1 + Math.floor(rnd() * 4), Math.round(rnd() * 9000) / 100));
  const bruto = soma(itens.map((i) => Number((i.qCom * i.vUnCom).toFixed(2))));
  const pedido = Math.round(rnd() * bruto * 100) / 100;
  const r = ratearDescontoNosItens(itens, pedido);
  assert.equal(cent(soma(r.porItem)), cent(r.total), 'soma dos itens = total');
  assert.equal(cent(r.total), Math.min(cent(pedido), cent(bruto)));
  r.porItem.forEach((d, i) => { assert.ok(d >= 0 && cent(d) <= cent(Number((itens[i].qCom * itens[i].vUnCom).toFixed(2))), 'vDesc dentro do vProd'); });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// 3. XML com desconto
const emitente = CENARIOS.umPagamento.emitente;
const base = { modelo: '65' as const, ambiente: 'producao' as const, serie: 2, numero: 1500, emitente };
const checar = (params: MontarXmlParams, esperado: { vProd: number; vDesc: number; vOutro: number; vNF: number; itensVDesc: number[] }) => {
  const r = montarXmlNota(params);
  const xml = r.xml;
  assert.equal(totalTag(xml, 'vProd'), esperado.vProd, 'ICMSTot/vProd');
  assert.equal(totalTag(xml, 'vDesc'), esperado.vDesc, 'ICMSTot/vDesc');
  assert.equal(totalTag(xml, 'vOutro'), esperado.vOutro, 'ICMSTot/vOutro');
  assert.equal(totalTag(xml, 'vNF'), esperado.vNF, 'ICMSTot/vNF');
  assert.equal(r.valorTotalComTaxa, esperado.vNF);
  // vNF = produtos - desconto + outros (a mesma conta da SEFAZ, em centavos)
  assert.equal(cent(esperado.vProd) - cent(esperado.vDesc) + cent(esperado.vOutro), cent(esperado.vNF));
  // detPag soma o vNF
  assert.equal(cent(soma(detPags(xml))), cent(esperado.vNF), 'detPag soma o vNF');
  // vDesc de cada <det> (na ordem do schema: depois de vUnTrib e antes de vOutro/indTot) e soma = ICMSTot/vDesc
  const dets = prods(xml).slice(0, esperado.itensVDesc.length);
  assert.deepEqual(dets.map((p) => Number(p.match(/<vDesc>([^<]+)<\/vDesc>/)?.[1] ?? 0)), esperado.itensVDesc);
  assert.equal(cent(soma(prods(xml).map((p) => Number(p.match(/<vDesc>([^<]+)<\/vDesc>/)?.[1] ?? 0)))), cent(esperado.vDesc), 'soma dos det/vDesc = ICMSTot/vDesc');
  for (const p of prods(xml)) {
    if (p.includes('<vDesc>')) assert.match(p, /<vUnTrib>[^<]+<\/vUnTrib><vDesc>[^<]+<\/vDesc>(<vOutro>[^<]+<\/vOutro>)?<indTot>1<\/indTot>/, 'ordem do schema: vUnTrib, vDesc, vOutro, indTot');
  }
  return xml;
};

// 3a. R$ no total, 1 item: 2 x 20 = 40, desconto 5 -> paga 35
checar({ ...base, itens: [it('1', 2, 20)], pagamentos: [{ method: 'PIX', amount: 35 }], desconto: 5 }, { vProd: 40, vDesc: 5, vOutro: 0, vNF: 35, itensVDesc: [5] });

// 3b. Vários itens, resto no último: 3 x 10 = 30, desconto 10 -> 20
checar({ ...base, itens: [it('1', 1, 10), it('2', 1, 10), it('3', 1, 10)], pagamentos: [{ method: 'CASH', amount: 20 }], desconto: 10 },
  { vProd: 30, vDesc: 10, vOutro: 0, vNF: 20, itensVDesc: [3.33, 3.33, 3.34] });

// 3c. Percentual sobre o total a receber COM taxa (como a tela calcula): produtos 100 + taxa 10 = 110; 10% = 11 -> paga 99.
//     A taxa continua inteira em vOutro (rateada nos itens) e o desconto sai só nos produtos.
const dPercent = montarDescontoGravado({ bruto: 110, tipo: 'PERCENT', valor: 10, motivo: 'CLIENTE', liberacao: { autorizado_por: 'Ana', autorizacao_id: null } });
assert.equal(dPercent.total_desconto, 11);
checar({ ...base, itens: [it('1', 1, 60), it('2', 2, 20)], pagamentos: [{ method: 'CREDIT', amount: 99, brand: 'visa' }], desconto: dPercent.total_desconto },
  { vProd: 100, vDesc: 11, vOutro: 10, vNF: 99, itensVDesc: [6.6, 4.4] });

// 3d. Taxa de serviço como item próprio + desconto: produtos 100, taxa 10, desconto 11 -> 99; o item da taxa não leva vDesc
const xmlTaxaItem = checar({ ...base, itens: [it('1', 1, 60), it('2', 2, 20)], pagamentos: [{ method: 'PIX', amount: 99 }], desconto: 11, taxaServico: { cProd: '90875', xProd: 'Taxa', ncm: '00000000' } },
  { vProd: 110, vDesc: 11, vOutro: 0, vNF: 99, itensVDesc: [6.6, 4.4] });
assert.equal(prods(xmlTaxaItem).length, 3);
assert.ok(!prods(xmlTaxaItem)[2].includes('<vDesc>'));

// 3e. Voucher + dinheiro com desconto (as formas somam o líquido): 40 - 10 = 30 = 12 voucher + 18 dinheiro
const xmlVoucher = checar({ ...base, itens: [it('1', 2, 20)], pagamentos: [{ method: 'VOUCHER', amount: 12 }, { method: 'CASH', amount: 18 }], desconto: 10 },
  { vProd: 40, vDesc: 10, vOutro: 0, vNF: 30, itensVDesc: [10] });
assert.ok(xmlVoucher.includes('<tPag>99</tPag><xPag>Voucher</xPag><vPag>12.00</vPag>'));

// 3f. Cortesia parcial + desconto: a cortesia não vira detPag; o último pagamento real fecha o vNF (mesma regra de sempre)
checar({ ...base, itens: [it('1', 2, 20), it('2', 1, 10)], pagamentos: [{ method: 'COURTESY', amount: 10 }, { method: 'CASH', amount: 30 }], desconto: 10 },
  { vProd: 50, vDesc: 10, vOutro: 0, vNF: 40, itensVDesc: [8, 2] });

// 3g. Desconto de 99% que deixa centavos: 1 x 100, desconto 99,99 -> paga 0,01. Nota normal, vNF 0,01
const x99 = checar({ ...base, itens: [it('1', 1, 100)], pagamentos: [{ method: 'CASH', amount: 0.01 }], desconto: 99.99 },
  { vProd: 100, vDesc: 99.99, vOutro: 0, vNF: 0.01, itensVDesc: [99.99] });
assert.ok(x99.includes('<vPag>0.01</vPag>'));

// 3h. Desconto maior que os produtos (conta com taxa grande): produtos 20 + taxa 80 = 100, desconto 99 -> paga 1.
//     O desconto da nota fica nos produtos (20) e o resto sai da taxa (vOutro 80 -> 1... ). vNF = 1.
checar({ ...base, itens: [it('1', 1, 20)], pagamentos: [{ method: 'PIX', amount: 1 }], desconto: 99 },
  { vProd: 20, vDesc: 20, vOutro: 1, vNF: 1, itensVDesc: [20] });

// 3i. Sem pagamentos detalhados (fallback "Dinheiro"): a forma sai com o valor líquido, não com o bruto
const xmlFallback = montarXmlNota({ ...base, itens: [it('1', 2, 20)], desconto: 5 }).xml;
assert.equal(cent(soma(detPags(xmlFallback))), cent(totalTag(xmlFallback, 'vNF')));
assert.equal(totalTag(xmlFallback, 'vNF'), 35);

// 3j. Contingência (tpEmis 9) e homologação seguem o mesmo cálculo
checar({ ...base, tpEmis: 9, ambiente: 'homologacao', itens: [it('1', 2, 20)], pagamentos: [{ method: 'PIX', amount: 35 }], desconto: 5 }, { vProd: 40, vDesc: 5, vOutro: 0, vNF: 35, itensVDesc: [5] });

// 3k. Centavos quebrados: 3 x 7,33 + 12,50 = 34,49, desconto 3,45 (10%) -> 31,04. Soma dos itens bate.
checar({ ...base, itens: [it('1', 3, 7.33), it('2', 1, 12.5)], pagamentos: [{ method: 'DEBIT', amount: 31.04, brand: 'elo' }], desconto: 3.45 },
  { vProd: 34.49, vDesc: 3.45, vOutro: 0, vNF: 31.04, itensVDesc: [2.19, 1.26] });

// pagamentosDoXml: mesma lista que o Omie recebe
assert.deepEqual(pagamentosDoXml([{ method: 'PIX', amount: 35 }], 40, 5).lista, [{ method: 'PIX', amount: 35 }]);
assert.equal(pagamentosDoXml([{ method: 'PIX', amount: 35 }], 40).lista[0].amount, 40); // sem o 3º argumento: comportamento de sempre

// ---------------------------------------------------------------------------------------------------------------------------------
// 4. Qual desconto a nota leva (várias comandas numa conta, nota por pessoa, pedido antigo)
const pd = { total: 90, methods: [{ method: 'PIX', amount: 90 }], discount: { total_desconto: 10, total_bruto: 100 } };
assert.equal(descontoDaNota({ paymentDetails: pd, valorItensDaNota: 100, valorItensDaVenda: 100 }), 10, 'nota da conta inteira');
assert.equal(descontoDaNota({ paymentDetails: pd, valorItensDaNota: 100 }), 10, 'sem o total da venda: desconto inteiro');
assert.equal(descontoDaNota({ paymentDetails: pd, valorItensDaNota: 25, valorItensDaVenda: 100 }), 2.5, 'nota por pessoa: parte proporcional');
assert.equal(descontoDaNota({ paymentDetails: pd, valorItensDaNota: 0, valorItensDaVenda: 100 }), 0);
assert.equal(descontoDaNota({ paymentDetails: { total: 50, methods: [] }, valorItensDaNota: 50, valorItensDaVenda: 50 }), 0, 'pedido antigo, sem desconto');
assert.equal(descontoDaNota({ paymentDetails: null, valorItensDaNota: 50 }), 0);
assert.equal(descontoDaNota({ paymentDetails: { discount: { total_desconto: 0 } }, valorItensDaNota: 50 }), 0);
// várias comandas: o mesmo payment_details nas duas e a nota junta os itens das duas -> desconto inteiro, uma vez só
assert.equal(descontoDaNota({ paymentDetails: pd, valorItensDaNota: 60 + 40, valorItensDaVenda: 60 + 40 }), 10);

// ---------------------------------------------------------------------------------------------------------------------------------
// 5. Omie: mesma lista de pagamentos e o desconto rateado igual ao do XML
const itensOmie = [it('1', 1, 60), it('2', 2, 20)];
const pagOmie = [{ method: 'CREDIT', amount: 50, brand: 'visa' }, { method: 'PIX', amount: 49 }];
const params5: MontarXmlParams = { ...base, itens: itensOmie, pagamentos: pagOmie, desconto: 11 };
const m5 = montarXmlNota(params5);
const payload = montarPayloadIncluirNfce({
  chave: m5.chave, numero: 1500, serie: 2, dataEmissao: new Date('2026-12-15T20:00:00-03:00'), ambiente: 'producao',
  itens: itensOmie, pagamentos: pagOmie, nfeProcXml: '<x/>', nfceMd5: 'md5', protocolo: 'prot', valorTotal: m5.valorTotalComTaxa, desconto: 11,
});
assert.equal(payload.vNF, 99);
assert.equal(payload.vDesc, 11);
assert.deepEqual(payload.itens.map((i) => i.vDesc), valores(m5.xml, 'vDesc').slice(0, 2), 'vDesc dos itens do Omie = o do XML');
assert.deepEqual(payload.pagamentos.map((p) => p.vPag), detPags(m5.xml), 'pagamentos do Omie = detPag do XML');
assert.equal(soma(payload.pagamentos.map((p) => p.vPag)), 99);
// sem desconto: payload sem campo novo (igual ao de antes)
const semDesc = montarPayloadIncluirNfce({ chave: m5.chave, numero: 1, serie: 2, dataEmissao: new Date(), ambiente: 'producao', itens: itensOmie, pagamentos: [{ method: 'PIX', amount: 100 }], nfeProcXml: '<x/>', nfceMd5: 'm', protocolo: 'p', valorTotal: 100 });
assert.equal('vDesc' in semDesc, false);
assert.ok(semDesc.itens.every((i) => !('vDesc' in i)));

// Payload montado do nfeProc autorizado (notas promovidas de contingência / reenvio): lê vDesc dos itens e do total
const nfeProc = `<nfeProc>${m5.xml}<protNFe versao="4.00"><infProt><nProt>135260000000001</nProt></infProt></protNFe></nfeProc>`;
const doProc = payloadOmieDoNfeProc(nfeProc);
assert.equal(doProc.vNF, 99);
assert.equal(doProc.vDesc, 11);
assert.deepEqual(doProc.itens.map((i) => i.vDesc), payload.itens.map((i) => i.vDesc));
assert.deepEqual(doProc.pagamentos.map((p) => p.vPag), [50, 49]);
const semDescProc = payloadOmieDoNfeProc(`<nfeProc>${montarXmlNota({ ...base, itens: itensOmie, pagamentos: [{ method: 'PIX', amount: 100 }] }).xml}<protNFe><infProt><nProt>1</nProt></infProt></protNFe></nfeProc>`);
assert.equal('vDesc' in semDescProc, false);

// ---------------------------------------------------------------------------------------------------------------------------------
// 6. Cupom impresso (DANFE em texto): mostra DESCONTOS e o valor a pagar líquido; sem desconto, sem a linha
const cupom = montarCupomNfceTexto(nfeProc, 48);
assert.match(cupom, /VALOR TOTAL R\$\s+100,00/);
assert.match(cupom, /DESCONTOS R\$\s+11,00/);
assert.match(cupom, /VALOR A PAGAR R\$\s+99,00/);
assert.doesNotMatch(montarCupomNfceTexto(semDescProc.nfceXml, 48), /DESCONTOS/);

// ---------------------------------------------------------------------------------------------------------------------------------
// 7. Nota sem internet (no computador da loja): leva o mesmo desconto
const chaves = forge.pki.rsa.generateKeyPair(1024);
const cert = forge.pki.createCertificate();
cert.publicKey = chaves.publicKey; cert.serialNumber = '01';
cert.validity.notBefore = new Date(); cert.validity.notAfter = new Date(Date.now() + 86400000);
cert.setSubject([{ name: 'commonName', value: 'TESTE:12345678000195' }]); cert.setIssuer(cert.subject.attributes);
cert.sign(chaves.privateKey, forge.md.sha256.create());
const kit: KitContingencia = {
  versao: 1, storeId: 's', deviceId: 'd', nomeLoja: 'Loja Teste', cnpjLoja: '12345678000195', endereco: '',
  config: { ambiente: 'homologacao', inscricao_estadual: '123', razao_social: 'TESTE LTDA', endereco_logradouro: 'Rua A', endereco_numero: '1', endereco_bairro: 'Centro', endereco_cidade: 'Mata de Sao Joao', endereco_uf: 'BA', endereco_cep: '48280000', cst_csosn_padrao: '102', cst_pis_padrao: '07', cst_cofins_padrao: '07', cnpj_autorizado: null, telefone: null },
  produtoTaxa: null, csc: 'CSCTESTE', idCsc: '000001', certPem: forge.pki.certificateToPem(cert), keyPem: forge.pki.privateKeyToPem(chaves.privateKey), serie: 70, ultimoNumero: 0, geradoEm: new Date().toISOString(),
};
const itemOff = { quantity: 2, price_at_time: 34.9, product: { id: 'p', name: 'Batata Frita', ncm: '2004.10.00', omie_codigo: '90020' } }; // 69,80
const offSem = emitirNfceOffline(kit, { itens: [itemOff], pagamentos: [{ method: 'CASH', amount: 69.8 }] }, 7);
assert.equal(offSem.valorTotal, 69.8);
assert.ok(!offSem.xml.includes('<vDesc>6.98') && totalTag(offSem.xml, 'vDesc') === 0);
const offCom = emitirNfceOffline(kit, { itens: [itemOff], pagamentos: [{ method: 'CASH', amount: 62.82 }], desconto: 6.98 }, 8);
assert.equal(offCom.valorTotal, 62.82);
assert.equal(totalTag(offCom.xml, 'vDesc'), 6.98);
assert.equal(totalTag(offCom.xml, 'vNF'), 62.82);
assert.equal(valores(offCom.xml, 'vPag')[0], 62.82);
assert.match(offCom.qrCode, /\|62\.82\|/, 'QR com o valor cobrado');

console.log('notaComDesconto: ok');
