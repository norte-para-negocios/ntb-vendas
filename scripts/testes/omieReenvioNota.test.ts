// rodar com: npx tsx --test scripts/testes/omieReenvioNota.test.ts
// F-12 (ticket 35): nota autorizada cujo envio ao Omie ficou "vazio" (o envio roda depois da resposta e some se o servidor reinicia) é reenviada.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notaPrecisaReenvioOmie, reenviarUmaNota, type NotaParaReenvio, type DepsReenvio } from '../../lib/omieReenvioNota';

const AGORA = Date.parse('2026-11-14T12:00:00Z');
const min = (n: number) => new Date(AGORA - n * 60_000).toISOString();
const n = (extra: Partial<NotaParaReenvio> = {}): NotaParaReenvio => ({ modelo: '65', status: 'autorizada', omie_status: null, xml_path: 'a/b.xml', created_at: min(30), ...extra });

test('NFC-e autorizada com o envio ao Omie vazio e com a carência vencida: reenvia', () => {
  assert.equal(notaPrecisaReenvioOmie(n(), AGORA), true);
  assert.equal(notaPrecisaReenvioOmie(n({ omie_status: '' }), AGORA), true);
});

test('envio recente ainda pode estar em andamento: espera a carência', () => {
  assert.equal(notaPrecisaReenvioOmie(n({ created_at: min(3) }), AGORA), false);
  assert.equal(notaPrecisaReenvioOmie(n({ created_at: min(10) }), AGORA), true);
});

test('qualquer resultado gravado (ok, na fila, ignorada, erro) não repete: o Estoque trata a fila e o erro é do gerente', () => {
  for (const s of ['ok', 'na_fila', 'ignorada', 'erro']) assert.equal(notaPrecisaReenvioOmie(n({ omie_status: s }), AGORA), false, s);
});

test('só NFC-e autorizada com XML guardado; fora da janela não reenvia sozinho', () => {
  assert.equal(notaPrecisaReenvioOmie(n({ modelo: '55' }), AGORA), false);
  assert.equal(notaPrecisaReenvioOmie(n({ status: 'cancelada' }), AGORA), false);
  assert.equal(notaPrecisaReenvioOmie(n({ status: 'contingencia' }), AGORA), false);
  assert.equal(notaPrecisaReenvioOmie(n({ xml_path: null }), AGORA), false);
  assert.equal(notaPrecisaReenvioOmie(n({ created_at: min(60 * 80) }), AGORA), false);
  assert.equal(notaPrecisaReenvioOmie(n({ created_at: min(60 * 80) }), AGORA, { horas: 400 }), true);
});

// ---- o envio em si: o XML guardado vira o payload do Omie e o resultado fica gravado na nota ----
const CH = '29261039912717000145650020000003141000940916';
const XML =
  `<nfeProc versao="4.00"><NFe><infNFe Id="NFe${CH}" versao="4.00"><ide><tpAmb>1</tpAmb><dhEmi>2026-11-13T18:09:35-03:00</dhEmi></ide>` +
  `<det nItem="1"><prod><cProd>90533</cProd><xProd>Cerveja</xProd><NCM>22030000</NCM><CFOP>5405</CFOP><qCom>1.0000</qCom><vUnCom>129.80</vUnCom></prod></det>` +
  `<det nItem="2"><prod><cProd>90875</cProd><xProd>Taxa</xProd><NCM>00000000</NCM><CFOP>5102</CFOP><qCom>1.0000</qCom><vUnCom>12.98</vUnCom></prod></det>` +
  `<total><ICMSTot><vNF>142.78</vNF></ICMSTot></total><pag><detPag><tPag>03</tPag><vPag>142.78</vPag></detPag></pag></infNFe></NFe>` +
  `<protNFe><infProt><nProt>123</nProt></infProt></protNFe></nfeProc>`;

// admin de mentira: só o que o reenvio usa (produto da taxa e o registro do resultado na nota)
function adminFalso() {
  const gravou: Record<string, unknown>[] = [];
  const admin = {
    from: (t: string) => {
      if (t === 'products') { const q: any = { select: () => q, eq: () => q, not: () => q, limit: () => q, maybeSingle: async () => ({ data: { omie_codigo: '90875' } }) }; return q; }
      return { update: (v: Record<string, unknown>) => { gravou.push(v); return { eq: async () => ({ error: null }) }; } };
    },
  } as any;
  return { admin, gravou };
}

test('reenvio: baixa o XML, monta o payload sem a taxa e manda ao Omie pela mesma rota da emissão', async () => {
  const { admin } = adminFalso();
  let payload: any = null;
  const deps: DepsReenvio = { baixarXml: async () => XML, enviar: async (_a, _s, _id, p) => { payload = p; return { status: 'ok' }; } };
  assert.equal(await reenviarUmaNota(admin, { id: 'n1', store_id: 's1', xml_path: 'a/b.xml' }, deps), true);
  assert.equal(payload.chNFe, CH);
  assert.deepEqual(payload.itens.map((i: any) => i.cProd), ['90533']);
  assert.equal(payload.vNF, 142.78);
});

test('reenvio: XML que sumiu vira erro gravado na nota (não repete sem fim)', async () => {
  const { admin, gravou } = adminFalso();
  const deps: DepsReenvio = { baixarXml: async () => { throw new Error('XML da nota não encontrado'); }, enviar: async () => ({ status: 'ok' }) };
  assert.equal(await reenviarUmaNota(admin, { id: 'n1', store_id: 's1', xml_path: 'x' }, deps), false);
  assert.equal(gravou[0].omie_status, 'erro');
  assert.match(String(gravou[0].omie_erro), /XML da nota não encontrado/);
});

test('reenvio: loja sem integração com o Omie fica marcada como ignorada (não ocupa a fila do job)', async () => {
  const { admin, gravou } = adminFalso();
  const deps: DepsReenvio = { baixarXml: async () => XML, enviar: async () => null };
  assert.equal(await reenviarUmaNota(admin, { id: 'n1', store_id: 's1', xml_path: 'x' }, deps), false);
  assert.equal(gravou[0].omie_status, 'ignorada');
});
