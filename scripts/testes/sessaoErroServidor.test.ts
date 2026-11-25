// Bug C4: lentidão/erro do servidor (57014, 5xx) no F5 devolvia `null` e a restauração apagava a sessão (operador deslogado).
// Agora: `null` só quando o servidor responde sem dado; erro do servidor lança ErroServidorIndeterminado e a sessão fica.
// Rodar com: npx tsx --test scripts/testes/sessaoErroServidor.test.ts
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fetchStoreUserById, fetchStoreById, fetchUniversalUserById } from '../../lib/api';
import { ErroServidorIndeterminado, ehErroServidorIndeterminado, comRetentativaDeServidor } from '../../lib/erroServidor';

const LOJA = { id: 'loja-1', name: 'Loja', slug: 'loja', is_active: true };
const USUARIO = { id: 'user-1', store_id: 'loja-1', name: 'Ana', email: 'ana@x', role: 'cashier', must_change_password: false, permissions: {} };
type Resp = { status: number; corpo: unknown; texto?: boolean };
let rpc: Resp; let lojas: Resp;
const json = (r: Resp) => new Response(r.texto ? String(r.corpo) : JSON.stringify(r.corpo), { status: r.status, headers: { 'content-type': r.texto ? 'text/html' : 'application/json' } });

beforeEach(() => {
  delete (globalThis as { __ntbOfflineAt?: number }).__ntbOfflineAt;
  rpc = { status: 200, corpo: USUARIO }; lojas = { status: 200, corpo: LOJA };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/rpc/')) return json(rpc);
    if (url.includes('/rest/v1/stores')) return json(lojas);
    throw new Error('url inesperada ' + url);
  }) as typeof fetch;
});

const PG_TIMEOUT: Resp = { status: 500, corpo: { code: '57014', message: 'canceling statement due to statement timeout', details: null, hint: null } };
const GATEWAY_503: Resp = { status: 503, corpo: '<html>503 Service Unavailable</html>', texto: true };
const rejeitaIndeterminado = (p: Promise<unknown>) => assert.rejects(p, (e) => { assert.ok(ehErroServidorIndeterminado(e), String(e)); return true; });

test('usuário existe: devolve o usuário com a loja', async () => {
  const r = await fetchStoreUserById('user-1');
  assert.equal(r?.id, 'user-1');
  assert.equal(r?.store.id, 'loja-1');
});

test('usuário não existe (RPC responde sem dado): null, a sessão pode ser apagada', async () => {
  rpc = { status: 200, corpo: null };
  assert.equal(await fetchStoreUserById('fantasma'), null);
});

test('usuário existe mas a loja está inativa: null (apaga como antes)', async () => {
  lojas = { status: 200, corpo: { ...LOJA, is_active: false } };
  assert.equal(await fetchStoreUserById('user-1'), null);
});

test('loja que não existe mais (nenhuma linha): null, não é indeterminado', async () => {
  lojas = { status: 406, corpo: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: 'The result contains 0 rows', hint: null } };
  assert.equal(await fetchStoreById('loja-1'), null);
  assert.equal(await fetchStoreUserById('user-1'), null);
});

test('erro 57014 (tempo esgotado no banco) na RPC do usuário: erro indeterminado, não null', async () => {
  rpc = PG_TIMEOUT;
  await rejeitaIndeterminado(fetchStoreUserById('user-1'));
});

test('erro 503 na RPC do usuário: erro indeterminado, não null', async () => {
  rpc = GATEWAY_503;
  await rejeitaIndeterminado(fetchStoreUserById('user-1'));
});

// (503 em GET o postgrest-js repete sozinho por ~7 s antes de desistir; por isso aqui só o 57014, que não é repetido.)
test('erro do servidor (57014) ao buscar a loja: indeterminado, tanto direto quanto pelo usuário', async () => {
  lojas = PG_TIMEOUT;
  await rejeitaIndeterminado(fetchStoreById('loja-1'));
  await rejeitaIndeterminado(fetchStoreUserById('user-1'));
});

test('conta universal: sem dado = null; erro do servidor = indeterminado', async () => {
  rpc = { status: 200, corpo: null };
  assert.equal(await fetchUniversalUserById('u-1'), null);
  rpc = PG_TIMEOUT;
  await rejeitaIndeterminado(fetchUniversalUserById('u-1'));
});

test('offline (sem rede e sem cache): continua null, igual a antes (a restauração confere a conectividade)', async () => {
  globalThis.fetch = (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch;
  assert.equal(await fetchStoreUserById('user-1'), null);
  delete (globalThis as { __ntbOfflineAt?: number }).__ntbOfflineAt;
  assert.equal(await fetchUniversalUserById('u-1'), null);
});

test('comRetentativaDeServidor: tenta de novo só no erro indeterminado e devolve o que vier depois', async () => {
  let n = 0; const esperas: number[] = [];
  const r = await comRetentativaDeServidor(async () => { n++; if (n < 3) throw new ErroServidorIndeterminado('lento'); return 'ok'; }, [10, 20], async (ms) => { esperas.push(ms); });
  assert.equal(r, 'ok'); assert.equal(n, 3); assert.deepEqual(esperas, [10, 20]);
});

test('comRetentativaDeServidor: esgota as tentativas e propaga o erro; outro erro não repete', async () => {
  let n = 0;
  await assert.rejects(comRetentativaDeServidor(async () => { n++; throw new ErroServidorIndeterminado('lento'); }, [1, 1], async () => {}), ErroServidorIndeterminado);
  assert.equal(n, 3);
  n = 0;
  await assert.rejects(comRetentativaDeServidor(async () => { n++; throw new Error('outro'); }, [1, 1], async () => {}), /outro/);
  assert.equal(n, 1);
});

test('a restauração do F5 (StoreModule) não apaga a sessão quando o servidor está indeterminado', async () => {
  const { readFileSync } = await import('node:fs');
  const tela = readFileSync('components/modules/StoreModule.tsx', 'utf8');
  const ini = tela.indexOf('comRetentativaDeServidor(resolverSessao)');
  assert.ok(ini > 0, 'a restauração usa a retentativa');
  const resto = tela.slice(ini, ini + 6000);
  const iInd = resto.indexOf('else if (servidorIndeterminado)');
  const iApaga = resto.indexOf('localStorage.removeItem(STORE_SESSION_STORAGE_KEY)');
  assert.ok(iInd > 0 && iApaga > iInd, 'o ramo indeterminado vem antes do que apaga a sessão e não a apaga');
  assert.doesNotMatch(resto.slice(iInd, iApaga), /removeItem/);
});
