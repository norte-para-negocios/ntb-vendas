// rodar com: npx tsx scripts/testes/sefazSimulada.test.ts
// Ticket 21: o simulador de SEFAZ só liga atrás da trava do ticket 14; sem ele (ou fora da trava) tudo segue bloqueado.
import assert from 'node:assert/strict';
import {
  sefazSimulada, mensagemBloqueioFiscal, mensagemBloqueioFiscalEstrito, mensagemBloqueioDestino, URL_SEFAZ_SIMULADA,
} from '../../lib/bloqueioAmbiente';
import { urlSefazSimulada, pfxDoSimulador, postarSoapSimulado } from '../../lib/fiscal/sefazSimulada';

const travas = { NTB_FISCAL_BLOQUEADO: '1', NTB_OMIE_BLOQUEADO: '1' };
const ligado = { ...travas, NTB_SEFAZ_SIMULADO: URL_SEFAZ_SIMULADA };

async function main() {
  // desligado: produção, só uma trava, valor diferente, host de fora
  for (const env of [{}, { NTB_SEFAZ_SIMULADO: URL_SEFAZ_SIMULADA }, { NTB_FISCAL_BLOQUEADO: '1', NTB_SEFAZ_SIMULADO: URL_SEFAZ_SIMULADA },
    { ...travas, NTB_SEFAZ_SIMULADO: 'http://127.0.0.1:3110' }, { ...travas, NTB_SEFAZ_SIMULADO: 'https://nfce.svrs.rs.gov.br' }, { ...travas, NTB_SEFAZ_SIMULADO: '1' }, travas]) {
    assert.equal(sefazSimulada(env), false, JSON.stringify(env));
    assert.equal(urlSefazSimulada('autorizacao', env), null);
  }
  assert.match(mensagemBloqueioFiscal(travas, 'x') ?? '', /emissão fiscal bloqueada neste ambiente/);
  assert.equal(mensagemBloqueioFiscal({}, 'x'), null);
  assert.equal(mensagemBloqueioDestino(travas, `${URL_SEFAZ_SIMULADA}/ws/autorizacao`)?.startsWith('Saída bloqueada'), true);

  // ligado: libera a chamada (que vai ao simulador), mas o estrito (kit de contingência, inutilização, retransmissão) continua barrando
  assert.equal(sefazSimulada(ligado), true);
  assert.equal(mensagemBloqueioFiscal(ligado, 'x'), null);
  assert.match(mensagemBloqueioFiscalEstrito(ligado, 'o kit') ?? '', /emissão fiscal bloqueada neste ambiente/);
  assert.equal(urlSefazSimulada('evento', ligado), `${URL_SEFAZ_SIMULADA}/ws/evento`);
  assert.equal(mensagemBloqueioDestino(ligado, `${URL_SEFAZ_SIMULADA}/ws/autorizacao`), null);
  assert.match(mensagemBloqueioDestino(ligado, 'http://127.0.0.1:3110/x') ?? '', /Saída bloqueada/);
  assert.match(mensagemBloqueioDestino(ligado, 'https://nfce.svrs.rs.gov.br/ws') ?? '', /Saída bloqueada/);

  // o POST ao simulador recusa qualquer destino que não seja o simulador
  await assert.rejects(() => postarSoapSimulado('http://127.0.0.1:3107/x', '', 'a', 1000, 't'), /destino recusado/);
  await assert.rejects(() => postarSoapSimulado('https://nfce.svrs.rs.gov.br/ws/x', '', 'a', 1000, 't'), /destino recusado/);

  // .pfx: só em .local-data/sefaz-sim/, só .pfx, só com o simulador ligado
  assert.equal(pfxDoSimulador({}, '/raiz'), null);
  assert.equal(pfxDoSimulador(ligado, '/raiz'), null);
  for (const caminho of ['/Users/x/certificados/real.pfx', '/raiz/.local-data/sefaz-sim/../../real.pfx', '/raiz/.local-data/sefaz-sim/teste.p12', '/raiz/documentos/certificados/a.pfx']) {
    assert.throws(() => pfxDoSimulador({ ...ligado, NTB_SEFAZ_SIMULADO_PFX: caminho }, '/raiz'), /\.local-data\/sefaz-sim/, caminho);
  }
  console.log('sefazSimulada: ok');
}
main().catch((e) => { console.error(e); process.exit(1); });
