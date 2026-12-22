// rodar com: npx tsx scripts/testes/umaNotaPorVenda.test.ts
// Sertão 20/12/2026 (R$ 298,76): a internet oscilou 1 s no fechamento; a fila subiu o fechamento ANTES de o computador terminar
// a nota em contingência, o servidor emitiu a 2031 e a contingência 6/70 também foi autorizada. Duas notas, uma venda.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { itensDaVenda, type ItemVenda } from '../../lib/fiscal/paramsDaVenda';
import { notaQueJaCobreAVenda, motivoNaoEnviada } from '../../lib/fiscal/notaRepetida';
import { ESPERA_NOTA_DO_COMPUTADOR_MS, esperarNotaDoComputador } from '../../lib/offline/notaDoComputador';

type Linha = Record<string, unknown>;
function adminFalso(linhas: Linha[], erro: unknown = null) {
  return { from: () => {
    const f: ((l: Linha) => boolean)[] = [];
    const q = {
      select: () => q, limit: () => Promise.resolve({ data: erro ? null : linhas.filter((l) => f.every((x) => x(l))), error: erro }),
      eq: (c: string, v: unknown) => { f.push((l) => l[c] === v); return q; },
      neq: (c: string, v: unknown) => { f.push((l) => l[c] !== v); return q; },
      is: (c: string, v: unknown) => { f.push((l) => (l[c] ?? null) === v); return q; },
    };
    return q;
  } } as never;
}

async function main() {
  // 1. Servidor: contingência de venda que já tem nota autorizada não vai à SEFAZ.
  const online = { id: 'on', store_id: 's', order_id: 'v1', status: 'autorizada', numero: 2031, serie: 2, ambiente: 'producao', pessoa_identificador: null };
  const cont = { id: 'co', store_id: 's', order_id: 'v1', ambiente: 'producao' as const, pessoa_identificador: null };
  assert.equal((await notaQueJaCobreAVenda(adminFalso([online]), cont))?.numero, 2031);
  assert.match(motivoNaoEnviada({ numero: 2031, serie: 2 }), /2031.*série 2.*não foi enviada/);
  for (const outra of [{ order_id: 'v2' }, { store_id: 'x' }, { status: 'cancelada' }, { status: 'erro' }, { ambiente: 'homologacao' }, { pessoa_identificador: 'Ana' }, { id: 'co' }])
    assert.equal(await notaQueJaCobreAVenda(adminFalso([{ ...online, ...outra }]), cont), null, JSON.stringify(outra));
  assert.equal(await notaQueJaCobreAVenda(adminFalso([online]), { ...cont, order_id: null }), null);
  await assert.rejects(() => notaQueJaCobreAVenda(adminFalso([], { message: 'fora' }), cont), /fora/); // sem resposta do banco: não envia às cegas

  // 2. Fila: espera a nota que o computador está fazendo, com teto.
  let t = 1000; const fila: { type: string; payload: Record<string, unknown> }[] = [];
  const rel = { agora: () => t, dormir: async (ms: number) => { t += ms; if (t >= 4000 && !fila.length) fila.push({ type: 'registrar_nota_offline', payload: { paymentId: 'p1' } }); }, lerFila: async () => fila };
  assert.equal(await esperarNotaDoComputador({ paymentId: 'p1', criadaEm: 1000, notaNoComputador: true, ...rel }), true);
  assert.ok(t < 1000 + ESPERA_NOTA_DO_COMPUTADOR_MS);
  fila.length = 0; t = 1000;
  const nunca = { agora: () => t, dormir: async (ms: number) => { t += ms; }, lerFila: async () => fila };
  assert.equal(await esperarNotaDoComputador({ paymentId: 'p1', criadaEm: 1000, notaNoComputador: true, ...nunca }), false);
  assert.ok(t >= 1000 + ESPERA_NOTA_DO_COMPUTADOR_MS && t < 1000 + ESPERA_NOTA_DO_COMPUTADOR_MS + 2000);
  // Fechamento antigo na fila, ou aparelho que não faz nota: não espera nada (como sempre foi).
  t = 10_000_000; await esperarNotaDoComputador({ paymentId: 'p1', criadaEm: 1000, notaNoComputador: true, ...nunca }); assert.equal(t, 10_000_000);
  t = 1000; assert.equal(await esperarNotaDoComputador({ paymentId: 'p1', criadaEm: 1000, notaNoComputador: false, ...nunca }), false); assert.equal(t, 1000);

  // 3. Mesma venda, itens lidos em ordens diferentes: mesma ordem na nota (senão a SEFAZ recusa a substituição, 919).
  const i = (omie_codigo: string, name: string, price_at_time: number, quantity = 1): ItemVenda => ({ quantity, price_at_time, product: { name, omie_codigo, ncm: '22030000' } });
  const itens = [i('90171', 'Long Corona', 17.9), i('90535', 'Suco', 26.9), i('90801', 'Robalo', 199.9), i('90535', 'Suco', 26.9, 2)];
  const antes = JSON.stringify(itens);
  assert.deepEqual(itensDaVenda([itens[3], itens[1], itens[0], itens[2]]), itensDaVenda(itens));
  assert.equal(JSON.stringify(itens), antes);
  assert.equal(itensDaVenda(itens).reduce((s, x) => s + x.qCom * x.vUnCom, 0).toFixed(2), '298.50');

  // 4. As travas estão ligadas nos caminhos de verdade.
  const ler = (p: string) => readFileSync(p, 'utf8');
  const retr = ler('lib/fiscal/retransmissao.ts');
  assert.ok(retr.indexOf('await notaQueJaCobreAVenda(') > 0 && retr.indexOf('await notaQueJaCobreAVenda(') < retr.indexOf('await transmitirNota('));
  assert.match(ler('app/api/fiscal/registrar-contingencia/route.ts'), /adquirir_trava_emissao[\s\S]*notaQueJaCobreAVenda/);
  assert.match(ler('lib/offline/sync.ts'), /esperarNotaDoComputador/);
  assert.match(ler('lib/api.ts'), /notaNoComputador/);
  console.log('umaNotaPorVenda: ok');
}
main().catch((e) => { console.error(e); process.exit(1); });
