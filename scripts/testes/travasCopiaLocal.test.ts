// rodar com: npx tsx scripts/testes/travasCopiaLocal.test.ts
// Ticket 14 (Plataforma Norte): na cópia local nenhuma chamada sai do Mac. Um teste por caminho de saída:
// autorizar, consultar, cancelar, inutilizar, retransmitir, kit de contingência, Omie direto, envio de notas ao Omie, URL do ERP.
// Cada teste prova duas coisas: o caminho recusa com a mensagem clara E nem fetch nem https.request foram chamados.
import assert from 'node:assert/strict';
import https from 'node:https';
import http from 'node:http';
import {
  mensagemBloqueioFiscal, mensagemBloqueioOmie, mensagemBloqueioDestino, exigirUrlErpPermitida, instalarGuardaSaida,
  MENSAGEM_FISCAL_BLOQUEADO,
} from '../../lib/bloqueioAmbiente';
import { transmitirNota, consultarSituacaoChave } from '../../lib/fiscal/soap';
import { transmitirEvento } from '../../lib/fiscal/cancelamento';
import { inutilizarNumeracao } from '../../lib/fiscal/inutilizacao';
import { verificarNotasEmContingencia } from '../../lib/fiscal/retransmissao';
import { omieRequest, OmieError } from '../../lib/omie/client';
import { enviarNfceAutorizadaAoOmie } from '../../lib/omieEnvioServidor';

let saidas: string[] = [];
const fetchOriginal = globalThis.fetch;
const requestOriginal = https.request;
function espiarSaidas() {
  saidas = [];
  globalThis.fetch = (async (u: unknown) => { saidas.push(String(u)); throw new Error('fetch NÃO deveria ter sido chamado'); }) as typeof fetch;
  (https as { request: unknown }).request = (...a: unknown[]) => { saidas.push(`https.request ${JSON.stringify(a[0])}`); throw new Error('https.request NÃO deveria ter sido chamado'); };
}
function restaurar() { globalThis.fetch = fetchOriginal; (https as { request: unknown }).request = requestOriginal; }
const FISCAL = 'NTB_FISCAL_BLOQUEADO', OMIE = 'NTB_OMIE_BLOQUEADO';
async function comEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const antes: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) { antes[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  espiarSaidas();
  try { return await fn(); } finally { restaurar(); for (const k of Object.keys(vars)) { if (antes[k] === undefined) delete process.env[k]; else process.env[k] = antes[k]; } }
}
const cert = { certPem: 'x', keyPem: 'y' };

async function main() {
  // ---- Sem as variáveis (produção): nada muda ----
  assert.equal(mensagemBloqueioFiscal({}, 'x'), null);
  assert.equal(mensagemBloqueioOmie({}, 'x'), null);
  assert.equal(mensagemBloqueioDestino({}, 'https://erp.norteparanegocios.com.br/api'), null);
  assert.equal(mensagemBloqueioFiscal({ NTB_FISCAL_BLOQUEADO: '0' }, 'x'), null);
  assert.equal(mensagemBloqueioDestino({ NTB_FISCAL_BLOQUEADO: '1' }, 'http://127.0.0.1:3107/api/x'), null);

  // ---- 1. Autorizar ----
  await comEnv({ [FISCAL]: '1' }, async () => {
    await assert.rejects(() => transmitirNota({ modelo: '65', ambiente: 'homologacao', xmlAssinadoComSupl: '<NFe/>', ...cert }), (e: Error) => {
      assert.match(e.message, new RegExp(MENSAGEM_FISCAL_BLOQUEADO));
      // não pode parecer falha de transporte: senão a emissão cairia em contingência offline em vez de registrar o erro
      assert.ok(!e.message.includes('Timeout na transmissão pra SEFAZ'));
      assert.equal((e as { code?: string }).code, undefined);
      return true;
    });
    assert.deepEqual(saidas, []);
  });

  // ---- 2. Consultar situação ----
  await comEnv({ [FISCAL]: '1' }, async () => {
    await assert.rejects(() => consultarSituacaoChave({ modelo: '65', ambiente: 'producao', chave: '1'.repeat(44), ...cert }), /emissão fiscal bloqueada neste ambiente/);
    assert.deepEqual(saidas, []);
  });

  // ---- 3. Cancelar ----
  await comEnv({ [FISCAL]: '1' }, async () => {
    await assert.rejects(() => transmitirEvento({ modelo: '65', ambiente: 'producao', eventoAssinado: '<evento><tpAmb>1</tpAmb></evento>', ...cert }), /emissão fiscal bloqueada neste ambiente/);
    assert.deepEqual(saidas, []);
  });

  // ---- 4. Inutilizar ----
  await comEnv({ [FISCAL]: '1' }, async () => {
    await assert.rejects(
      () => inutilizarNumeracao({ certComCadeia: 'x', ...cert } as unknown as Parameters<typeof inutilizarNumeracao>[0]),
      /emissão fiscal bloqueada neste ambiente/,
    );
    assert.deepEqual(saidas, []);
  });

  // ---- 5. Retransmitir contingência (job): volta sem tocar no banco nem na SEFAZ ----
  await comEnv({ [FISCAL]: '1' }, async () => {
    await verificarNotasEmContingencia();
    assert.deepEqual(saidas, []);
  });

  // ---- 6. Kit de contingência (rota): 403 com o motivo, antes de ler o corpo ou o banco ----
  await comEnv({ [FISCAL]: '1' }, async () => {
    const { POST } = await import('../../app/api/fiscal/kit-contingencia/route');
    const req = new Request('http://127.0.0.1:3108/api/fiscal/kit-contingencia', { method: 'POST', body: '{}' });
    const r = await POST(req as never);
    assert.equal(r.status, 403);
    const j = (await r.json()) as { ok: boolean; reason: string };
    assert.equal(j.ok, false);
    assert.match(j.reason, /emissão fiscal bloqueada neste ambiente/);
    assert.match(j.reason, /kit de contingência/);
    assert.deepEqual(saidas, []);
  });

  // ---- 7. Omie direto (omieRequest, usado também por incluirNfceDireto) ----
  await comEnv({ [OMIE]: '1' }, async () => {
    await assert.rejects(() => omieRequest('produtos/produto', 'ListarProdutos', {}, { appKey: 'k', appSecret: 's' }), (e: unknown) => {
      assert.ok(e instanceof OmieError);
      assert.match((e as Error).message, /Omie bloqueado neste ambiente \(NTB_OMIE_BLOQUEADO=1\)/);
      return true;
    });
    assert.deepEqual(saidas, []);
  });

  // ---- 8. Envio da NFC-e ao Omie (Estoque ou direto): devolve erro e registra na nota, sem chamada ----
  await comEnv({ [OMIE]: '1' }, async () => {
    const gravado: Array<Record<string, unknown>> = [];
    const admin = {
      from: (tabela: string) => ({
        update: (v: Record<string, unknown>) => ({ eq: async () => { gravado.push({ tabela, ...v }); return { error: null }; } }),
        select: () => { throw new Error('nem deveria ler o banco'); },
      }),
    };
    const r = await enviarNfceAutorizadaAoOmie(admin as never, 'loja', 'nota-1', {} as never);
    assert.equal(r?.status, 'erro');
    assert.match(r?.erro ?? '', /Omie bloqueado neste ambiente/);
    assert.equal(gravado.length, 1);
    assert.equal(gravado[0].tabela, 'fiscal_notas');
    assert.equal(gravado[0].omie_status, 'erro');
    assert.deepEqual(saidas, []);
  });

  // ---- 9. URL do ERP: só 127.0.0.1:3107 ----
  const env = { NTB_FISCAL_BLOQUEADO: '1', NTB_OMIE_BLOQUEADO: '1' };
  for (const u of ['https://erp.norteparanegocios.com.br/api/integracao/saldo', 'http://185.193.66.240/api/integracao/saldo', 'https://185.193.66.240:443/x',
    'https://frio-api.norteparanegocios.com.br/vendas/orders', 'https://app.omie.com.br/api/x/', 'https://nfce.svrs.rs.gov.br/ws', 'http://localhost.evil.com:3107/', 'http://127.0.0.1:9999/x']) {
    assert.match(mensagemBloqueioDestino(env, u) ?? '', /Saída bloqueada na cópia local/, u);
    assert.throws(() => exigirUrlErpPermitida(env, u), /Saída bloqueada na cópia local/, u);
  }
  for (const u of ['http://127.0.0.1:3107/api/integracao/saldo', 'http://127.0.0.1:54431/rest/v1/x', 'http://127.0.0.1:3108/api/x', 'http://localhost:3107/x']) {
    assert.equal(mensagemBloqueioDestino(env, u), null, u);
  }
  // O guarda instalado no processo recusa de verdade (fetch e https.request), sem tentar a rede.
  const fetchAntes = globalThis.fetch;
  const httpsDefault = https.request;
  const httpsGetAntes = https.get; const httpAntes = { request: http.request, get: http.get };
  const salvar = { f: process.env.NTB_FISCAL_BLOQUEADO, o: process.env.NTB_OMIE_BLOQUEADO };
  process.env.NTB_FISCAL_BLOQUEADO = '1'; process.env.NTB_OMIE_BLOQUEADO = '1';
  try {
    await instalarGuardaSaida(process.env);
    await assert.rejects(() => fetch('https://erp.norteparanegocios.com.br/api/integracao/saldo'), /Saída bloqueada na cópia local/);
    await assert.rejects(() => fetch('http://185.193.66.240/api/integracao/saldo'), /Saída bloqueada na cópia local/);
    assert.throws(() => https.request({ hostname: 'nfce.svrs.rs.gov.br', path: '/ws', method: 'POST' }), /Saída https bloqueada/);
    assert.throws(() => https.get('https://nfce.svrs.rs.gov.br/ws'), /Saída https bloqueada/);
    assert.throws(() => http.request({ hostname: '185.193.66.240', path: '/x' }), /Saída bloqueada na cópia local/);
    assert.throws(() => http.get('http://erp.norteparanegocios.com.br/x'), /Saída bloqueada na cópia local/);
  } finally {
    globalThis.fetch = fetchAntes; (https as { request: unknown }).request = httpsDefault; (https as { get: unknown }).get = httpsGetAntes;
    (http as { request: unknown }).request = httpAntes.request; (http as { get: unknown }).get = httpAntes.get;
    if (salvar.f === undefined) delete process.env.NTB_FISCAL_BLOQUEADO; else process.env.NTB_FISCAL_BLOQUEADO = salvar.f;
    if (salvar.o === undefined) delete process.env.NTB_OMIE_BLOQUEADO; else process.env.NTB_OMIE_BLOQUEADO = salvar.o;
  }
  console.log('travasCopiaLocal: ok');
}
main().catch((e) => { console.error(e); process.exit(1); });
