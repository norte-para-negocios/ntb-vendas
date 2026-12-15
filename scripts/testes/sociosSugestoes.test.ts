// rodar com: npx tsx scripts/testes/sociosSugestoes.test.ts
// Consumo sócios: nome digitado na hora, com sugestão dos nomes já usados na loja (mesma pessoa não vira duas grafias).
import assert from 'node:assert/strict';
import { chaveDoSocio, limparNomeDoSocio, nomesDeSocios, juntarNomes, sugerirSocios, nomeCanonico } from '../../lib/sociosSugestoes';

assert.equal(chaveDoSocio('  João   DA Silva '), 'joao da silva');
assert.equal(limparNomeDoSocio('  João   da  Silva '), 'João da Silva');

const pedidos = [
  { payment_details: { methods: [{ method: 'COURTESY', courtesy_reason: 'SOCIOS', amount: 10, partner_name: 'Joao Silva' }] } },
  { payment_details: { methods: [{ method: 'COURTESY', courtesy_reason: 'SOCIOS', amount: 10, partner_name: 'joão  silva' }, { method: 'CASH', amount: 5 }] } },
  { payment_details: { methods: [{ method: 'COURTESY', courtesy_reason: 'SOCIOS', amount: 10, partner_name: 'Ana' }] } },
  { payment_details: { methods: [{ method: 'COURTESY', courtesy_reason: 'SOCIOS', amount: 10, partner_name: 'Joao Silva' }] } },
  { payment_details: null }, { payment_details: { methods: 'x' } }, null, undefined,
];
const nomes = nomesDeSocios(pedidos);
assert.deepEqual(nomes, ['Joao Silva', 'Ana']); // grafias que só diferem em acento/maiúscula/espaço contam como um sócio; mais usado primeiro

assert.deepEqual(juntarNomes(['Ana'], ['ANA', 'Bia', ' bia ']), ['Ana', 'Bia']);
assert.deepEqual(sugerirSocios(['Joao Silva', 'Ana'], 'jo'), ['Joao Silva']);
assert.deepEqual(sugerirSocios(['Joao Silva', 'Ana'], 'JOÃO'), ['Joao Silva']);
assert.deepEqual(sugerirSocios(['Joao Silva', 'Ana'], ''), ['Joao Silva', 'Ana']);
// ao lançar, o nome sai com a grafia que a loja já usa
assert.equal(nomeCanonico(['Joao Silva', 'Ana'], '  joão   silva '), 'Joao Silva');
assert.equal(nomeCanonico(['Joao Silva'], ' Carla  Dias'), 'Carla Dias');
assert.deepEqual(nomesDeSocios(undefined), []);

console.log('sociosSugestoes: ok');
