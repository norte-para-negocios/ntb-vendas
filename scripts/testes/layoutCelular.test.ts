// Ticket 38 (F-30, F-31): travas de layout no celular (390 px). Rodar com: npx tsx --test scripts/testes/layoutCelular.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ler = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

test('F-30: cartão de impressora não deixa a linha de colunas alargar o cartão no celular', () => {
  const src = ler('components/modules/PrinterSettingsView.tsx');
  // flex-wrap + flex-col faz a "linha" crescer com o item mais largo e estourar o Card (overflow-hidden); no celular tem que ser nowrap
  assert.match(src, /flex flex-wrap items-center justify-between gap-3 max-sm:flex-col max-sm:flex-nowrap max-sm:items-stretch/);
});

test('F-30: botões do cartão "Tela de Mesas" quebram linha no celular (Button é nowrap por padrão)', () => {
  const src = ler('components/modules/ComputadorMesasCard.tsx');
  const botoes = src.match(/<Button [^>]*>/g) ?? [];
  assert.equal(botoes.length, 2);
  for (const b of botoes) assert.match(b, /max-sm:whitespace-normal/);
});

test('F-31: a faixa de operadores do Caixa é posicionada, para o texto sr-only não escapar da rolagem e alargar a página', () => {
  const src = ler('components/modules/CaixasAoVivo.tsx');
  assert.match(src, /className="relative flex gap-2 overflow-x-auto[^"]*" role="tablist"/);
});
