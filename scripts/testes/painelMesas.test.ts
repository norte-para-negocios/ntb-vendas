// Revisão do Vendas, M13: ocupação por hora, mapa de calor e funil contam a hora de chegada (abertura do pedido), não a do pagamento.
// Rodar com: npx tsx --test scripts/testes/painelMesas.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comPagamentoNoPainel, ocupacaoPorHora, mapaDeCalor, funilDeMesas } from '../../lib/reports/painelMesas';

// mesa que chegou às 12:00 locais e só pagou às 15:00 (três horas depois)
const chegada = new Date(2026, 9, 3, 12, 0).toISOString();
const pagou = new Date(2026, 9, 3, 15, 0).toISOString();
const venda = comPagamentoNoPainel({ id: 'a', table_id: 'm1', created_at: chegada }, pagou);

test('a venda do Painel guarda a chegada e o created_at vira o instante do pagamento (faturamento)', () => {
  assert.equal(venda.created_at, pagou);
  assert.equal(venda.chegada_em, chegada);
  assert.equal(comPagamentoNoPainel({ created_at: chegada }, '').created_at, chegada, 'sem instante de pagamento fica a chegada');
});

test('ocupação por hora: a mesa conta na hora em que chegou (12h), não na que pagou (15h)', () => {
  assert.deepEqual(ocupacaoPorHora([venda]), [{ hour: '12h', count: 1 }]);
  assert.deepEqual(ocupacaoPorHora([]), []);
});

test('mapa de calor: dia e hora da chegada', () => {
  const m = mapaDeCalor([venda]);
  assert.deepEqual(m.hours, [12]);
  assert.equal(m.max, 1);
  assert.equal(m.grid[new Date(chegada).getDay()][0], 1);
  assert.equal(m.grid.flat().filter((v) => v > 0).length, 1);
});

test('funil: o pedido conta dentro da sessão pela hora de chegada, mesmo pago depois de a mesa fechar', () => {
  const sessao = { table_id: 'm1', opened_at: new Date(2026, 9, 3, 11, 30).toISOString(), closed_at: new Date(2026, 9, 3, 14, 0).toISOString() };
  // pelo pagamento (15h) o pedido cairia FORA da sessão (fechou às 14h); pela chegada (12h) está dentro
  assert.deepEqual(funilDeMesas([sessao], [venda]), { opened: 1, withOrder: 1, closed: 1 });
  assert.equal(funilDeMesas([sessao], [{ ...venda, table_id: 'outra' }]).withOrder, 0);
});
