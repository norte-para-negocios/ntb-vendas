// rodar com: npx tsx scripts/testes/qrEscPos.test.ts
// 01/12/2026: linha "@@QR@@<url>" do conteúdo vira QR Code ESC/POS (GS ( k modelo 2) nos dois motores (Windows e
// Android), sem imprimir a linha como texto. Texto sem a linha continua byte a byte igual ao de antes.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { MARCADOR_QR, qrEscPos, toEscPos } from '../../lib/impressaoDireta/escpos';

const require = createRequire(import.meta.url);
const pe = require('../../desktop/electron/print-engine.js');
const URL_QR = 'http://nfe.sefaz.ba.gov.br/servicos/nfce/qrcode.aspx?p=29261212345678000199650010000000421234567890|2|1|1|ABCDEF0123456789';
const n = URL_QR.length + 3;
const esperado = [
  0x1B, 0x61, 0x01,
  0x1D, 0x28, 0x6B, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00,
  0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x43, 0x05,
  0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x45, 0x31,
  0x1D, 0x28, 0x6B, n & 0xFF, n >> 8, 0x31, 0x50, 0x30, ...Buffer.from(URL_QR, 'latin1'),
  0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x51, 0x30,
  0x0A, 0x1B, 0x61, 0x00,
];
assert.equal(MARCADOR_QR, '@@QR@@');
assert.deepEqual(qrEscPos(URL_QR), esperado, 'Android: bytes do QR');
assert.deepEqual(pe.qrEscPos(URL_QR), esperado, 'Windows: bytes do QR');

const CAB = [0x1B, 0x40, 0x1B, 0x74, 0x02, 0x1B, 0x61, 0x00, 0x1B, 0x45, 0x01];
const FIM = [0x0A, 0x0A, 0x0A, 0x0A, 0x1D, 0x56, 0x42, 0x00];
const txt = (s: string) => [...Buffer.from(s, 'latin1')];
const conteudo = `CUPOM FISCAL DE TESTE COM LINHA LONGA PARA NAO DOBRAR A LETRA\n${MARCADOR_QR}${URL_QR}\nfim`;
const bytes = [...CAB, ...txt('CUPOM FISCAL DE TESTE COM LINHA LONGA PARA NAO DOBRAR A LETRA'), 0x0A, ...esperado, ...txt('fim'), ...FIM];
for (const mm of [80, 58]) {
  assert.deepEqual([...toEscPos(conteudo, mm)], bytes, `${mm} mm: Android`);
  assert.deepEqual([...pe.toEscPos(conteudo, mm)], bytes, `${mm} mm: Windows`);
  assert.ok(!Buffer.from(toEscPos(conteudo, mm)).includes(Buffer.from(MARCADOR_QR)), 'o marcador não sai no papel');
}
// QR na última linha: termina no LF do próprio QR e segue o avanço/corte.
assert.deepEqual([...toEscPos(`${MARCADOR_QR}${URL_QR}`, 80)], [...CAB, ...esperado, ...FIM]);
assert.deepEqual([...pe.toEscPos(`${MARCADOR_QR}${URL_QR}`, 80)], [...CAB, ...esperado, ...FIM]);
// Marcador no MEIO da linha não vira QR; texto curto continua com a letra dupla automática, igual ao de antes.
const comum = 'MESA 3\nvalor @@QR@@ x\nfim';
assert.deepEqual([...toEscPos(comum, 80)], [...CAB, 0x1D, 0x21, 0x11, ...txt(comum), ...FIM]);
assert.deepEqual([...pe.toEscPos(comum, 80)], [...CAB, 0x1D, 0x21, 0x11, ...txt(comum), ...FIM]);
console.log('qrEscPos: ok');
