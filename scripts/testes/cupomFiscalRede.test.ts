// rodar com: npx tsx scripts/testes/cupomFiscalRede.test.ts
// 01/12/2026 (Joy Sushi Bar): cupom fiscal COMPLETO na impressora de REDE (DANFE NFC-e do XML autorizado) com QR nativo
// ESC/POS (GS ( k). Windows e Android geram os mesmos bytes; texto sem QR continua byte a byte igual.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { MARCADOR_QR, conteudoCupomDeRede, montarCupomNfceTexto, semMarcadorDeQr } from '../../lib/fiscal/cupomTexto';
import { qrEscPos, toEscPos } from '../../lib/impressaoDireta/escpos';

const require = createRequire(import.meta.url);
const pe = require('../../desktop/electron/print-engine.js');

const CH = '29261212345678000199650010000000421234567890';
const QR = 'http://nfe.sefaz.ba.gov.br/servicos/nfce/qrcode.aspx?p=' + CH + '|2|1|1|ABCDEF0123456789ABCDEF0123456789ABCDEF01';
const xml = (o: { tpAmb?: string; dest?: string; desc?: string; troco?: string } = {}) =>
  `<nfeProc versao="4.00" xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe Id="NFe${CH}" versao="4.00">` +
  `<ide><cUF>29</cUF><serie>1</serie><nNF>42</nNF><dhEmi>2026-12-01T20:15:07-03:00</dhEmi><tpEmis>1</tpEmis><tpAmb>${o.tpAmb ?? '1'}</tpAmb></ide>` +
  `<emit><CNPJ>12345678000199</CNPJ><xNome>JOY SUSHI BAR LTDA</xNome><enderEmit><xLgr>RUA DAS FLORES</xLgr><nro>100</nro><xBairro>CENTRO</xBairro><xMun>SALVADOR</xMun><UF>BA</UF><CEP>40000000</CEP></enderEmit><IE>123456789</IE></emit>` +
  (o.dest ?? '') +
  `<det nItem="1"><prod><cProd>101</cProd><xProd>Temaki Salmão &amp; Cream Cheese</xProd><qCom>2.0000</qCom><uCom>UN</uCom><vUnCom>32.50</vUnCom><vProd>65.00</vProd></prod></det>` +
  `<det nItem="2"><prod><cProd>202</cProd><xProd>Água sem gás</xProd><qCom>1.0000</qCom><uCom>UN</uCom><vUnCom>6.00</vUnCom><vProd>6.00</vProd></prod></det>` +
  `<total><ICMSTot><vProd>71.00</vProd><vFrete>0.00</vFrete><vSeg>0.00</vSeg><vDesc>${o.desc ?? '0.00'}</vDesc><vOutro>7.10</vOutro><vNF>${(78.1 - Number(o.desc ?? 0)).toFixed(2)}</vNF><vTotTrib>9.87</vTotTrib></ICMSTot></total>` +
  `<pag><detPag><tPag>01</tPag><vPag>50.00</vPag></detPag><detPag><tPag>17</tPag><vPag>40.00</vPag></detPag>${o.troco ?? '<vTroco>11.90</vTroco>'}</pag>` +
  `</infNFe><infNFeSupl><qrCode><![CDATA[${QR}]]></qrCode><urlChave>http://www.sefaz.ba.gov.br/nfce/consulta</urlChave></infNFeSupl></NFe>` +
  `<protNFe versao="4.00"><infProt><tpAmb>1</tpAmb><chNFe>${CH}</chNFe><dhRecbto>2026-12-01T20:15:09-03:00</dhRecbto><nProt>129260000123456</nProt><cStat>100</cStat></infProt></protNFe></nfeProc>`;

// --- conteúdo do DANFE (tudo o que foi pedido)
for (const colunas of [48, 32]) {
  const t = montarCupomNfceTexto(xml(), colunas);
  const linhas = t.split('\n');
  for (const l of linhas) if (!l.startsWith(MARCADOR_QR)) assert.ok(l.length <= colunas, `${colunas} col: linha longa "${l}"`);
  for (const esperado of ['JOY SUSHI BAR LTDA', '12.345.678/0001-99', '123456789', 'RUA DAS FLORES', 'SALVADOR/BA',
    '101 Temaki Salmão & Cream Cheese', '2 UN x 32,50', '65,00', '202 Água sem gás',
    'QTD. TOTAL DE ITENS', 'VALOR TOTAL R$', '71,00', 'ACRÉSCIMOS R$', '7,10', 'VALOR A PAGAR R$', '78,10',
    'Dinheiro', '50,00', 'PIX', '40,00', 'TROCO R$', '11,90', 'Consulte pela Chave de Acesso em',
    'http://www.sefaz.ba.gov.br/nfce/consulta', '2926 1212 3456 7800 0199 6500', '1000 0000 4212 3456 7890',
    'CONSUMIDOR NÃO IDENTIFICADO', 'NFC-e nº 42', 'Série 1', '01/12/2026 20:15:07', '129260000123456', '01/12/2026 20:15:09',
    'Tributos (Lei 12.741/2012) R$', '9,87']) {
    assert.ok(t.replace(/\s+/g, '').includes(esperado.replace(/\s+/g, '')), `${colunas} col: falta "${esperado}"`);
  }
  assert.equal(linhas.filter((l) => l === `${MARCADOR_QR}${QR}`).length, 1, 'uma linha de QR com a URL do infNFeSupl');
  assert.ok(!/HOMOLOGA/.test(t));
}
{
  const t = montarCupomNfceTexto(xml({ tpAmb: '2', desc: '5.00', troco: '', dest: '<dest><CPF>12345678909</CPF><xNome>Maria</xNome></dest>' }));
  assert.match(t.replace(/\s+/g, ' '), /HOMOLOGAÇÃO - SEM VALOR FISCAL/);
  assert.match(t, /DESCONTOS R\$ +5,00/);
  assert.match(t, /CONSUMIDOR CPF 123\.456\.789-09/);
  assert.ok(!/TROCO/.test(t) && !/NÃO IDENTIFICADO/.test(t));
}
assert.throws(() => montarCupomNfceTexto('<html>erro</html>'));

// --- QR nativo: comandos GS ( k modelo 2, iguais no Windows e no Android
{
  const bytes = qrEscPos(QR, 80);
  const n = QR.length + 3;
  assert.deepEqual(bytes.slice(0, 3), [0x1B, 0x61, 0x01], 'centraliza');
  assert.deepEqual(bytes.slice(3, 12), [0x1D, 0x28, 0x6B, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00], 'modelo 2');
  assert.deepEqual(bytes.slice(12, 20), [0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x43, 5], 'módulo 5 no 80 mm');
  assert.equal(qrEscPos(QR, 58)[19], 4, 'módulo 4 no 58 mm');
  assert.deepEqual(bytes.slice(28, 36), [0x1D, 0x28, 0x6B, n & 0xFF, n >> 8, 0x31, 0x50, 0x30], 'guarda os dados');
  assert.equal(Buffer.from(bytes.slice(36, 36 + QR.length)).toString('latin1'), QR);
  assert.deepEqual(bytes.slice(-11), [0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x51, 0x30, 0x1B, 0x61, 0x00], 'imprime e volta à esquerda');
  assert.deepEqual(bytes, pe.qrEscPos(QR, 80), 'Windows = Android');
  for (const mm of [80, 58]) {
    const t = montarCupomNfceTexto(xml(), mm === 58 ? 32 : 48);
    const ts = toEscPos(t, mm);
    assert.deepEqual(Buffer.from(ts), Buffer.from(pe.toEscPos(t, mm)), `${mm} mm: cupom Windows = Android`);
    assert.ok(Buffer.from(ts).includes(Buffer.from(bytes.slice(3, 12))), 'cupom leva o comando de QR');
    assert.ok(!Buffer.from(ts).includes(Buffer.from(MARCADOR_QR)), 'o marcador não sai no papel');
    assert.notDeepEqual([...ts.slice(11, 14)], [0x1D, 0x21, 0x11], 'cupom não liga a letra dupla');
  }
}

// --- impressora sem ESC/POS (modo driver) e escolha do conteúdo
{
  const t = montarCupomNfceTexto(xml(), 48);
  const driver = semMarcadorDeQr(t, 48);
  assert.ok(!driver.includes(MARCADOR_QR) && driver.replace(/\n/g, '').includes(QR), 'modo driver: só a URL');
  const resumo = 'RESUMO';
  assert.equal(conteudoCupomDeRede({ print_mode: 'raw', paper_width_mm: 80 }, null, resumo), resumo, 'sem XML: o resumo de antes');
  assert.equal(conteudoCupomDeRede({ print_mode: 'raw', paper_width_mm: 80 }, '<x/>', resumo), resumo, 'XML inválido: o resumo');
  assert.equal(conteudoCupomDeRede({ print_mode: 'raw', paper_width_mm: 80 }, xml(), resumo), t, 'rede ESC/POS: completo com QR');
  assert.equal(conteudoCupomDeRede({ print_mode: 'driver', paper_width_mm: 80 }, xml(), resumo), driver, 'rede driver: completo sem comando');
  assert.equal(conteudoCupomDeRede({ print_mode: 'raw', paper_width_mm: 58 }, xml(), resumo), montarCupomNfceTexto(xml(), 32), '58 mm: 32 colunas');
}
console.log('cupomFiscalRede: ok');
