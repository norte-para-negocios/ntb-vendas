// rodar com: npx tsx scripts/testes/umaNotaPorVendaRotas.test.ts
// A rota registrar-contingencia e a retransmissão DE VERDADE contra um PostgREST falso em memória (nada sai de 127.0.0.1).
import assert from 'node:assert/strict';
import http from 'node:http';

type Linha = Record<string, any>;
const L = '11111111-1111-4111-8111-111111111111';
const db: Record<string, Linha[]> = {};
let travaOcupada = 0; let liberadas = 0; const chamadas: string[] = [];

const servidor = http.createServer((req, res) => {
  let corpo = '';
  req.on('data', (c) => (corpo += c)).on('end', () => {
    const u = new URL(req.url!, 'http://x'); const tab = u.pathname.replace('/rest/v1/', '');
    chamadas.push(`${req.method} ${tab}`);
    const responder = (c: number, d: unknown) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(d)); };
    if (tab === 'rpc/adquirir_trava_emissao') return responder(200, travaOcupada-- <= 0);
    if (tab === 'rpc/liberar_trava_emissao') { liberadas++; return responder(200, null); }
    if (!db[tab]) return responder(404, { message: `sem ${tab}` });
    const passa = (l: Linha) => [...u.searchParams].every(([k, v]) => {
      if (['select', 'limit', 'order', 'columns'].includes(k)) return true;
      const val = k.includes('->>') ? l[k.split('->>')[0]]?.[k.split('->>')[1]] : l[k];
      const [op, ...r] = v.split('.'); const alvo = r.join('.');
      if (op === 'eq') return String(val) === alvo;
      if (op === 'neq') return String(val) !== alvo;
      if (op === 'is') return (val ?? null) === null;
      if (op === 'in') return alvo.slice(1, -1).split(',').includes(String(val));
      throw new Error(`filtro ${op}`);
    });
    let linhas = db[tab].filter(passa);
    if (req.method === 'PATCH') linhas.forEach((l) => Object.assign(l, JSON.parse(corpo)));
    if (req.method === 'POST') { const n = { id: `n${db[tab].length + 1}`, pessoa_identificador: null, ...JSON.parse(corpo) }; db[tab].push(n); linhas = [n]; }
    if ((req.headers.accept ?? '').includes('vnd.pgrst.object')) return linhas.length === 1 ? responder(200, linhas[0]) : responder(406, { code: 'PGRST116', message: '0 rows', details: '0 rows' });
    responder(200, linhas);
  });
});

async function main() {
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(servidor.address() as { port: number }).port}`;
  process.env.NEXT_PUBLIC_SUPABASE_URL = url; process.env.SUPABASE_SERVICE_ROLE_KEY = 'teste';
  const { POST } = await import('../../app/api/fiscal/registrar-contingencia/route');
  const { verificarNotasEmContingencia } = await import('../../lib/fiscal/retransmissao');
  const chave = `29261211111111000111650700000000069${'1'.repeat(9)}`;
  const xml = `<NFe><infNFe Id="NFe${chave}"><ide><tpAmb>1</tpAmb><serie>70</serie><nNF>6</nNF><tpEmis>9</tpEmis></ide><emit><CNPJ>11111111000111</CNPJ></emit></infNFe><infNFeSupl><qrCode>x</qrCode></infNFeSupl><Signature></Signature></NFe>`;
  const nota = { chave, xml, serie: 70, numero: 6, valorTotal: 10, dhEmi: '2026-12-20T14:02:23-03:00', itens: [], qrCode: 'x' };
  const zerar = (notas: Linha[]) => {
    Object.assign(db, {
      store_fiscal_config: [{ store_id: L, ambiente: 'producao' }], stores: [{ id: L, cnpj: '11111111000111', name: 'T' }],
      orders: [{ id: 'v1', store_id: L, table_id: null, created_at: '2026-12-20T17:00:00Z', payment_details: { payment_id: 'p1' } }],
      order_items: [{ id: 'i1', order_id: 'v1', status: 'delivered', fiscal_nota_id: null }], fiscal_notas: notas, fiscal_contingencia_series: [],
    });
    travaOcupada = 0; liberadas = 0; chamadas.length = 0;
  };
  const online = () => ({ id: 'on', store_id: L, order_id: 'v1', ambiente: 'producao', status: 'autorizada', numero: 2031, serie: 2, pessoa_identificador: null });
  const enviar = async () => { const r = await POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ storeId: L, paymentId: 'p1', nota }) }) as never); return { http: r.status, ...(await r.json()) }; };

  // Venda sem nota: segue como sempre.
  zerar([]); let r = await enviar();
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(db.fiscal_notas[0].status, 'contingencia'); assert.equal(db.order_items[0].fiscal_nota_id, db.fiscal_notas[0].id); assert.equal(liberadas, 1);
  // Venda que já tem nota: guarda a do computador, mas não vai à SEFAZ nem toma os itens.
  zerar([online()]); db.order_items[0].fiscal_nota_id = 'on'; r = await enviar();
  assert.equal(r.repetida, true); assert.equal(db.fiscal_notas[1].status, 'erro'); assert.match(db.fiscal_notas[1].motivo_erro, /2031/); assert.equal(db.fiscal_notas[1].xml_contingencia, xml); assert.equal(db.order_items[0].fiscal_nota_id, 'on');
  assert.equal((await enviar()).jaRegistrada, true); assert.equal(db.fiscal_notas.length, 2);
  // Servidor emitindo a mesma venda agora: espera e enxerga a nota que saiu.
  zerar([]); travaOcupada = 2; setTimeout(() => db.fiscal_notas.push(online()), 1200); r = await enviar();
  assert.equal(r.repetida, true, JSON.stringify(r)); assert.equal(liberadas, 1);
  // Retransmissão: contingência de venda já coberta fica retida, sem abrir certificado nem falar com a SEFAZ.
  zerar([online(), { id: 'co', store_id: L, order_id: 'v1', ambiente: 'producao', modelo: '65', status: 'contingencia', chave_acesso: chave, numero: 6, serie: 70, xml_contingencia: xml, pessoa_identificador: null }]);
  db.order_items[0].fiscal_nota_id = 'co'; await verificarNotasEmContingencia();
  assert.equal(db.fiscal_notas[1].status, 'erro'); assert.equal(db.fiscal_notas[0].status, 'autorizada'); assert.equal(db.order_items[0].fiscal_nota_id, 'on');
  assert.ok(!chamadas.some((c) => /certificates/.test(c)), chamadas.join());
  console.log('umaNotaPorVendaRotas: ok');
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
