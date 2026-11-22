import test from 'node:test'
import assert from 'node:assert/strict'
import { novoEstado, processar, dvChave } from './sefaz-simulada.ts'

function chaveValida(cnpj = '66764497000122', serie = 1, nNF = 7) {
  const base = `29${'2611'}${cnpj}65${String(serie).padStart(3, '0')}${String(nNF).padStart(9, '0')}1${'12345678'}`
  return base + dvChave(base)
}
function nfe(chave: string, o: { vNF?: string; pago?: string; assinada?: boolean; qr?: boolean; tpAmb?: string } = {}) {
  const cnpj = chave.slice(6, 20), serie = Number(chave.slice(22, 25)), nNF = Number(chave.slice(25, 34))
  return `<NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe${chave}" versao="4.00"><ide><cUF>29</cUF><mod>65</mod><serie>${serie}</serie><nNF>${nNF}</nNF><tpAmb>${o.tpAmb ?? '1'}</tpAmb></ide><emit><CNPJ>${cnpj}</CNPJ></emit>`
    + `<det nItem="1"><prod><cProd>90017</cProd><xProd>Aperol</xProd><qCom>2.0000</qCom><vUnCom>35.00</vUnCom><vProd>70.00</vProd></prod></det>`
    + `<total><ICMSTot><vProd>70.00</vProd><vDesc>0.00</vDesc><vOutro>0.00</vOutro><vNF>${o.vNF ?? '70.00'}</vNF></ICMSTot></total><pag><detPag><tPag>01</tPag><vPag>${o.pago ?? '70.00'}</vPag></detPag></pag></infNFe>`
    + `${o.assinada === false ? '' : '<Signature><SignatureValue>QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=</SignatureValue></Signature>'}${o.qr === false ? '' : '<infNFeSupl><qrCode>http://x</qrCode></infNFeSupl>'}</NFe>`
}
const lote = (x: string) => `<enviNFe>${x}</enviNFe>`

test('dvChave: chave gerada confere', () => { const c = chaveValida(); assert.equal(c.length, 44); assert.equal(dvChave(c.slice(0, 43)), Number(c[43])) })

test('autoriza nota válida (cStat 100 com protocolo) e rejeita a mesma chave de novo (204)', () => {
  const e = novoEstado(); const c = chaveValida()
  const r = processar(e, 'POST', '/ws/autorizacao', lote(nfe(c)))
  assert.match(r.corpo, /<cStat>100<\/cStat>/); assert.match(r.corpo, /<nProt>3\d{14}<\/nProt>/); assert.equal(e.notas.size, 1)
  const r2 = processar(e, 'POST', '/ws/autorizacao', lote(nfe(c)))
  assert.match(r2.corpo, /<cStat>204<\/cStat>/); assert.doesNotMatch(r2.corpo, /<cStat>539<\/cStat>/); assert.equal(e.notas.size, 1)
})

test('mesmo emitente, série e número com chave DIFERENTE = 539 citando a chave autorizada; número diferente autoriza', () => {
  const e = novoEstado(); const c = chaveValida()
  assert.match(processar(e, 'POST', '/ws/autorizacao', lote(nfe(c))).corpo, /<cStat>100<\/cStat>/)
  // só o código numérico (cNF) muda: a chave é outra, mas CNPJ, modelo, série e número são os mesmos
  const base2 = `${c.slice(0, 35)}87654321`
  const c2 = base2 + dvChave(base2)
  assert.notEqual(c2, c)
  const r = processar(e, 'POST', '/ws/autorizacao', lote(nfe(c2)))
  assert.match(r.corpo, /<cStat>539<\/cStat>/); assert.match(r.corpo, new RegExp(`chNFe:${c}`)); assert.equal(e.notas.size, 1)
  assert.match(processar(e, 'POST', '/ws/autorizacao', lote(nfe(chaveValida('66764497000122', 1, 8)))).corpo, /<cStat>100<\/cStat>/); assert.equal(e.notas.size, 2)
})

test('numeração é independente por ambiente (ticket 26): produção número 1 NÃO colide com homologação número 1 (539 aqui travava o emitir do Vendas)', () => {
  const e = novoEstado(); const c = chaveValida()
  assert.match(processar(e, 'POST', '/ws/autorizacao', lote(nfe(c, { tpAmb: '2' }))).corpo, /<cStat>100<\/cStat>/)
  const base2 = `${c.slice(0, 35)}87654321`; const c2 = base2 + dvChave(base2)
  assert.match(processar(e, 'POST', '/ws/autorizacao', lote(nfe(c2, { tpAmb: '1' }))).corpo, /<cStat>100<\/cStat>/); assert.equal(e.notas.size, 2)
  const base3 = `${c.slice(0, 35)}11112222`; const c3 = base3 + dvChave(base3)
  assert.match(processar(e, 'POST', '/ws/autorizacao', lote(nfe(c3, { tpAmb: '1' }))).corpo, /<cStat>539<\/cStat>/) // mesmo ambiente continua duplicando
})

test('rejeita: DV errado, CNPJ diferente, total errado, pagamento menor, sem assinatura, sem QR, série 900+', () => {
  const casos: [string, string][] = [
    [lote(nfe(chaveValida().slice(0, 43) + '0'.replace('0', String((dvChave(chaveValida().slice(0, 43)) + 1) % 10)))), '253'],
    [lote(nfe(chaveValida(), { vNF: '71.00' })), '610'],
    [lote(nfe(chaveValida(), { pago: '10.00' })), '898'],
    [lote(nfe(chaveValida(), { assinada: false })), '297'],
    [lote(nfe(chaveValida(), { qr: false })), '395'],
    [lote(nfe(chaveValida('66764497000122', 920))), '253'],
  ]
  for (const [corpo, cStat] of casos) { const e = novoEstado(); assert.match(processar(e, 'POST', '/ws/autorizacao', corpo).corpo, new RegExp(`<cStat>${cStat}</cStat>`)); assert.equal(e.notas.size, 0) }
  const e = novoEstado()
  const c = chaveValida(); const x = nfe(c).replace(`<CNPJ>${c.slice(6, 20)}</CNPJ>`, '<CNPJ>11111111000111</CNPJ>')
  assert.match(processar(e, 'POST', '/ws/autorizacao', lote(x)).corpo, /<cStat>236<\/cStat>/)
})

test('consulta e cancelamento: 100 -> evento 135 -> consulta 101 -> segundo evento 573; protocolo errado 222', () => {
  const e = novoEstado(); const c = chaveValida()
  processar(e, 'POST', '/ws/autorizacao', lote(nfe(c)))
  const prot = e.notas.get(c)!.protocolo
  assert.match(processar(e, 'POST', '/ws/consulta', `<chNFe>${c}</chNFe><tpAmb>1</tpAmb>`).corpo, /<retConsSitNFe[\s\S]*?<cStat>100<\/cStat>/)
  const ev = (p: string) => `<idLote>1</idLote><infEvento><tpAmb>1</tpAmb><chNFe>${c}</chNFe><tpEvento>110111</tpEvento><nProt>${p}</nProt><xJust>cancelamento de teste local</xJust></infEvento>`
  assert.match(processar(e, 'POST', '/ws/evento', ev('999999999999999')).corpo, /<cStat>222<\/cStat>/)
  assert.match(processar(e, 'POST', '/ws/evento', ev(prot)).corpo, /<retEvento[\s\S]*?<cStat>135<\/cStat>/)
  assert.match(processar(e, 'POST', '/ws/consulta', `<chNFe>${c}</chNFe>`).corpo, /<cStat>101<\/cStat>/)
  assert.match(processar(e, 'POST', '/ws/evento', ev(prot)).corpo, /<cStat>573<\/cStat>/)
  assert.match(processar(e, 'POST', '/ws/consulta', `<chNFe>${'1'.repeat(44)}</chNFe>`).corpo, /<cStat>217<\/cStat>/)
})
