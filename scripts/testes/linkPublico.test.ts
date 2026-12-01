// rodar com: npx tsx scripts/testes/linkPublico.test.ts
// "Meu link"/QR e convites: nos apps sai o site oficial, nunca o endereço da API (testvendase).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SITE_PUBLICO, basePublica, linkDoCardapio } from '../../lib/linkPublico';

const loc = (u: string) => { const x = new URL(u); return { protocol: x.protocol, hostname: x.hostname, origin: x.origin }; };
assert.equal(SITE_PUBLICO, 'https://nortevendas.norteparanegocios.com.br');
assert.equal(linkDoCardapio('joy', loc('app://bundle/loja')), `${SITE_PUBLICO}/c/joy`, 'app do Windows');
assert.equal(linkDoCardapio('joy', loc('http://localhost/loja')), `${SITE_PUBLICO}/c/joy`, 'app do Android');
assert.equal(linkDoCardapio('joy', loc('https://localhost/loja')), `${SITE_PUBLICO}/c/joy`, 'Android com https://localhost');
assert.equal(linkDoCardapio('joy', loc('http://127.0.0.1:3000/loja')), `${SITE_PUBLICO}/c/joy`, 'dev local');
assert.equal(linkDoCardapio('joy', loc('https://nortevendas.norteparanegocios.com.br/loja')), `${SITE_PUBLICO}/c/joy`);
assert.equal(basePublica(loc('https://outro.exemplo.com.br/loja')), 'https://outro.exemplo.com.br', 'navegador em https: o próprio endereço');
assert.equal(basePublica(null), SITE_PUBLICO);
const tela = readFileSync(new URL('../../components/modules/MeuLinkView.tsx', import.meta.url), 'utf8');
assert.ok(!/apiBaseUrl/.test(tela), 'MeuLinkView não pode montar o link com apiBaseUrl (é a API, testvendase)');
console.log('linkPublico: ok');
