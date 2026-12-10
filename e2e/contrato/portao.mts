// PORTÃO DE MIGRATION (ticket 04): antes de qualquer migration ir para a produção, prova que o app que está na loja continua fazendo tudo igual.
//   npx tsx e2e/contrato/portao.mts <migration.sql> [--versoes=contratos/versoes-em-loja.json] [--android=manual|nenhum] [--volta[=arquivo.sql]]
//        [--so=<rotulo>] [--sem-antiga] [--sem-app-antigo] [--permitir-sem-contrato] [--estrito-valor] [--relatorio=arquivo.json]
// Para cada versão em loja (Windows: lista no formato de app_instances; Android: lib/versoes-android-manual.ts) e cada roteiro do contrato dela:
//   1) sessão nova: restaura o banco de hoje, aplica a migration e repete TODAS as chamadas;
//   2) sessão antiga: restaura, repete o começo (os logins), aplica a migration e repete o resto com as sessões abertas antes dela;
//   3) com --volta: aplica a migration e o plano de volta e repete tudo de novo (o plano de volta tem de devolver o app ao normal);
//   4) confere no catálogo que cada função/argumento que o app usa continua existindo e com permissão da chave anon.
//   0) o banco de prova é o instantâneo do backup noturno DA PRODUÇÃO (e2e/contrato/banco.sh refazer), de no máximo 24 h: sem registro, de outra origem ou velho, recusa (saída 2).
//      O backup usado (nome, data) vai para o texto e para o relatório JSON ("instantaneo"), e dali para o recibo PASSOU.
// Sai 0 = PASSOU, 1 = REPROVOU, 2 = recusou rodar. Só 127.0.0.1, na cópia local; nunca toca a produção.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import type { Chamada } from './contrato.ts'
import { verificarTravaLocal } from '../robo/trava.ts'
import { lerEnvLocal, valorEnv } from '../robo/base.ts'
import { segredosDosLogins } from './gravador.ts'
import { executar, type Ambiente } from './executor.ts'
import {
  lerArquivoVersoes, versoesAndroid, caminhosDoContrato, pontoDeCorte, chamadasComSessaoAntiga, assinaturasDoContrato, avaliarAssinatura,
  montarRelatorio, achadosSemContrato, numeroDaMigration, extrairPlanoDeVolta, validarInstantaneo, type Instantaneo, type Achado, type LinhaPg, type VersaoEmLoja, type Modo,
} from './portao.ts'
import { ANDROID_MANUAL, ANDROID_MAIS_NOVA } from '../../lib/versoes-android-manual.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
const BANCO_SH = path.join(import.meta.dirname, 'banco.sh')
const recusa = (m: string): never => { console.error(`PORTÃO RECUSOU RODAR: ${m}`); process.exit(2) }
const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=')
const flag = (n: string) => process.argv.includes(`--${n}`)

const trava = verificarTravaLocal(RAIZ)
if (!trava.ok) recusa(trava.motivo)
const migrationArg = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? recusa('informe o arquivo da migration (.sql)')
const migration = path.resolve(migrationArg)
if (!fs.existsSync(migration)) recusa(`não achei ${migration}`)
const ANON = valorEnv(lerEnvLocal(RAIZ) ?? '', 'NEXT_PUBLIC_SUPABASE_ANON_KEY') ?? recusa('.env.local sem NEXT_PUBLIC_SUPABASE_ANON_KEY')
const rev: Record<string, string> = Object.fromEntries(Object.entries(segredosDosLogins(RAIZ)).map(([v, k]) => [k, v]))
const amb: Ambiente = { anon: ANON, marcaParaValor: rev, estrito: flag('estrito-valor') }

// ---------- banco de prova: tem de ser a produção de ontem à noite, não uma foto velha ----------
function lerInstantaneo(): Instantaneo {
  let bruto = ''
  try { bruto = execFileSync(BANCO_SH, ['instantaneo'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() } catch (e: any) {
    return recusa(`não consegui ler o registro do banco de prova: ${String(e.stdout ?? '').trim() || String(e.stderr ?? '').trim() || e.message}`)
  }
  let j: Instantaneo | null = null
  try { j = bruto ? JSON.parse(bruto) : null } catch { /* registro ilegível = sem registro */ }
  const problemas = validarInstantaneo(j)
  if (problemas.length) return recusa(`banco de prova não vale:\n${problemas.map((x) => '  - ' + x).join('\n')}`)
  return j as Instantaneo
}
const instantaneo = lerInstantaneo()

// ---------- o banco local é UM só: nada mais pode estar usando enquanto o portão restaura e aplica ----------
// (em 07/12 dois robôs restauraram ao mesmo tempo: "database ntb_vendas already exists" e resultados trocados). Recusa em vez de dar resultado falso.
const lock = path.join('/tmp', 'ntb-vendas-banco.lock')
try { fs.mkdirSync(lock) } catch {
  const dono = Number(fs.existsSync(path.join(lock, 'pid')) ? fs.readFileSync(path.join(lock, 'pid'), 'utf8') : 0)
  let vivo = false; try { process.kill(dono, 0); vivo = dono > 0 } catch { /* morto */ }
  if (vivo) recusa(`outro portão (pid ${dono}) está usando o banco local`)
  fs.rmSync(lock, { recursive: true, force: true }); fs.mkdirSync(lock)
}
fs.writeFileSync(path.join(lock, 'pid'), String(process.pid))
process.on('exit', () => fs.rmSync(lock, { recursive: true, force: true }))
const outros = execFileSync('/bin/ps', ['-axo', 'pid,command'], { encoding: 'utf8' }).split('\n')
  .filter((l) => /e2e\/(contrato|robo)\/[\w-]+\.mts|contrato\/banco\.sh|contrato\/gravar\.sh/.test(l) && !/portao\.mts|-servidor\.mts/.test(l) && !l.includes(`${process.pid} `))
if (outros.length) recusa(`outro robô está usando o banco local (restaurar em paralelo dá resultado falso). Espere terminar:\n${outros.map((l) => '  ' + l.trim().slice(0, 140)).join('\n')}`)

// ---------- versões em loja ----------
const arquivoVersoes = path.resolve(arg('versoes') ?? path.join(RAIZ, 'contratos', 'versoes-em-loja.json'))
if (!fs.existsSync(arquivoVersoes)) recusa(`lista de versões em loja não encontrada: ${arquivoVersoes} (formato de app_instances: [{"platform":"windows","app_version":"1.2.121","loja":"Joy"}])`)
const lista = lerArquivoVersoes(JSON.parse(fs.readFileSync(arquivoVersoes, 'utf8')))
const versoes: VersaoEmLoja[] = lista.versoes
// A lista simulada serve só para provar o portão; quem publica de verdade (scripts/publicar-migration.sh) recusa qualquer fonte que não seja app_instances.
if (lista.fonte !== 'app_instances') console.log(`AVISO: lista de versões em loja com fonte "${lista.fonte}"${lista.geradoEm ? ` (gerada em ${lista.geradoEm})` : ''}: NÃO vale para publicar. Gere a de verdade com scripts/portao/exportar-versoes-em-loja.sh.`)
else if (lista.geradoEm) console.log(`Versões em loja: fonte app_instances, gerada em ${lista.geradoEm}`)
const modoAndroid = arg('android') ?? 'manual'
if (modoAndroid === 'manual') versoes.push(...versoesAndroid(ANDROID_MANUAL, ANDROID_MAIS_NOVA).filter((a) => !versoes.some((v) => v.plataforma === 'android' && v.versao === a.versao)))
else if (modoAndroid !== 'nenhum') recusa('--android aceita manual ou nenhum')

// ---------- banco ----------
const banco = (...a: string[]) => execFileSync(BANCO_SH, a, { stdio: 'pipe', encoding: 'utf8' })
const sql = (q: string) => execFileSync(BANCO_SH, ['consultar'], { input: q, encoding: 'utf8', maxBuffer: 64 << 20 })
const arqVolta = (() => {
  if (!flag('volta') && arg('volta') === undefined) return null
  const dado = arg('volta')
  if (dado) return path.resolve(dado)
  const n = numeroDaMigration(migration)
  const doRollbacks = n && path.join(RAIZ, 'supabase', 'rollbacks', `${n}_voltar.sql`)
  if (doRollbacks && fs.existsSync(doRollbacks)) return doRollbacks
  const comentado = extrairPlanoDeVolta(fs.readFileSync(migration, 'utf8'))
  if (!comentado) return recusa('--volta pedido, mas não há supabase/rollbacks/NNN_voltar.sql nem bloco "PLANO DE VOLTA" na migration')
  const tmp = path.join(RAIZ, '.local-data', 'portao-volta.sql'); fs.mkdirSync(path.dirname(tmp), { recursive: true }); fs.writeFileSync(tmp, comentado)
  return tmp
})()

function catalogo(nomes: string[]): LinhaPg[] {
  if (nomes.some((n) => !/^[a-z0-9_]+$/i.test(n))) recusa('nome de função estranho no contrato')
  const lista = nomes.map((n) => `'${n}'`).join(',')
  const q = `select coalesce(json_agg(json_build_object('nome',p.proname,'args',coalesce(p.proargnames,'{}'::text[]),'modos',p.proargmodes::text::text[],'comPadrao',p.pronargdefaults,'anon',has_function_privilege('anon',p.oid,'execute'))),'[]'::json)
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in (${lista});`
  return JSON.parse(sql(q).trim() || '[]')
}

// ---------- carregar contratos ----------
type Roteiro = { rotulo: string; chamadas: Chamada[] }
const achados: Achado[] = []
const contratos: { v: VersaoEmLoja; roteiros: Roteiro[] }[] = []
const existeContrato = (f: string) => fs.existsSync(path.join(RAIZ, 'contratos', f))
const semContrato = achadosSemContrato(versoes, existeContrato)
if (flag('permitir-sem-contrato')) for (const a of semContrato) console.log(`AVISO: ${a.versao.plataforma} ${a.versao.versao} sem contrato; NÃO foi provada. (${a.detalhe})`)
else achados.push(...semContrato)
for (const v of versoes) {
  const achou = caminhosDoContrato(v).map((f) => path.join(RAIZ, 'contratos', f)).find((f) => fs.existsSync(f))
  if (!achou) continue
  const c = JSON.parse(fs.readFileSync(achou, 'utf8'))
  contratos.push({ v, roteiros: (c.roteiros as Roteiro[]).filter((r) => !arg('so') || r.rotulo === arg('so')) })
}

const nomes = [...new Set(contratos.flatMap((c) => c.roteiros.flatMap((r) => r.chamadas.filter((x) => x.tipo === 'rpc').map((x) => x.nome))))]
let chamadasTotal = 0; let comAntiga = 0; let melhoras = 0

function registrar(v: VersaoEmLoja, rotulo: string, modo: Modo, res: Awaited<ReturnType<typeof executar>>, desde = 0) {
  for (const r of res) {
    if (r.i < desde) continue
    if (r.diag.tipo === 'melhorou') { if (modo === 'nova') melhoras++; continue }
    if (r.diag.tipo === 'quebrou') achados.push({ versao: v, roteiro: rotulo, i: r.i, nome: r.nome, modo, categoria: r.diag.categoria!, detalhe: r.diag.detalhe })
  }
}

console.log(`Migration: ${path.relative(RAIZ, migration)}${arqVolta ? ` (com plano de volta: ${path.relative(RAIZ, arqVolta)})` : ''}`)
// 0) catálogo: antes e depois
let antesCat: LinhaPg[] = []; let depoisCat: LinhaPg[] = []
if (contratos.length) {
  banco('restaurar'); antesCat = catalogo(nomes)
  banco('aplicar', migration); depoisCat = catalogo(nomes)
  for (const { v, roteiros } of contratos) {
    for (const s of assinaturasDoContrato(roteiros.flatMap((r) => r.chamadas))) {
      if (avaliarAssinatura(antesCat, s.nome, s.chaves).estado !== 'ok') continue // já não servia antes: não é efeito da migration
      const dep = avaliarAssinatura(depoisCat, s.nome, s.chaves)
      if (dep.estado !== 'ok') achados.push({ versao: v, roteiro: '(catálogo)', i: -1, nome: s.nome, modo: 'catalogo', categoria: dep.estado === 'funcao_sumida' ? 'funcao_sumida' : dep.estado === 'sem_grant' ? 'sem_grant' : 'assinatura_mudou', detalhe: `${dep.detalhe} (app manda: ${s.chaves.join(', ') || 'nenhum argumento'})` })
    }
  }
}

for (const { v, roteiros } of contratos) {
  for (const r of roteiros) {
    const cs = r.chamadas
    // 1) sessão nova
    banco('restaurar'); banco('aplicar', migration)
    const nova = await executar(cs, 0, cs.length, [], amb)
    chamadasTotal += nova.length; registrar(v, r.rotulo, 'nova', nova)
    console.log(`  ${v.plataforma} ${v.versao} | ${r.rotulo} | sessão nova: ${nova.filter((x) => x.diag.tipo === 'ok' || x.diag.tipo === 'melhorou').length}/${nova.length} iguais`)
    // 2) sessão antiga
    if (!flag('sem-antiga')) {
      const corte = pontoDeCorte(cs); const antigas = new Set(chamadasComSessaoAntiga(cs, corte))
      if (!corte || !antigas.size) console.log(`  AVISO ${r.rotulo}: sem chamada com sessão aberta antes do corte; a prova de sessão antiga não cobre este roteiro`)
      else {
        banco('restaurar')
        const respostas: unknown[] = []
        await executar(cs, 0, corte, respostas, amb) // começo (logins) ainda no banco de hoje
        banco('aplicar', migration)
        const resto = await executar(cs, corte, cs.length, respostas, amb)
        comAntiga += resto.filter((x) => antigas.has(x.i)).length
        // só vale como "sessão antiga" a chamada que realmente usa a sessão antiga; as outras já foram provadas no passo 1
        registrar(v, r.rotulo, 'antiga', resto.filter((x) => antigas.has(x.i)))
        console.log(`  ${v.plataforma} ${v.versao} | ${r.rotulo} | sessão aberta antes da migration: ${resto.filter((x) => antigas.has(x.i) && x.diag.tipo !== 'quebrou').length}/${[...antigas].filter((i) => resto.some((x) => x.i === i)).length} iguais (corte na chamada #${corte})`)
      }
    }
    // 2b) aparelho que ainda está no app ANTERIOR (nunca manda p_token/p_prova): só faz as chamadas de reserva, sem token. É o caso da 198 de 01/12.
    if (!flag('sem-app-antigo')) {
      banco('restaurar'); banco('aplicar', migration)
      const ant = await executar(cs, 0, cs.length, [], { ...amb, appAntigo: true })
      chamadasTotal += ant.length; registrar(v, r.rotulo, 'app_antigo', ant)
      console.log(`  ${v.plataforma} ${v.versao} | ${r.rotulo} | aparelho no app anterior (sem token): ${ant.filter((x) => x.diag.tipo !== 'quebrou').length}/${ant.length} iguais`)
    }
    // 3) plano de volta
    if (arqVolta) {
      banco('restaurar'); banco('aplicar', migration); banco('aplicar', arqVolta)
      const volta = await executar(cs, 0, cs.length, [], amb)
      registrar(v, r.rotulo, 'volta', volta)
      console.log(`  ${v.plataforma} ${v.versao} | ${r.rotulo} | depois do plano de volta: ${volta.filter((x) => x.diag.tipo !== 'quebrou').length}/${volta.length} iguais`)
    }
  }
}
banco('restaurar') // deixa a cópia como estava

// um achado por chamada e modo; a mesma chamada reprovada nos dois modos conta uma vez (a de sessão nova)
const vistos = new Set<string>(); const unicos = achados.filter((a) => { const k = `${a.versao.plataforma}${a.versao.versao}|${a.roteiro}|${a.i}|${a.nome}|${a.modo === 'antiga' ? '' : a.modo}|${a.categoria}`; if (a.modo === 'antiga' && achados.some((b) => b.modo === 'nova' && b.versao === a.versao && b.roteiro === a.roteiro && b.i === a.i)) return false; if (vistos.has(k)) return false; vistos.add(k); return true })
const rel = montarRelatorio(unicos, { migration: path.relative(RAIZ, migration), versoes: contratos.map((c) => c.v).concat(versoes.filter((v) => !contratos.some((c) => c.v === v))), chamadas: chamadasTotal, comSessaoAntiga: comAntiga, melhoras, voltaTestada: !!arqVolta, instantaneo })
console.log('\n' + rel.texto)
const saida = arg('relatorio')
if (saida) { fs.mkdirSync(path.dirname(path.resolve(saida)), { recursive: true }); fs.writeFileSync(path.resolve(saida), JSON.stringify({ migration: path.basename(migration), passou: rel.passou, instantaneo, achados: unicos, seguram: rel.seguram, chamadas: chamadasTotal, comSessaoAntiga: comAntiga }, null, 1)) }
process.exit(rel.passou ? 0 : 1)
