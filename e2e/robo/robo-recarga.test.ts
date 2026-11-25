// A recarga "para refazer" depois de erro de carga (robo.mts) refaz o login se a sessão foi descartada (senão todas as telas seguintes dão timeout).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('robo.mts: depois do page.reload da retentativa, o campo de login visível leva a um novo login do mesmo usuário', () => {
  const src = readFileSync('e2e/robo/robo.mts', 'utf8');
  const i = src.indexOf("await page.reload({ waitUntil: 'domcontentloaded' })");
  assert.ok(i > 0, 'achou a recarga da retentativa');
  const trecho = src.slice(i, i + 1500);
  assert.match(trecho, /input\[autocomplete=username\]:visible/);
  assert.match(trecho, /d\.tentarLogin\(lg\.ident, lg\.senha\)/);
  assert.ok(trecho.indexOf('tentarLogin') < trecho.indexOf('esperarEstabilizar'), 'entra de novo antes de estabilizar');
});
