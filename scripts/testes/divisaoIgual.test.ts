// Divisão igual da conta em centavos (F-01): piso por pessoa, resto nas últimas partes, soma das partes = total.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dividirIgual, resumoDivisaoIgual } from '../../lib/divisaoIgual';

const soma = (v: number[]) => v.reduce((s, x) => s + x, 0);

test('110,00 em 3: 36,66 + 36,67 + 36,67', () => {
  assert.deepEqual(dividirIgual(110, 3), [36.66, 36.67, 36.67]);
  assert.equal(Math.round(soma(dividirIgual(110, 3)) * 100), 11000);
});

test('153,78 em 7: soma das partes = total', () => {
  const p = dividirIgual(153.78, 7);
  assert.equal(p.length, 7);
  assert.deepEqual(p, [21.96, 21.97, 21.97, 21.97, 21.97, 21.97, 21.97]);
  assert.equal(Math.round(soma(p) * 100), 15378);
});

test('174,35 em 3: 58,11 + 58,12 + 58,12', () => {
  assert.deepEqual(dividirIgual(174.35, 3), [58.11, 58.12, 58.12]);
  assert.equal(Math.round(soma(dividirIgual(174.35, 3)) * 100), 17435);
});

test('divisão exata e 1 pessoa não mudam', () => {
  assert.deepEqual(dividirIgual(100, 4), [25, 25, 25, 25]);
  assert.deepEqual(dividirIgual(33.33, 1), [33.33]);
});

test('resumo: só informa partes diferentes quando diferem', () => {
  assert.deepEqual(resumoDivisaoIgual(100, 4), { base: 25, maior: 25, qtdMaior: 0 });
  assert.deepEqual(resumoDivisaoIgual(110, 3), { base: 36.66, maior: 36.67, qtdMaior: 2 });
});
