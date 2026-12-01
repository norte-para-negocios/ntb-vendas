// rodar com: npx tsx scripts/testes/impressaoDiretaAparelho.test.ts
// Tablet/celular imprimindo direto na impressora de rede (01/12/2026): o mesmo papel nunca sai duas vezes,
// computador tem prioridade, aparelho fora da rede da impressora devolve o trabalho, bytes iguais aos do Windows.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { toEscPos, bytesDoTrabalho, paraBase64 } from '../../lib/impressaoDireta/escpos';
import { imprimirPedidoSemInternet } from '../../lib/impressaoDireta/semInternet';
import { criarMotorAparelho, ESPERA_PC_MS, PAUSA_IMPRESSORA_MS, type DepsMotor, type ResultadoTcp } from '../../lib/impressaoDireta/motorAparelho';

const require = createRequire(import.meta.url);

// ---------------------------------------------------------------- ESC/POS igual ao do app do Windows, byte a byte
{
  const pe = require('../../desktop/electron/print-engine.js');
  const textos = ['COZINHA\nMESA 12\n2x Temaki Salmão — sem cebolinha…', 'x'.repeat(30), 'Ação Çé ºª°\r\nfim', ''];
  for (const t of textos) for (const mm of [58, 80, 48, undefined]) {
    assert.deepEqual(Buffer.from(toEscPos(t, mm)), pe.toEscPos(t, mm), `escpos diferente: ${JSON.stringify(t)} ${mm}`);
  }
  assert.equal(new TextDecoder().decode(bytesDoTrabalho({ print_mode: 'text' }, 'oi')), 'oi');
  assert.equal(new TextDecoder().decode(bytesDoTrabalho({ print_mode: 'text', bottom_margin: true }, 'oi  ')), 'oi\n\n\n.');
  assert.equal(paraBase64(Uint8Array.from([0x1b, 0x40, 0xff])), Buffer.from([0x1b, 0x40, 0xff]).toString('base64'));
}

// ---------------------------------------------------------------- servidor falso (PostgREST com o PATCH condicional)
type Job = { id: string; store_id: string; printer_config_id: string; content: string; title: string; created_at: string; status: string; printed_at?: string };
function servidorFalso(agora: () => number) {
  const db = {
    impressoras: [{ id: 'p-bar', store_id: 'L', connection_type: 'network', ip_address: '192.168.1.20', port: 9100, is_active: true, print_mode: 'raw', paper_width_mm: 80, name: 'Bar' }],
    jobs: [] as Job[],
    sinalPc: null as string | null,
  };
  const espera = () => new Promise((r) => setTimeout(r, Math.floor(Math.random() * 4)));
  const rest: DepsMotor['rest'] = async (caminho, init = {}) => {
    await espera(); // intercala os motores como na rede de verdade
    const [tabela, q = ''] = caminho.split('?');
    const p = new URLSearchParams(q);
    if (tabela === 'printer_configs') return db.impressoras.filter((x) => x.store_id === 'L');
    if (tabela === 'print_agent_status') return db.sinalPc ? [{ last_seen_at: db.sinalPc }] : [];
    if (tabela !== 'print_jobs') throw new Error(`tabela inesperada ${tabela}`);
    if ((init.method || 'GET') === 'GET') {
      const desde = Date.parse((p.get('created_at') || 'gte.1970').slice(4));
      return db.jobs.filter((j) => j.status === 'pending' && Date.parse(j.created_at) >= desde).map((j) => ({ ...j }));
    }
    // PATCH: a condição e a escrita acontecem juntas (o Postgres serializa o UPDATE ... WHERE)
    const id = (p.get('id') || '').slice(3);
    const cond = p.get('status');
    const alvo = db.jobs.filter((j) => j.id === id && (!cond || j.status === cond.slice(3)));
    for (const j of alvo) Object.assign(j, init.body as object);
    return init.prefer === 'return=representation' ? alvo.map((j) => ({ ...j })) : null;
  };
  return { db, rest, novoJob: (id: string) => db.jobs.push({ id, store_id: 'L', printer_config_id: 'p-bar', content: `PEDIDO ${id}`, title: id, created_at: new Date(agora()).toISOString(), status: 'pending' }) };
}

function impressoraFalsa() {
  const papeis: string[] = [];
  let alcancavel = true;
  let erroDepoisDeEnviar = false;
  let falhaAoMandar = false;
  const enviarTcp: DepsMotor['enviarTcp'] = async ({ bytes }): Promise<ResultadoTcp> => {
    await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 4)));
    if (!alcancavel) return { ok: false, enviou: false, conectou: false, erro: 'connect ETIMEDOUT' };
    if (falhaAoMandar) return { ok: false, enviou: false, conectou: true, erro: 'EPIPE' };
    papeis.push(new TextDecoder('latin1').decode(bytes));
    return erroDepoisDeEnviar ? { ok: false, enviou: true, erro: 'ECONNRESET' } : { ok: true, enviou: true };
  };
  return { papeis, enviarTcp, set: (o: { alcancavel?: boolean; erroDepoisDeEnviar?: boolean; falhaAoMandar?: boolean }) => { if (o.falhaAoMandar !== undefined) falhaAoMandar = o.falhaAoMandar; if (o.alcancavel !== undefined) alcancavel = o.alcancavel; if (o.erroDepoisDeEnviar !== undefined) erroDepoisDeEnviar = o.erroDepoisDeEnviar; } };
}

let relogio = Date.parse('2026-12-02T20:00:00Z');
const agora = () => relogio;

(async () => {
// 1) dois aparelhos + um "PC" (o mesmo PATCH condicional do print-engine.js) disputando 30 trabalhos: cada papel sai 1 vez
{
  const s = servidorFalso(agora);
  const imp = impressoraFalsa();
  for (let i = 0; i < 30; i++) s.novoJob(`j${i}`);
  const a = criarMotorAparelho('L', { rest: s.rest, enviarTcp: imp.enviarTcp, ligado: () => true, agora });
  const b = criarMotorAparelho('L', { rest: s.rest, enviarTcp: imp.enviarTcp, ligado: () => true, agora });
  const pc = async () => { // reserva igual a reservarJob do desktop/electron/print-engine.js
    for (const j of await s.rest('print_jobs?status=eq.pending&created_at=gte.1970-01-01T00:00:00Z') as Job[]) {
      const r = await s.rest(`print_jobs?id=eq.${j.id}&status=eq.pending`, { method: 'PATCH', body: { status: 'printing' }, prefer: 'return=representation' }) as Job[];
      if (r.length === 1) { await imp.enviarTcp({ ip: '', port: 9100, bytes: new TextEncoder().encode(j.content), timeoutMs: 1 }); await s.rest(`print_jobs?id=eq.${j.id}`, { method: 'PATCH', body: { status: 'done' } }); }
    }
  };
  await Promise.all([a.ciclo(), b.ciclo(), pc(), a.ciclo(), b.ciclo()]);
  await Promise.all([a.ciclo(), b.ciclo(), pc()]);
  const contagem = new Map<string, number>();
  for (const papel of imp.papeis) { const id = /PEDIDO (j\d+)/.exec(papel)![1]; contagem.set(id, (contagem.get(id) || 0) + 1); }
  assert.equal(contagem.size, 30, 'todo trabalho saiu');
  for (const [id, n] of contagem) assert.equal(n, 1, `${id} saiu ${n} vezes`);
  assert.ok(s.db.jobs.every((j) => j.status === 'done'));
}

// 2) computador com sinal: o aparelho espera 15 s antes de pegar; sem sinal, pega na hora
{
  const s = servidorFalso(agora);
  const imp = impressoraFalsa();
  s.db.sinalPc = new Date(agora()).toISOString();
  const m = criarMotorAparelho('L', { rest: s.rest, enviarTcp: imp.enviarTcp, ligado: () => true, agora });
  await m.atualizar();
  assert.equal(m.pcVivo(), true);
  s.novoJob('k1');
  assert.equal(await m.ciclo(), 0, 'PC vivo: aparelho não pega na hora');
  relogio += ESPERA_PC_MS - 1000;
  assert.equal(await m.ciclo(), 0);
  relogio += 2000;
  assert.equal(await m.ciclo(), 1, 'PC não pegou em 15 s: aparelho imprime');
  // PC parou de dar sinal (valor não muda por 75 s): aparelho volta a imprimir na hora
  relogio += 80_000;
  await m.atualizar();
  assert.equal(m.pcVivo(), false);
  s.novoJob('k2');
  assert.equal(await m.ciclo(), 1);
}

// 3) aparelho fora da rede da impressora: devolve o trabalho (outro imprime), pausa 60 s, sem rajada na 9100
{
  const s = servidorFalso(agora);
  const longe = impressoraFalsa(); longe.set({ alcancavel: false });
  const perto = impressoraFalsa();
  let tentativas = 0;
  const m = criarMotorAparelho('L', { rest: s.rest, enviarTcp: async (o) => { tentativas++; return longe.enviarTcp(o); }, ligado: () => true, agora });
  s.novoJob('n1'); s.novoJob('n2');
  assert.equal(await m.ciclo(), 0);
  assert.equal(tentativas, 1, 'uma tentativa só, a impressora entrou em pausa');
  assert.ok(s.db.jobs.every((j) => j.status === 'pending'), 'devolvido à fila');
  assert.equal(m.estado.ultimoErro?.erro, 'connect ETIMEDOUT');
  await m.ciclo(); await m.ciclo();
  assert.equal(tentativas, 1, 'pausa respeitada');
  const outro = criarMotorAparelho('L', { rest: s.rest, enviarTcp: perto.enviarTcp, ligado: () => true, agora });
  assert.equal(await outro.ciclo(), 2, 'quem alcança imprime os dois');
  relogio += PAUSA_IMPRESSORA_MS + 1;
  s.novoJob('n3');
  await m.ciclo();
  assert.equal(tentativas, 2, 'passada a pausa, tenta de novo');
  relogio += PAUSA_IMPRESSORA_MS + 1;
  await m.ciclo();
  assert.equal(tentativas, 2, '2ª falha seguida: folga de 2 min');
  relogio += PAUSA_IMPRESSORA_MS + 1;
  await m.ciclo();
  assert.equal(tentativas, 3);
  assert.equal(outro.ciclo !== undefined && (await outro.ciclo()), 1, 'n3 sai uma vez, pelo que alcança');
  assert.equal(perto.papeis.length, 3);
  assert.equal(longe.papeis.length, 0);
}

// 3b) conectou e falhou ao mandar: erro visível, nunca repete nem devolve
{
  const s = servidorFalso(agora);
  const imp = impressoraFalsa(); imp.set({ falhaAoMandar: true });
  const m = criarMotorAparelho('L', { rest: s.rest, enviarTcp: imp.enviarTcp, ligado: () => true, agora });
  s.novoJob('f1');
  assert.equal(await m.ciclo(), 0);
  assert.equal(s.db.jobs[0].status, 'error');
}

// 4) erro DEPOIS de enviar os bytes = impresso, nunca repete
{
  const s = servidorFalso(agora);
  const imp = impressoraFalsa(); imp.set({ erroDepoisDeEnviar: true });
  const m = criarMotorAparelho('L', { rest: s.rest, enviarTcp: imp.enviarTcp, ligado: () => true, agora });
  s.novoJob('e1');
  assert.equal(await m.ciclo(), 1);
  await m.ciclo();
  assert.equal(imp.papeis.length, 1);
  assert.equal(s.db.jobs[0].status, 'done');
}

// 5) desligado (loja ou aparelho), trabalho velho, PDF: nada sai
{
  const s = servidorFalso(agora);
  const imp = impressoraFalsa();
  let ligado = false;
  const m = criarMotorAparelho('L', { rest: s.rest, enviarTcp: imp.enviarTcp, ligado: () => ligado, agora });
  s.novoJob('d1');
  assert.equal(await m.ciclo(), 0);
  assert.equal(s.db.jobs[0].status, 'pending');
  ligado = true;
  s.db.jobs[0].created_at = new Date(agora() - 31 * 60 * 1000).toISOString();
  s.novoJob('d2'); s.db.jobs[1].content = '@@PDF@@https://x/cupom.pdf';
  assert.equal(await m.ciclo(), 0);
  assert.equal(imp.papeis.length, 0);
}

// 6) print-agent: a reserva só vale se o trabalho ainda estava pendente
{
  const { reservarJob } = require('../../print-agent/reserva.js');
  const linhas: { id: string; status: string }[] = [{ id: 'z', status: 'pending' }];
  const fakeSupabase = {
    from: () => {
      let campos: Record<string, string> = {}; const f: Record<string, string> = {};
      const q = {
        update(c: Record<string, string>) { campos = c; return q; },
        eq(k: string, v: string) { f[k] = v; return q; },
        async select() { const alvo = linhas.filter((l) => Object.entries(f).every(([k, v]) => (l as Record<string, string>)[k] === v)); alvo.forEach((l) => Object.assign(l, campos)); return { data: alvo, error: null }; },
      };
      return q;
    },
  };
  assert.equal(await reservarJob(fakeSupabase, 'z'), true);
  assert.equal(await reservarJob(fakeSupabase, 'z'), false, 'segunda reserva do mesmo trabalho não imprime');
}

// 8) rede local, buraco dos 2 PCs: o celular mandou ao PC A (resposta perdida) e depois ao B com ja=[A]
{
  const { separarPedidosDoCelular } = require('../../desktop/electron/lan-peer.js');
  const t0 = 1_000_000;
  const pedido = { id: 'cel-1', tickets: [], em: t0, ja: ['A'] };
  const semJa = { id: 'cel-2', tickets: [], em: t0, ja: [] };
  // A tem o pedido: B não imprime
  let r = separarPedidosDoCelular([pedido, semJa], new Map([['A', { celularIds: ['cel-1'], em: t0 + 900 }]]), t0 + 1000);
  assert.deepEqual(r.prontos.map((x: { id: string }) => x.id), ['cel-2']);
  assert.deepEqual(r.deOutro, ['cel-1']);
  // leitura de A ainda é anterior ao pedido chegar em B: espera
  r = separarPedidosDoCelular([pedido], new Map([['A', { celularIds: [], em: t0 - 500 }]]), t0 + 1000);
  assert.deepEqual(r.prontos, []);
  // leitura nova de A sem o pedido: B imprime
  r = separarPedidosDoCelular([pedido], new Map([['A', { celularIds: [], em: t0 + 800 }]]), t0 + 1000);
  assert.deepEqual(r.prontos.map((x: { id: string }) => x.id), ['cel-1']);
  // A sumiu da rede: depois de 4 s, B imprime
  assert.equal(separarPedidosDoCelular([pedido], new Map(), t0 + 3000).prontos.length, 0);
  assert.equal(separarPedidosDoCelular([pedido], new Map(), t0 + 4500).prontos.length, 1);
}

console.log('OK impressaoDiretaAparelho');
})().catch((e) => { console.error(e); process.exit(1); });

// 7) sem internet: Android tenta o computador primeiro; direto só se nenhum computador aceitar; Windows direto; navegador só PC
(async () => {
  const ordem: string[] = [];
  const base = (pcAceita: boolean) => ({
    tickets: ['a', 'b'],
    direto: async (t: string) => { ordem.push(`direto:${t}`); return 1; },
    peloComputador: async () => { ordem.push('pc'); return pcAceita; },
  });
  assert.deepEqual(await imprimirPedidoSemInternet({ plataforma: 'android', ...base(true) }), { impressas: 0, peloComputador: true });
  assert.deepEqual(ordem.splice(0), ['pc'], 'PC aceitou: aparelho não imprime');
  assert.deepEqual(await imprimirPedidoSemInternet({ plataforma: 'android', ...base(false) }), { impressas: 2, peloComputador: false });
  assert.deepEqual(ordem.splice(0), ['pc', 'direto:a', 'direto:b']);
  assert.deepEqual(await imprimirPedidoSemInternet({ plataforma: 'windows', ...base(true) }), { impressas: 2, peloComputador: false });
  assert.deepEqual(ordem.splice(0), ['direto:a', 'direto:b']);
  assert.deepEqual(await imprimirPedidoSemInternet({ plataforma: 'navegador', ...base(false) }), { impressas: 0, peloComputador: false });
  assert.deepEqual(ordem.splice(0), ['pc']);
  console.log('OK impressaoDiretaAparelho (sem internet)');
})().catch((e) => { console.error(e); process.exit(1); });

// 9) PC: impressora que recebe os bytes mas demora a fechar não pode virar "pode repetir" (papel 2x)
(async () => {
  const net = require('node:net');
  const pe = require('../../desktop/electron/print-engine.js');
  let recebidos = 0;
  const srv = net.createServer((sock: import('node:net').Socket) => { sock.on('data', () => { recebidos++; }); /* nunca fecha */ setTimeout(() => sock.destroy(), 5600); });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', () => ok()));
  const porta = srv.address().port;
  await pe.printDirectNetwork('127.0.0.1', porta, 'PEDIDO lento', true, 80); // resolve (impresso), não rejeita
  assert.equal(recebidos >= 1, true);
  srv.close();
  // sem rota/recusada: rejeita marcando semConexao (o motor devolve à fila em vez de virar erro)
  const err = await pe.printDirectNetwork('127.0.0.1', porta, 'x', true, 80).then(() => null, (e: { semConexao?: boolean }) => e);
  assert.equal(err?.semConexao, true);
  assert.deepEqual([1, 2, 3, 4].map(pe.folgaDaImpressora), [60000, 120000, 240000, 300000]);
  console.log('OK impressaoDiretaAparelho (PC fecha devagar)');
})().catch((e) => { console.error(e); process.exit(1); });
