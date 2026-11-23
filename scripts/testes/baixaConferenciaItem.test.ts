// rodar com: npx tsx scripts/testes/baixaConferenciaItem.test.ts
// Ticket 34 (F-08 e F-09): a baixa só é `ok` com a resposta do Estoque conferida item por item, e o `incerto` por 502, demora ou resposta incompleta é
// conferido no Estoque (GET status) e só reenviado com PROVA de que nada foi gravado. Pior erro possível: baixa em dobro no Omie.
import assert from 'node:assert/strict';
import {
  classificarItemEstoque, interpretarResposta, resultadoDeFalhaDeRede, decidirIncerto, ehIncertoConferivel, ehIncertoPorTimeout,
  aplicarDecisoesIncerto, statusDaBaixa, indicesParaReenviar,
  type ResultadoItem,
} from '../../lib/baixaEstoque';

const ENVIO = '2026-11-05T22:33:00.000Z';
const min = (m: number) => new Date(Date.parse(ENVIO) + m * 60000).toISOString();
const status = (envios: unknown[], primeiro: string | null = min(-600), ultimo: string | null = min(600)) =>
  ({ versao: 1, pedidoRef: 'p', primeiroRegistro: primeiro, ultimoRegistro: ultimo, processado: true, emAndamento: false, envios, itens: [] });
const envio = (recebidoEm: string, concluidoEm: string | null, itens: object[]) => ({ recebidoEm, concluidoEm, itens });
const com = (r: ResultadoItem): ResultadoItem => ({ ...r, enviadoEm: ENVIO });
const http502 = (codigos = ['A']) => interpretarResposta(502, null, codigos).map(com);
const timeout = (codigo = 'A') => com(resultadoDeFalhaDeRede(Object.assign(new Error('t'), { name: 'TimeoutError' }), [codigo])[0]);
const pendente = (r: object, codigo = 'A') => com(interpretarResposta(200, { resultados: [r] }, [codigo])[0]);

// ---------- F-09: item por item, ok só com a OP feita e a saída concluída ----------
const lista = interpretarResposta(200, { resultados: [
  { codigo: 'A', ok: true, op: 'criada', nCodOP: 1, baixa: 'Concluido' },
  { codigo: 'B', ok: true, op: 'sem_estrutura', baixa: 'Concluido' },
  { codigo: 'C', ok: true, op: 'criada', nCodOP: 3, baixa: 'Erro' },          // saída não concluída: o Vendas dizia ok e o ERP ficava sem a saída (17/11 e 21/11)
  { codigo: 'D', ok: true, op: 'na_fila', baixa: 'Concluido' },               // OP ainda na fila do ERP
  { codigo: 'E', ok: true, op: 'sem_estrutura', baixa: 'Sem CMC' },
], }, ['A', 'B', 'C', 'D', 'E']);
assert.deepEqual(lista.map((r) => r.status), ['ok', 'ok', 'incerto', 'incerto', 'incerto']);
assert.equal(statusDaBaixa(lista, 5), 'incerto');                // um item pendente já impede o `ok` da baixa
assert.deepEqual(indicesParaReenviar(lista, 5), []);             // e nada é reenviado sozinho
assert.equal(statusDaBaixa(lista.slice(0, 2), 2), 'ok');
// resposta mais curta que o envio: o item sem resposta nunca vira ok
const curta = interpretarResposta(200, { resultados: [{ codigo: 'A', ok: true, op: 'criada', nCodOP: 1, baixa: 'Concluido' }] }, ['A', 'B']);
assert.deepEqual(curta.map((r) => r.status), ['ok', 'incerto']);
assert.equal(curta[1].causa, 'sem_resposta');
// código diferente na mesma posição (ERP respondeu outra coisa): não confere = incerto, não ok
const trocada = interpretarResposta(200, { resultados: [{ codigo: 'Z', ok: true, op: 'criada', nCodOP: 1, baixa: 'Concluido' }] }, ['A']);
assert.equal(trocada[0].status, 'incerto');
assert.equal(trocada[0].causa, 'sem_resposta');
// resposta 200 sem lista
assert.equal(interpretarResposta(200, { ok: true }, ['A'])[0].status, 'incerto');

// ---------- quais incertos o job confere ----------
assert.ok(ehIncertoConferivel(timeout()));
assert.ok(ehIncertoConferivel(http502()[0]));                                                   // o 502 do Sertão (05/11) agora é conferido
assert.ok(ehIncertoConferivel(interpretarResposta(503, { error: 'x' }, ['A'])[0]));
assert.ok(ehIncertoConferivel(pendente({ ok: true, op: 'criada', nCodOP: 1, baixa: 'Erro' })));
// linhas antigas, gravadas antes do campo `causa` (as 3 do Sertão): reconhece pela mensagem
const legado = (erro: string): ResultadoItem => ({ codigo: 'A', status: 'incerto', retentavel: false, tentativas: 1, erro });
assert.ok(ehIncertoConferivel(legado('O Estoque respondeu HTTP 502')));
assert.ok(ehIncertoConferivel(legado('O Estoque não respondeu a tempo (pode ter processado)')));
assert.ok(ehIncertoConferivel(legado('Falha de rede no meio do envio (ECONNRESET): socket hang up')));
assert.ok(ehIncertoConferivel(legado('O envio foi interrompido (servidor reiniciou); o Estoque pode ter processado')));
// o que NÃO é conferido sozinho: o Estoque respondeu com dúvida real (OP criada sem local, OP com erro) -> é do gerente
assert.equal(ehIncertoConferivel(legado('OP criada, mas sem local de estoque para a saída')), false);
assert.equal(ehIncertoConferivel(pendente({ ok: false, op: 'erro', baixa: 'Erro', erro: 'x' })), false);
assert.equal(ehIncertoConferivel({ codigo: 'A', status: 'erro', retentavel: true, tentativas: 1, erro: 'O Estoque respondeu HTTP 502' }), false);
assert.equal(ehIncertoConferivel({ codigo: 'A', status: 'ok', retentavel: false, tentativas: 1 }), false);
assert.ok(ehIncertoPorTimeout(timeout()));                                                      // a função antiga continua valendo

// ---------- F-08: 502 -> conferido, sem duplicar ----------
// ERP processou o pedido por completo (502 veio do gateway): ok, sem reenvio
let d = decidirIncerto(http502()[0], ENVIO, status([envio(min(0.1), min(2), [{ codigo: 'A', ok: true, op: 'criada', nCodOP: 7, baixa: 'Concluido' }])]));
assert.equal(d.acao, 'ok');
// ERP registrou mas não concluiu (caiu no meio): manter, jamais reenviar
assert.equal(decidirIncerto(http502()[0], ENVIO, status([envio(min(0.1), null, [{ codigo: 'A' }])])).acao, 'manter');
// ERP processou com dúvida: manter
assert.equal(decidirIncerto(http502()[0], ENVIO, status([envio(min(0.1), min(2), [{ codigo: 'A', ok: false, nCodOP: 3, op: 'criada', baixa: 'sem local de estoque' }])])).acao, 'manter');
// o pedido nunca chegou e o ERP registrava antes e depois: erro retentável (reenvio seguro, uma vez)
d = decidirIncerto(http502()[0], ENVIO, status([]));
assert.equal(d.acao, 'erro');
assert.equal(d.acao === 'erro' && d.resultado.retentavel, true);
// sem prova de registro (ERP antigo, ou o envio é de antes de registrar): manter para sempre
assert.equal(decidirIncerto(http502()[0], ENVIO, status([], min(-2), min(600))).acao, 'manter');
assert.equal(decidirIncerto(http502()[0], ENVIO, status([], null, null)).acao, 'manter');
assert.equal(decidirIncerto(http502()[0], ENVIO, null).acao, 'manter');
// o ERP respondeu mas o registro tem 2 envios (reenvio antigo): vale o último concluído
d = decidirIncerto(http502()[0], ENVIO, status([
  envio(min(-30), min(-29), [{ codigo: 'A', ok: false, op: 'pulada', baixa: 'pulada', erro: 'sem cadastro' }]),
  envio(min(0.1), min(2), [{ codigo: 'A', ok: true, op: 'criada', nCodOP: 7, baixa: 'Concluido' }]),
]));
assert.equal(d.acao, 'ok');

// ---------- F-09: incerto por saída pendente: o ERP confirma depois, item por item ----------
const pend = () => pendente({ ok: true, op: 'criada', nCodOP: 7, baixa: 'Erro' });
// o que o ERP gravou na hora (saída Erro) e o estado atual dele (agora Concluido, o cron do ERP concluiu)
d = decidirIncerto(pend(), ENVIO, status([envio(min(0.1), min(2), [{ codigo: 'A', ok: true, op: 'criada', nCodOP: 7, baixa: 'Erro', atual: { baixa: 'Concluido' } }])]));
assert.equal(d.acao, 'ok');
assert.match(d.acao === 'ok' ? d.resultado.detalhe ?? '' : '', /Conferido sozinho no Estoque/);
// ainda em Erro no ERP: manter (continua incerto, volta a perguntar)
d = decidirIncerto(pend(), ENVIO, status([envio(min(0.1), min(2), [{ codigo: 'A', ok: true, op: 'criada', nCodOP: 7, baixa: 'Erro', atual: { baixa: 'Erro' } }])]));
assert.equal(d.acao, 'manter');
// sem `atual` (ERP antigo): vale o que ficou gravado (Erro) = manter
assert.equal(decidirIncerto(pend(), ENVIO, status([envio(min(0.1), min(2), [{ codigo: 'A', ok: true, op: 'criada', nCodOP: 7, baixa: 'Erro' }])])).acao, 'manter');
// OP na fila que o ERP concluiu depois
const filaOp = pendente({ ok: true, op: 'na_fila', baixa: 'Concluido' });
assert.equal(decidirIncerto(filaOp, ENVIO, status([envio(min(0.1), min(2), [{ codigo: 'A', ok: true, op: 'na_fila', baixa: 'Concluido', atual: { op: 'criada' } }])])).acao, 'ok');
assert.equal(decidirIncerto(filaOp, ENVIO, status([envio(min(0.1), min(2), [{ codigo: 'A', ok: true, op: 'na_fila', baixa: 'Concluido' }])])).acao, 'manter');
// NUNCA reenvia incerto por saída pendente: nem com "prova de não chegada" (o pedido chegou, a saída é que não concluiu)
assert.equal(decidirIncerto(pend(), ENVIO, status([])).acao, 'manter');
assert.equal(decidirIncerto(pend(), ENVIO, status([envio(min(0.1), min(2), [{ codigo: 'A', ok: false, op: 'pulada', baixa: 'pulada', erro: 'x' }])])).acao, 'manter');

// ---------- junção de itens: um item sem resposta segura o reenvio dos outros ----------
const dec = new Map([[0, decidirIncerto(http502(['A', 'B'])[0], ENVIO, status([])) ], [1, { acao: 'manter' as const, motivo: 'x', reverEmMin: 30 }]]);
const ap = aplicarDecisoesIncerto([http502(['A', 'B'])[0], http502(['A', 'B'])[1]], dec);
assert.equal(ap.mudou, false);                                   // reenvio do item A espera o B (mesmo envio): nada mudou
console.log('baixaConferenciaItem: ok');
