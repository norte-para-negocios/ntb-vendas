// rodar com: npx tsx scripts/testes/versoesPorLoja.test.ts
import assert from 'node:assert/strict';
import { AVISO_ANDROID_PARCIAL, compararVersoes, montarPainelVersoes, rotuloQuemSegura } from '../../lib/versoesPorLoja';
import { ANDROID_MAIS_NOVA, ANDROID_MANUAL, WINDOWS_PISO_CONHECIDO } from '../../lib/versoes-android-manual';

// semver numérico, não texto: 1.2.121 > 1.2.99
assert.equal(compararVersoes('1.2.121', '1.2.99'), 1);
assert.equal(compararVersoes('1.2.9', '1.2.10'), -1);
assert.equal(compararVersoes('1.2.121', '1.2.121'), 0);
assert.equal(compararVersoes('1.2', '1.2.0'), 0);
assert.equal(compararVersoes('v1.2.121', '1.2.121'), 0);

const agora = new Date('2026-12-07T15:00:00Z');
const lojas = [
  { id: 'joy', name: 'Joy Sushi Bar', slug: 'joy', is_active: true },
  { id: 'sertao', name: 'Sertão', slug: 'sertao', is_active: true },
  { id: 'odara', name: 'ODARA', slug: 'odara', is_active: true },
  { id: 'vazia', name: 'Sem sinal', slug: 'vazia', is_active: true },
  { id: 'velha', name: 'Fechada', slug: 'velha', is_active: false },
];
const inst = (store_id: string, machine: string, app_version: string, last_seen_at: string, platform = 'windows') =>
  ({ store_id, machine, platform, app_version, last_seen_at });
const instancias = [
  inst('joy', 'NTBPC01', '1.2.121', '2026-12-07T14:59:00Z'),
  inst('joy', 'NTBPC02', '1.2.121', '2026-12-07T14:50:00Z'),
  inst('sertao', 'CAIXA', '1.2.121', '2026-12-07T14:58:00Z'),
  inst('sertao', 'BALCAO', '1.2.115', '2026-12-05T10:00:00Z'),
  inst('odara', 'PC1', '1.2.121', '2026-12-07T14:00:00Z'),
  inst('fantasma', 'X', '1.0.0', '2026-12-07T14:00:00Z'), // loja que não existe: ignorada
];

const p = montarPainelVersoes({ lojas, instancias, agora });
assert.equal(p.windowsMaisNova, '1.2.121');
assert.equal(p.androidMaisNova, ANDROID_MAIS_NOVA);
assert.equal(p.lojas.length, 5);

const joy = p.lojas.find((l) => l.id === 'joy')!;
assert.equal(joy.dispositivos.length, 2);
assert.ok(joy.dispositivos.every((d) => d.situacao === 'atual'));
assert.equal(joy.atrasados, 0);

const sertao = p.lojas.find((l) => l.id === 'sertao')!;
const balcao = sertao.dispositivos.find((d) => d.maquina === 'BALCAO')!;
assert.equal(balcao.situacao, 'atrasado');
assert.equal(sertao.atrasados, 1);
assert.equal(sertao.dispositivos[0].maquina, 'BALCAO', 'atrasados primeiro');

// "visto há" calculado pelo relógio passado, não pelo do computador da loja
assert.equal(joy.dispositivos.find((d) => d.maquina === 'NTBPC01')!.vistoHaMin, 1);

// loja sem nenhum computador registrado: mostrada, sem inventar versão
const vazia = p.lojas.find((l) => l.id === 'vazia')!;
assert.equal(vazia.dispositivos.length, 0);

// Android: sem confirmação manual da loja = "a confirmar"
assert.equal(joy.android.situacao, 'a_confirmar');
assert.equal(joy.android.versao, null);

// totais
assert.equal(p.totalAtrasados, 1);
assert.equal(p.lojasComAtraso, 1);

// lojas inativas por último
assert.equal(p.lojas[p.lojas.length - 1].id, 'velha');

// Android manual: atual, atrasado e a confirmar
const p2 = montarPainelVersoes({
  lojas, instancias: [], agora,
  androidManual: { joy: { versao: '1.0.54', confirmadoEm: '2026-12-07' }, sertao: { versao: '1.0.50', confirmadoEm: '2026-12-01' } },
  androidMaisNova: '1.0.54',
});
assert.equal(p2.lojas.find((l) => l.id === 'joy')!.android.situacao, 'atual');
const s2 = p2.lojas.find((l) => l.id === 'sertao')!;
assert.equal(s2.android.situacao, 'atrasado');
assert.equal(s2.atrasados, 1);
assert.equal(p2.lojas.find((l) => l.id === 'odara')!.android.situacao, 'a_confirmar');

// versão mais nova nunca fica abaixo do piso conhecido, mesmo sem dados
assert.equal(p2.windowsMaisNova, WINDOWS_PISO_CONHECIDO);
// registro com versão ilegível não derruba a página
const p3 = montarPainelVersoes({ lojas, instancias: [inst('joy', 'M', '', '2026-12-07T14:00:00Z'), inst('joy', 'N', 'abc', 'data-ruim')], agora });
assert.equal(p3.lojas.find((l) => l.id === 'joy')!.dispositivos.length, 2);
assert.ok(p3.lojas.find((l) => l.id === 'joy')!.dispositivos.every((d) => d.situacao === 'desconhecida'));

// ---- Ticket 09: Android que se registra sozinho em app_instances (platform 'android')
{
  const ins = [
    inst('joy', 'NTBPC01', '1.2.121', '2026-12-07T14:59:00Z'),
    inst('joy', 'Android-AB12CD', '1.0.54', '2026-12-07T14:58:00Z', 'android'),
    inst('joy', 'Android-EF34AB', '1.0.50', '2026-12-07T14:30:00Z', 'android'),
    inst('fantasma', 'Android-999999', '1.0.99', '2026-12-07T14:59:00Z', 'android'),
  ];
  const pa = montarPainelVersoes({ lojas, instancias: ins, agora, androidManual: { odara: { versao: '1.0.54', confirmadoEm: '2026-12-07' }, joy: { versao: '1.0.10', confirmadoEm: '2026-11-01' } }, androidMaisNova: '1.0.54' });
  const j = pa.lojas.find((l) => l.id === 'joy')!;
  // aparelho Android não vira "computador" nem entra na conta do Windows
  assert.equal(j.dispositivos.length, 1);
  assert.equal(j.dispositivos[0].maquina, 'NTBPC01');
  assert.equal(j.aparelhosAndroid.length, 2);
  assert.equal(j.aparelhosAndroid[0].maquina, 'Android-EF34AB', 'atrasado primeiro');
  assert.equal(j.aparelhosAndroid[0].situacao, 'atrasado');
  assert.equal(j.aparelhosAndroid[1].situacao, 'atual');
  assert.equal(j.aparelhosAndroid[1].vistoHaMin, 2);
  // o que o aparelho informa vale mais que a lista manual: a manual (1.0.10, atrasada) é ignorada nessa loja
  assert.equal(j.android.situacao, 'informado');
  // achado 4: só parte dos tablets informa (o 1.0.54 não informa): o aviso "a confirmar" continua, com o texto combinado
  assert.equal(j.android.aviso, AVISO_ANDROID_PARCIAL);
  assert.equal(AVISO_ANDROID_PARCIAL, 'a confirmar: só os aparelhos listados foram conferidos; o 1.0.54 não informa');
  assert.equal(j.atrasados, 1);
  // loja sem Android registrado continua usando a lista manual como alternativa
  const o = pa.lojas.find((l) => l.id === 'odara')!;
  assert.equal(o.aparelhosAndroid.length, 0);
  assert.equal(o.android.situacao, 'atual');
  assert.equal(o.android.versao, '1.0.54');
  assert.equal(o.android.aviso, null, 'sem aparelho informando, vale a lista manual: sem o aviso de parcial');
  // sem nada: a confirmar
  assert.equal(pa.lojas.find((l) => l.id === 'vazia')!.android.situacao, 'a_confirmar');
  assert.equal(pa.androidMaisNova, '1.0.54');
  assert.equal(pa.windowsMaisNova, '1.2.121', 'Android não mexe na conta do Windows');
  // Android mais novo = o maior entre o publicado conhecido e o que os aparelhos informam; 1.0.54 vira atrasado
  const pb = montarPainelVersoes({ lojas, agora, androidMaisNova: '1.0.54', instancias: [...ins, inst('sertao', 'Android-111111', '1.0.55', '2026-12-07T14:59:00Z', 'android')] });
  assert.equal(pb.androidMaisNova, '1.0.55');
  assert.equal(pb.lojas.find((l) => l.id === 'joy')!.aparelhosAndroid.every((d) => d.situacao === 'atrasado'), true);
  assert.equal(pb.lojas.find((l) => l.id === 'sertao')!.atrasados, 0);
  // linha de Android com versão ilegível não derruba nem vira "atrasada"
  const pc = montarPainelVersoes({ lojas, agora, instancias: [inst('joy', 'Android-000000', 'x', '2026-12-07T14:59:00Z', 'android')] });
  assert.equal(pc.lojas.find((l) => l.id === 'joy')!.aparelhosAndroid[0].situacao, 'desconhecida');
}

// Achado 2 (revisão): o painel diz QUAL máquina/loja segura a publicação
{
  const ins = [
    inst('joy', 'NTBPC01', '1.2.121', '2026-12-07T14:59:00Z'),
    inst('odara', 'PC-SALAO', '1.2.120', '2026-12-04T15:00:00Z'),
    inst('velha', 'PC-ANTIGO', '1.0.1', '2026-10-01T15:00:00Z'), // loja inativa: não segura nada
    inst('joy', 'Android-EF34AB', '1.0.50', '2026-12-07T14:30:00Z', 'android'),
  ];
  const q = montarPainelVersoes({ lojas, instancias: ins, agora, androidMaisNova: '1.0.54' });
  assert.deepEqual(q.seguram.map((s) => `${s.loja}|${s.maquina}|${s.versao}`), ['Joy Sushi Bar|Android-EF34AB|1.0.50', 'ODARA|PC-SALAO|1.2.120']);
  assert.equal(rotuloQuemSegura(q.seguram[1]), 'ODARA (PC-SALAO): 1.2.120 visto em 04/12, atrás da 1.2.121');
  assert.equal(rotuloQuemSegura(q.seguram[0]), 'Joy Sushi Bar (Android-EF34AB): 1.0.50 visto em 07/12, atrás da 1.0.54');
  // Android pela lista manual atrasada também segura, com a data da confirmação
  const m = montarPainelVersoes({ lojas, instancias: [], agora, androidMaisNova: '1.0.54', androidManual: { sertao: { versao: '1.0.50', confirmadoEm: '2026-12-01' } } });
  assert.equal(m.seguram.length, 1);
  assert.equal(rotuloQuemSegura(m.seguram[0]), 'Sertão (tablets/celulares, lista manual): 1.0.50 confirmado em 01/12, atrás da 1.0.54');
  // virada de dia: 02:30 UTC de 05/12 ainda é 04/12 em São Paulo
  const v = montarPainelVersoes({ lojas, instancias: [inst('odara', 'X', '1.2.1', '2026-12-05T02:30:00Z'), inst('joy', 'Y', '1.2.121', '2026-12-07T14:59:00Z')], agora });
  assert.match(rotuloQuemSegura(v.seguram[0]), /visto em 04\/12/);
  // todos em dia: ninguém segura
  assert.equal(montarPainelVersoes({ lojas, instancias: [inst('joy', 'A', '1.2.121', '2026-12-07T14:59:00Z')], agora }).seguram.length, 0);
}

// a lista manual versionada nunca afirma loja que não conhecemos
for (const v of Object.values(ANDROID_MANUAL)) assert.ok(v.confirmadoEm, 'toda entrada manual tem data de confirmação');
console.log('versoesPorLoja: OK');
