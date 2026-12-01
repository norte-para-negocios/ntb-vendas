// rodar com: npx tsx scripts/testes/corsApps.test.ts
// /api/* libera CORS só para os apps (Windows app://bundle, Android https://localhost), nunca para outro site.
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import proxy from '../../proxy';

const pedir = (metodo: string, origem?: string) =>
  proxy(new NextRequest('https://testvendase.norteparanegocios.com.br/api/fiscal/emitir', { method: metodo, headers: origem ? { origin: origem } : {} }));

for (const origem of ['app://bundle', 'https://localhost']) {
  const pre = pedir('OPTIONS', origem);
  assert.equal(pre.status, 204, `${origem}: preflight 204`);
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), origem);
  assert.match(pre.headers.get('Access-Control-Allow-Headers') || '', /X-NTB-Sessao/);
  assert.equal(pedir('POST', origem).headers.get('Access-Control-Allow-Origin'), origem);
}
for (const origem of ['https://evil.example.com', 'http://localhost', 'https://localhost.evil.com', undefined]) {
  assert.equal(pedir('POST', origem).headers.get('Access-Control-Allow-Origin'), null, `${origem}: sem CORS`);
}
console.log('corsApps: ok');
