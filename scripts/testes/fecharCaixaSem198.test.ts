// rodar com: npx tsx scripts/testes/fecharCaixaSem198.test.ts
// 01/12/2026: com a 198 desfeita, close_cash_shift_v2 quebra com 42883 (base sumiu). O app cai em close_cash_shift_secure
// só quando a v2 NÃO executou (função ausente); erro de rede ou recusa nunca cai (não fecha duas vezes).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { funcaoNaoExiste } from '../../lib/funcaoAusente';

assert.equal(funcaoNaoExiste({ code: 'PGRST202' }), true);
assert.equal(funcaoNaoExiste({ code: '42883', message: 'function _close_cash_shift_secure_base(...) does not exist' }), true);
for (const e of [null, undefined, {}, { code: '57014' }, { code: 'P0001' }, { code: '23505' }, { message: 'TypeError: Failed to fetch' }, { code: '' }]) {
  assert.equal(funcaoNaoExiste(e), false, JSON.stringify(e));
}

// closeCashShift: a antiga só é chamada dentro do `if (funcaoNaoExiste(error))` logo depois da v2.
const api = readFileSync(new URL('../../lib/api.ts', import.meta.url), 'utf8');
const ini = api.indexOf('export const closeCashShift');
const fim = api.indexOf('\n};', ini);
const corpo = api.slice(ini, fim);
const v2 = corpo.indexOf("'close_cash_shift_v2'");
const guarda = corpo.indexOf('if (funcaoNaoExiste(error)) {');
const antiga = corpo.indexOf("'close_cash_shift_secure'");
assert.ok(v2 > 0 && guarda > v2 && antiga > guarda, 'v2 primeiro; a antiga só depois da guarda de função ausente');
assert.equal((corpo.match(/close_cash_shift_secure'/g) || []).length, 1, 'a antiga é chamada uma vez só');
console.log('fecharCaixaSem198: ok');

// Mesmo cuidado na fila offline (lib/offline/sync.ts).
{
  const sync = readFileSync(new URL('../../lib/offline/sync.ts', import.meta.url), 'utf8');
  const ini = sync.indexOf("case 'close_cash_shift': {");
  const trecho = sync.slice(ini, ini + 2500);
  assert.ok(trecho.indexOf("'close_cash_shift_v2'") < trecho.indexOf('if (funcaoNaoExiste(error)) {'), 'fila: v2 e depois a guarda');
  assert.ok(trecho.indexOf('if (funcaoNaoExiste(error)) {') < trecho.indexOf("'close_cash_shift_secure'"), 'fila: antiga só dentro da guarda');
  console.log('fecharCaixaSem198 (fila): ok');
}
