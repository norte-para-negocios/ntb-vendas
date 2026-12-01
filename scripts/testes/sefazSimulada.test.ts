// rodar com: npx tsx scripts/testes/sefazSimulada.test.ts
// Ticket 21: o simulador de SEFAZ só liga atrás da trava do ticket 14; sem ele (ou fora da trava) tudo segue bloqueado.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  // symlink dentro de .local-data/sefaz-sim/ apontando para um .pfx de fora (certificado real) é recusado; arquivo de verdade passa
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sefaz-sim-'));
  try {
    const pasta = path.join(tmp, '.local-data', 'sefaz-sim');
    fs.mkdirSync(pasta, { recursive: true });
    fs.mkdirSync(path.join(tmp, 'documentos', 'certificados'), { recursive: true });
    const real = path.join(tmp, 'documentos', 'certificados', 'cliente.pfx');
    fs.writeFileSync(real, 'PFX-REAL');
    fs.symlinkSync(real, path.join(pasta, 'zz.pfx'));
    fs.writeFileSync(path.join(pasta, 'ok.pfx'), 'PFX-SIM');
    fs.symlinkSync(path.join(pasta, 'ok.pfx'), path.join(pasta, 'atalho-interno.pfx'));
    assert.throws(() => pfxDoSimulador({ ...ligado, NTB_SEFAZ_SIMULADO_PFX: path.join(pasta, 'zz.pfx') }, tmp), /\.local-data\/sefaz-sim/);
    assert.equal(pfxDoSimulador({ ...ligado, NTB_SEFAZ_SIMULADO_PFX: path.join(pasta, 'ok.pfx') }, tmp)?.toString(), 'PFX-SIM');
    assert.equal(pfxDoSimulador({ ...ligado, NTB_SEFAZ_SIMULADO_PFX: path.join(pasta, 'atalho-interno.pfx') }, tmp)?.toString(), 'PFX-SIM');
    // pasta .local-data/sefaz-sim inteira como symlink para fora também é recusada
    const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sefaz-sim2-'));
    try {
      fs.mkdirSync(path.join(tmp2, '.local-data'), { recursive: true });
      fs.symlinkSync(path.join(tmp, 'documentos', 'certificados'), path.join(tmp2, '.local-data', 'sefaz-sim'));
      assert.throws(() => pfxDoSimulador({ ...ligado, NTB_SEFAZ_SIMULADO_PFX: path.join(tmp2, '.local-data', 'sefaz-sim', 'cliente.pfx') }, tmp2), /\.local-data\/sefaz-sim|não existe/);
    } finally { fs.rmSync(tmp2, { recursive: true, force: true }); }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log('sefazSimulada: ok');
}
main().catch((e) => { console.error(e); process.exit(1); });
