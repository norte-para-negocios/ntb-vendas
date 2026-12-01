// rodar com: npx tsx scripts/testes/tamanhoLetraPedido.test.ts
// Tamanho da letra do papel de pedido (01/12/2026): 4 tamanhos, padrão "Extra grande" sem mudar nada,
// comando ESC/POS no começo do texto, motor do Windows e do Android iguais byte a byte.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { toEscPos } from '../../lib/impressaoDireta/escpos';
import { buildKitchenTicketText } from '../../lib/print';
import { colunasDoTamanho, prefixoDoTamanho, semComandosDeTamanho, tamanhoDaLoja, temPrefixoDeTamanho } from '../../lib/tamanhoLetra';

const require = createRequire(import.meta.url);
const pe = require('../../desktop/electron/print-engine.js');

// padrão
assert.equal(tamanhoDaLoja(null), 'extra');
assert.equal(tamanhoDaLoja({}), 'extra');
assert.equal(tamanhoDaLoja({ tamanho_letra_pedido: 'xx' }), 'extra');
assert.equal(tamanhoDaLoja({ tamanho_letra_pedido: 'grande' }), 'grande');

// colunas: 80 mm e 58 mm
assert.deepEqual(['pequeno', 'medio', 'grande', 'extra'].map((t) => colunasDoTamanho(80, t as never)), [48, 48, 32, 24]);
assert.deepEqual(['pequeno', 'medio', 'grande', 'extra'].map((t) => colunasDoTamanho(58, t as never)), [32, 32, 21, 16]);

// comandos pedidos
assert.equal(prefixoDoTamanho('pequeno'), '\x1d!\x00');
assert.equal(prefixoDoTamanho('medio'), '\x1d!\x01');
assert.equal(prefixoDoTamanho('grande'), '\x1bM\x01\x1d!\x11');
assert.equal(prefixoDoTamanho('extra'), '');

const dados = { kind: 'COZINHA' as const, storeName: 'Joy Sushi Bar', orderType: 'table', identifier: 'MESA 7', quantity: 2, productName: 'Temaki Salmão Grelhado com Cream Cheese', observation: 'sem cebolinha', orderIdShort: 'AB12', paperWidthMm: 80 };
const larguraMaxima = (t: string) => Math.max(...semComandosDeTamanho(t).split('\n').map((l) => l.length));

// Extra grande = exatamente o papel de antes (sem tamanho informado)
{
  const antes = buildKitchenTicketText({ ...dados, modoDireto: true });
  const extra = buildKitchenTicketText({ ...dados, modoDireto: true, tamanho: 'extra' });
  assert.equal(extra.replace(/\d\d\/\d\d \d\d:\d\d/, ''), antes.replace(/\d\d\/\d\d \d\d:\d\d/, ''));
  assert.equal(temPrefixoDeTamanho(extra), false);
  const b = toEscPos(extra, 80);
  assert.deepEqual([...b.slice(11, 14)], [0x1d, 0x21, 0x11], 'extra continua ligando a letra dupla automática');
}

// Cada tamanho: prefixo, colunas, sem letra dupla automática, Windows = Android
for (const t of ['pequeno', 'medio', 'grande'] as const) {
  for (const mm of [80, 58]) {
    const txt = buildKitchenTicketText({ ...dados, paperWidthMm: mm, modoDireto: true, tamanho: t });
    assert.ok(txt.startsWith(prefixoDoTamanho(t)), `${t} começa com o comando`);
    assert.ok(larguraMaxima(txt) <= colunasDoTamanho(mm, t), `${t} ${mm}mm cabe em ${colunasDoTamanho(mm, t)} colunas`);
    const ts = toEscPos(txt, mm);
    assert.deepEqual(Buffer.from(ts), Buffer.from(pe.toEscPos(txt, mm)), `${t} ${mm}mm: Android = Windows`);
    const p = [...Buffer.from(prefixoDoTamanho(t), 'latin1')];
    assert.deepEqual([...ts.slice(11, 11 + p.length)], p, `${t}: comando logo depois do cabeçalho, sem letra dupla automática`);
  }
}

// Modo driver: nunca recebe comando
{
  const txt = buildKitchenTicketText({ ...dados, modoDireto: false, tamanho: 'pequeno' });
  assert.equal(temPrefixoDeTamanho(txt), false);
}

// Trabalho antigo na fila (sem prefixo) continua como sempre
{
  const antigo = 'COZINHA\nMESA 1\n1x Sashimi';
  assert.deepEqual(Buffer.from(toEscPos(antigo, 80)), Buffer.from(pe.toEscPos(antigo, 80)));
}

console.log('tamanhoLetraPedido: ok');
