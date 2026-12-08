// rodar com: npx tsx scripts/testes/informeVersaoAparelho.test.ts
// Ticket 09: o tablet/celular avisa a própria versão na MESMA tabela do Windows (app_instances, migration 129).
// Falha ao avisar nunca atrapalha a operação: silenciosa, com tempo limite, sem esperar ninguém.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { idDoAparelho, linhaDeVersao, informarVersaoDoAparelho, iniciarInformeDeVersao } from '../../lib/informeVersaoAparelho';

async function main() {
const memoria = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };

// id do aparelho: estável entre aberturas, diferente entre aparelhos, legível no painel
{
  const a = memoria();
  const id1 = idDoAparelho(a);
  assert.match(id1, /^Android-[0-9A-F]{6}$/);
  assert.equal(idDoAparelho(a), id1, 'mesmo aparelho, mesmo id');
  assert.notEqual(idDoAparelho(memoria()), id1, 'outro aparelho, outro id');
  // sem armazenamento (modo restrito): não quebra
  const quebrado = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
  assert.match(idDoAparelho(quebrado), /^Android-[0-9A-F]{6}$/);
}

// linha gravada: exatamente as colunas que o Windows grava (nada de coluna nova)
{
  const l = linhaDeVersao({ storeId: 'L1', machine: 'Android-AB12CD', versao: '1.0.55', agora: new Date('2026-12-07T12:00:00Z') });
  assert.deepEqual(l, { store_id: 'L1', machine: 'Android-AB12CD', platform: 'android', app_version: '1.0.55', last_seen_at: '2026-12-07T12:00:00.000Z' });
}

// versão não configurada ("0.0.0-dev", vazia, lixo) não é informada: não polui o painel
{
  for (const v of [undefined, '', '0.0.0-dev', 'abc']) {
    assert.equal(linhaDeVersao({ storeId: 'L1', machine: 'M', versao: v, agora: new Date() }), null, `não informa ${JSON.stringify(v)}`);
  }
  assert.ok(linhaDeVersao({ storeId: 'L1', machine: 'M', versao: 'v1.0.55', agora: new Date() }), 'aceita v1.0.55');
  assert.equal(linhaDeVersao({ storeId: '', machine: 'M', versao: '1.0.55', agora: new Date() }), null, 'sem loja não informa');
}

// informar: faz upsert por (store_id, machine), igual ao Windows
{
  const chamadas: { caminho: string; init: { method?: string; body?: unknown; prefer?: string } }[] = [];
  const ok = await informarVersaoDoAparelho({ storeId: 'L1', versao: '1.0.55', storage: memoria(), agora: () => new Date('2026-12-07T12:00:00Z'), rest: async (caminho, init) => { chamadas.push({ caminho, init: init || {} }); return null; } });
  assert.equal(ok, true);
  assert.equal(chamadas.length, 1);
  assert.equal(chamadas[0].caminho, 'app_instances?on_conflict=store_id,machine');
  assert.equal(chamadas[0].init.method, 'POST');
  assert.equal(chamadas[0].init.prefer, 'resolution=merge-duplicates');
  const corpo = chamadas[0].init.body as Record<string, string>;
  assert.equal(corpo.platform, 'android');
  assert.equal(corpo.app_version, '1.0.55');
  assert.deepEqual(Object.keys(corpo).sort(), ['app_version', 'last_seen_at', 'machine', 'platform', 'store_id']);
}

// falha (erro, servidor sem a tabela, rede caída) é engolida: devolve false, nunca lança
{
  const r = await informarVersaoDoAparelho({ storeId: 'L1', versao: '1.0.55', storage: memoria(), rest: async () => { throw new Error('HTTP 404 em app_instances'); } });
  assert.equal(r, false);
}

// servidor que não responde: o tempo limite devolve a vez rápido, sem travar quem chamou
{
  const t0 = Date.now();
  const r = await informarVersaoDoAparelho({ storeId: 'L1', versao: '1.0.55', storage: memoria(), limiteMs: 50, rest: () => new Promise(() => { /* nunca responde */ }) });
  assert.equal(r, false);
  assert.ok(Date.now() - t0 < 1000, 'estourou o tempo limite rápido');
}

// iniciar: avisa uma vez já, repete no intervalo, para quando mandado; nunca espera a resposta
{
  let n = 0;
  const parar = iniciarInformeDeVersao({ storeId: 'L1', versao: '1.0.55', storage: memoria(), intervaloMs: 20, rest: async () => { n++; return null; } });
  assert.equal(typeof parar, 'function');
  await new Promise((r) => setTimeout(r, 90));
  parar();
  const depois = n;
  assert.ok(depois >= 3, `avisou várias vezes (${depois})`);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(n, depois, 'parou de avisar');
  // chamada devolve na hora mesmo com servidor travado
  const t0 = Date.now();
  const p2 = iniciarInformeDeVersao({ storeId: 'L1', versao: '1.0.55', storage: memoria(), rest: () => new Promise(() => {}) });
  assert.ok(Date.now() - t0 < 50);
  p2();
}

  // ligação no aparelho: no mesmo ponto do motor (login), SEM depender de "este aparelho imprime", e parado junto
  const ap = readFileSync(new URL('../../lib/impressaoDireta/aparelho.ts', import.meta.url), 'utf8');
  assert.match(ap, /iniciarInformeDeVersao\(\{ storeId, versao: versaoDoApp\(\), rest, storage: armazenamento\(\) \}\)/, 'motor do aparelho liga o informe de versão');
  assert.match(ap, /ativo\.pararInforme\(\)/, 'parar o motor para o informe');
  const iniciar = ap.slice(ap.indexOf('export function iniciarMotorDoAparelho'));
  assert.ok(iniciar.indexOf('iniciarInformeDeVersao') < iniciar.indexOf('esteAparelhoImprime(storeId)'), 'informe vem antes e fora do teste de impressão');
  // o bundle do app novo lê a versão do <meta> do build (mobile/package.json) e o Android usa o mesmo cabeçalho de sempre
  assert.match(ap, /electronApp\?\.version/, 'versão lida da ponte do Android');

  console.log('informeVersaoAparelho: OK');
}
main().catch((e) => { console.error(e); process.exit(1); });
