// rodar com: npx tsx scripts/testes/cancelamentoSubstituicao.test.ts
// Evento 110112 (cancelamento por substituição de NFC-e, NT 2018.004). Ordem e valores fixos: leiauteEventoCancSubst_v1.00.xsd.
import assert from 'node:assert/strict';
import { montarEventoCancelamento, montarEventoCancelamentoPorSubstituicao } from '../../lib/fiscal/cancelamento';
import { impedimentosDaSubstituicao, limiteSubstituicao, resumoDaNota } from '../../lib/fiscal/substituicao';

const cancelada = '29261211111111000111650020000020311175054347';
const substituta = '29261211111111000111650700000000069488439557';
const base = { chave: cancelada, chaveSubstituta: substituta, protocolo: '229000000000001', justificativa: 'NFC-e emitida em duplicidade', tpAmb: 2 as const, agora: new Date('2026-12-22T12:00:00Z') };

const { xml, id } = montarEventoCancelamentoPorSubstituicao(base);
assert.equal(id, `ID110112${cancelada}01`);
assert.match(xml, /<tpEvento>110112<\/tpEvento>/);
assert.match(xml, new RegExp(`<chNFe>${cancelada}</chNFe>`));
assert.equal(
  xml.match(/<detEvento[\s\S]*<\/detEvento>/)?.[0],
  '<detEvento versao="1.00"><descEvento>Cancelamento por substituicao</descEvento><cOrgaoAutor>29</cOrgaoAutor><tpAutor>1</tpAutor>' +
    '<verAplic>NorteVendas</verAplic><nProt>229000000000001</nProt><xJust>NFC-e emitida em duplicidade</xJust>' +
    `<chNFeRef>${substituta}</chNFeRef></detEvento>`,
);
assert.throws(() => montarEventoCancelamentoPorSubstituicao({ ...base, chaveSubstituta: cancelada }), /mesma nota/);
assert.throws(() => montarEventoCancelamentoPorSubstituicao({ ...base, chaveSubstituta: substituta.replace('11111111000111', '22222222000122') }), /mesmo CNPJ/);
assert.throws(() => montarEventoCancelamentoPorSubstituicao({ ...base, chave: cancelada.slice(0, 20) + '55' + cancelada.slice(22) }), /modelo 65/);

// O cancelamento comum (110111) continua exatamente como era.
assert.equal(
  montarEventoCancelamento({ chave: cancelada, protocolo: base.protocolo, justificativa: base.justificativa, tpAmb: 2, agora: base.agora }).xml.match(/<detEvento[\s\S]*<\/detEvento>/)?.[0],
  '<detEvento versao="1.00"><descEvento>Cancelamento</descEvento><nProt>229000000000001</nProt><xJust>NFC-e emitida em duplicidade</xJust></detEvento>',
);

const nota = (chave: string, tpEmis: number, dhEmi: string, itens: string[], vNF = '10.00') =>
  `<NFe><infNFe Id="NFe${chave}"><ide><tpEmis>${tpEmis}</tpEmis><dhEmi>${dhEmi}</dhEmi></ide>` +
  itens.map((c, i) => `<det nItem="${i + 1}"><prod><cProd>${c}</cProd><NCM>22030000</NCM><qCom>1.0000</qCom><vProd>5.00</vProd></prod></det>`).join('') +
  `<total><ICMSTot><vICMS>0.00</vICMS><vNF>${vNF}</vNF></ICMSTot></total></infNFe></NFe>`;
const a = resumoDaNota(nota(cancelada, 1, '2026-12-20T14:02:24-03:00', ['1', '2']));
const b = resumoDaNota(nota(substituta, 9, '2026-12-20T14:02:23-03:00', ['1', '2']));
assert.equal(a.chave, cancelada);
assert.deepEqual(impedimentosDaSubstituicao(a, b), []);
const trocada = resumoDaNota(nota(substituta, 9, '2026-12-20T14:02:23-03:00', ['2', '1']));
assert.match(impedimentosDaSubstituicao(a, trocada).join(), /ordem/);
const erro = (x: string) => impedimentosDaSubstituicao(a, resumoDaNota(x)).join();
assert.match(erro(nota(substituta, 1, '2026-12-20T14:02:23-03:00', ['1', '2'])), /contingência/);
assert.match(erro(nota(substituta, 9, '2026-12-20T17:02:23-03:00', ['1', '2'])), /2 horas/);
assert.match(erro(nota(substituta, 9, '2026-12-20T14:02:23-03:00', ['1', '2'], '11.00')), /valor/i);
assert.match(erro(nota(substituta, 9, '2026-12-20T14:02:23-03:00', ['1', '3'])), /itens/);
assert.equal(limiteSubstituicao('2026-12-20T14:02:25-03:00').toISOString(), '2026-12-27T17:02:25.000Z');
console.log('OK cancelamentoSubstituicao');
