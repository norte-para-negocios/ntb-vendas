// `npm run robo:tudo` (ticket 25): roda TODA a suíte de robôs do Vendas, na ordem certa, SÓ na cópia local, e deixa a cópia no estado inicial.
//
// Ordem: passeio -> conta -> permissões -> faturamento -> impressão -> caixa -> ERP ao vivo -> perdidas (Vendas x ERP, sobre os dumps, num Postgres descartável).
// ANTES de cada robô que grava: `local.sh resetar` (cópia = dump limpo + semente) e `foto` igual à foto inicial. Assim cada robô começa do mesmo ponto e a lista não depende da ordem.
// NO FIM: `resetar` + `foto` (tem de bater com a inicial); se o `robo:erp` rodou, o Vendas volta a subir como o `local.sh dev` e a cópia do ERP também é resetada.
// Travas: `verificarTravaLocal` (URL local, .env.local com Supabase local + NTB_FISCAL_BLOQUEADO + NTB_OMIE_BLOQUEADO, shell sem variável que desligue) e cada robô repete a sua.
// Nada vai à produção: nenhum comando daqui fala com o servidor (só 127.0.0.1 e o Docker local).
//
// Uso:  npm run robo:tudo                          (suíte inteira; horas)
//       npm run robo:tudo -- --comparar <id>       (compara a lista com a de uma rodada anterior: prova de determinismo)
//       ROBO_TUDO_SO=conta,caixa npm run robo:tudo (só essas fases, depuração)
// Saída (fora do git): .local-data/robo/tudo-<id>/{resumo.md,lista.json,<fase>.log} e .local-data/robo/tudo-<id>-<fase>/ (relatório de cada robô, com prints).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { verificarTravaLocal } from './trava.ts'
import { PORTA_VENDAS_LOCAL } from './base.ts'
import { lerTabelaDeFalhas, lerFalhasErpAoVivo, lerPerdidas, assinatura, compararListas, normalizar, type FalhaLida } from './tudo-lista.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
const DADOS = path.join(RAIZ, '.local-data')
const RAIZ_ERP = path.resolve(RAIZ, '..', 'erp-robo-teste-etapa1')
const sair = (m: string): never => { console.error(`ROBÔ RECUSOU RODAR: ${m}`); process.exit(2) }
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms))
const log = (m: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`)

// ---------- travas ----------
const trava = verificarTravaLocal(RAIZ)
if (!trava.ok) sair(trava.motivo)
if (process.env.ROBO_URL_BASE && process.env.ROBO_URL_BASE !== `http://127.0.0.1:${PORTA_VENDAS_LOCAL}`) sair('ROBO_URL_BASE fora da cópia local')

const ID = process.env.ROBO_TUDO_ID ?? new Date().toISOString().replace(/[:.]/g, '-')
const PASTA = path.join(DADOS, 'robo', `tudo-${ID}`)
fs.mkdirSync(PASTA, { recursive: true })
const iComparar = process.argv.indexOf('--comparar')
const ANTERIOR = iComparar >= 0 ? process.argv[iComparar + 1] : process.env.ROBO_TUDO_COMPARAR
const SO = new Set((process.env.ROBO_TUDO_SO ?? '').split(',').map((s) => s.trim()).filter(Boolean))
const TIMEOUT_FASE_MS = 110 * 60_000
// Sem o Chromium do Playwright baixado (a limpeza de disco já o apagou uma vez), usa o Chrome do sistema; nada é baixado.
const temChromiumPlaywright = fs.existsSync(path.join(process.env.HOME ?? '', 'Library/Caches/ms-playwright')) || fs.existsSync(path.join(process.env.HOME ?? '', '.cache/ms-playwright'))
const CANAL = process.env.ROBO_CANAL ?? (temChromiumPlaywright ? '' : 'chrome')

type Fase = { robo: string; script: string; env?: Record<string, string>; relatorio: string; ler: (md: string) => FalhaLida[]; grava: boolean; porLoja?: string[] }
const FASES: Fase[] = [
  { robo: 'passeio', script: 'robo.mts', env: { ROBO_PARALELO: '2' }, relatorio: 'falhas.md', ler: lerTabelaDeFalhas, grava: false },
  { robo: 'conta', script: 'conta.mts', relatorio: 'falhas-conta.md', ler: lerTabelaDeFalhas, grava: true },
  { robo: 'permissoes', script: 'permissoes.mts', relatorio: 'falhas-permissoes.md', ler: lerTabelaDeFalhas, grava: true },
  // Uma loja por vez: com as 3 juntas o Histórico do Sertão (10 MB, 1.355 contas) estoura o limite de 3 s do `anon` (57014) sob a carga do próprio robô e a tela mostra R$ 0,00; sozinha ele carrega.
  { robo: 'faturamento', script: 'faturamento.mts', relatorio: 'falhas-faturamento.md', ler: lerTabelaDeFalhas, grava: true, porLoja: ['zz', 'odara', 'sertao'] },
  { robo: 'impressao', script: 'impressao.mts', relatorio: 'falhas-impressao.md', ler: lerTabelaDeFalhas, grava: true },
  { robo: 'caixa', script: 'caixa.mts', relatorio: 'falhas-caixa.md', ler: lerTabelaDeFalhas, grava: true },
  { robo: 'erp', script: 'erp-ao-vivo.mts', relatorio: 'erp-ao-vivo.md', ler: lerFalhasErpAoVivo, grava: true },
]
const querFase = (n: string) => SO.size === 0 || SO.has(n)

// ---------- processos e cópia ----------
const localSh = (...args: string[]) => spawnSync('bash', [path.join(RAIZ, 'scripts/local/local.sh'), ...args], { cwd: RAIZ, encoding: 'utf8', maxBuffer: 20_000_000 })
const ouvinte = (porta: number) => (spawnSync('lsof', ['-ti', `tcp:${porta}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout ?? '').split('\n').filter(Boolean)
async function http(url: string, ms: number) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) { try { await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30000) }); return true } catch { await dormir(2000) } }
  return false
}
const foto = () => { const r = localSh('foto'); if (r.status !== 0) sair(`local.sh foto falhou: ${(r.stderr || r.stdout).slice(0, 300)}`); return r.stdout.trim() }

async function subirVendasPadrao() {
  for (const pid of ouvinte(PORTA_VENDAS_LOCAL)) { try { process.kill(Number(pid), 'SIGTERM') } catch {} }
  for (let i = 0; i < 15 && ouvinte(PORTA_VENDAS_LOCAL).length; i++) await dormir(1000)
  const logf = fs.openSync(path.join(DADOS, 'dev.log'), 'w')
  const filho = spawn('bash', [path.join(RAIZ, 'scripts/local/local.sh'), 'dev'], { cwd: RAIZ, detached: true, stdio: ['ignore', logf, logf] })
  filho.unref()
  if (!(await http(`http://127.0.0.1:${PORTA_VENDAS_LOCAL}/`, 180000))) sair('o Vendas local (local.sh dev) não subiu')
  await fetch(`http://127.0.0.1:${PORTA_VENDAS_LOCAL}/loja`).catch(() => {})
}

async function esperarTempoReal() {
  const t0 = Date.now()
  while (Date.now() - t0 < 300000) {
    if (spawnSync('node', [path.join(RAIZ, 'scripts/local/provar-tempo-real.mjs')], { cwd: RAIZ, encoding: 'utf8' }).status === 0) return true
    await dormir(10000)
  }
  return false
}

const problemasDeAmbiente: string[] = []
let fotoInicial = ''
/** Volta a cópia ao estado inicial (dump + semente), espera o tempo real e confere a foto. */
async function resetarEConferir(motivo: string) {
  log(`resetar (${motivo})`)
  const r = localSh('resetar')
  if (r.status !== 0) { problemasDeAmbiente.push(`resetar (${motivo}) falhou: ${(r.stderr || r.stdout).slice(-300)}`); return false }
  if (!(await esperarTempoReal())) problemasDeAmbiente.push(`tempo real não respondeu depois do resetar (${motivo})`)
  // pg_restore não deixa estatísticas do planejador: sem elas o Histórico do Sertão estoura o tempo (57014) e a tela mostra R$ 0,00. A produção tem estatísticas (autovacuum), então a cópia também precisa.
  const senhaPg = fs.readFileSync(path.join(DADOS, 'env'), 'utf8').match(/^POSTGRES_PASSWORD=(.*)$/m)?.[1]?.trim() ?? ''
  const an = spawnSync('docker', ['exec', '-e', `PGPASSWORD=${senhaPg}`, 'ntb-vendas-local-db', 'psql', '-h', '127.0.0.1', '-U', 'supabase_admin', '-d', 'ntb_vendas', '-q', '-c', 'analyze'], { encoding: 'utf8' })
  if (an.status !== 0) problemasDeAmbiente.push(`analyze depois do resetar (${motivo}) falhou`)
  const f = foto()
  if (!fotoInicial) { fotoInicial = f; fs.writeFileSync(path.join(PASTA, 'foto-inicial.txt'), f + '\n'); return true }
  const igual = f === fotoInicial
  if (!igual) problemasDeAmbiente.push(`foto depois do resetar (${motivo}) DIFERENTE da inicial`)
  return igual
}

function rodarFilho(fase: Fase, loja?: string): Promise<{ codigo: number | null; segundos: number; rodada: string }> {
  const rodada = `tudo-${ID}-${fase.robo}${loja ? `-${loja}` : ''}`
  const logf = fs.openSync(path.join(PASTA, `${fase.robo}${loja ? `-${loja}` : ''}.log`), 'w')
  const t0 = Date.now()
  return new Promise((resolve) => {
    const filho = spawn('npx', ['tsx', path.join('e2e/robo', fase.script)], {
      cwd: RAIZ, stdio: ['ignore', logf, logf],
      env: { ...process.env, TZ: 'America/Sao_Paulo', ...(CANAL ? { ROBO_CANAL: CANAL } : {}), ...fase.env, ...(loja ? { ROBO_LOJA: loja } : {}), ROBO_RODADA: rodada },
    })
    const t = setTimeout(() => { try { filho.kill('SIGTERM') } catch {} }, TIMEOUT_FASE_MS)
    filho.on('close', (codigo) => { clearTimeout(t); resolve({ codigo, segundos: Math.round((Date.now() - t0) / 1000), rodada }) })
  })
}

type Resultado = { robo: string; rodou: boolean; codigo: number | null; segundos: number; falhas: FalhaLida[]; observacao: string; rodada: string }
const resultados: Resultado[] = []

// ---------- perdidas: Postgres descartável com os dois dumps (read-only) ----------
async function faseperdidas(): Promise<Resultado> {
  const t0 = Date.now()
  const rodada = `tudo-${ID}-perdidas`
  const pega = (dir: string, ext: RegExp) => { try { return fs.readdirSync(dir).filter((f) => ext.test(f)).sort().pop() } catch { return undefined } }
  const dv = pega(path.join(DADOS, 'dump'), /^vendas-2.*\.dump$/), de = pega(path.join(DADOS, 'dump-erp'), /\.sql\.gz$/)
  const base: Omit<Resultado, 'observacao'> = { robo: 'perdidas', rodou: false, codigo: null, segundos: 0, falhas: [], rodada }
  if (!dv || !de) return { ...base, observacao: 'NÃO RODOU: faltam os dois dumps da mesma noite em .local-data/dump e .local-data/dump-erp' }
  const NOME = 'ntb-perdidas-descartavel', PORTA = '54490'
  const senha = crypto.randomBytes(18).toString('hex')
  const docker = (args: string[], entrada?: string) => spawnSync('docker', args, { encoding: 'utf8', input: entrada, maxBuffer: 50_000_000 })
  docker(['rm', '-f', NOME])
  try {
    const sobe = docker(['run', '-d', '--name', NOME, '-e', `POSTGRES_PASSWORD=${senha}`, '-p', `127.0.0.1:${PORTA}:5432`, 'postgres:17'])
    if (sobe.status !== 0) return { ...base, observacao: `NÃO RODOU: container descartável não subiu (${sobe.stderr.slice(0, 200)})` }
    for (let i = 0; i < 60; i++) { if (docker(['exec', NOME, 'pg_isready', '-U', 'postgres']).status === 0) break; await dormir(2000) }
    const psql = (db: string, sql: string) => docker(['exec', '-i', NOME, 'psql', '-U', 'postgres', '-d', db, '-q', '-c', sql])
    psql('postgres', 'create database vendas'); psql('postgres', 'create database erp')
    for (const r of ['supabase_admin superuser', 'anon', 'authenticated', 'service_role', 'authenticator', 'supabase_auth_admin', 'supabase_storage_admin', 'dashboard_user', 'pgbouncer', 'supabase_realtime_admin', 'supabase_functions_admin', 'norte_admin_svc']) psql('postgres', `create role ${r.split(' ')[0]} ${r.split(' ').slice(1).join(' ')}`)
    log('perdidas: restaurando o dump do Vendas no Postgres descartável')
    const rv = spawnSync('bash', ['-c', `docker exec -i ${NOME} pg_restore -U postgres -d vendas --no-owner --no-acl < "${path.join(DADOS, 'dump', dv)}" > /dev/null 2>&1; true`], { encoding: 'utf8' })
    void rv
    log('perdidas: restaurando o dump do ERP (grande, alguns minutos)')
    spawnSync('bash', ['-c', `gzip -dc "${path.join(DADOS, 'dump-erp', de)}" | docker exec -i ${NOME} psql -U postgres -d erp -q > /dev/null 2>&1; true`], { encoding: 'utf8', maxBuffer: 50_000_000 })
    const conta = docker(['exec', NOME, 'psql', '-U', 'postgres', '-d', 'erp', '-tAc', 'select count(*) from public.lojas'])
    const contaV = docker(['exec', NOME, 'psql', '-U', 'postgres', '-d', 'vendas', '-tAc', 'select count(*) from public.orders'])
    if (!/^\d+$/.test(conta.stdout.trim()) || !/^\d+$/.test(contaV.stdout.trim())) return { ...base, observacao: 'NÃO RODOU: o restore dos dumps no descartável não deixou as tabelas esperadas' }
    const logf = fs.openSync(path.join(PASTA, 'perdidas.log'), 'w')
    const r = spawnSync('npx', ['tsx', 'e2e/robo/perdidas.mts', '--dump-vendas', `.local-data/dump/${dv}`, '--dump-erp', `.local-data/dump-erp/${de}`], {
      cwd: RAIZ, stdio: ['ignore', logf, logf], env: { ...process.env, TZ: 'America/Sao_Paulo', PERDIDAS_PG_SENHA: senha, PERDIDAS_PG_PORTA: PORTA }, timeout: TIMEOUT_FASE_MS,
    })
    const hoje = fs.readdirSync(path.join(DADOS, 'robo')).filter((d) => d.startsWith('perdidas-')).sort().pop()
    const md = hoje && fs.existsSync(path.join(DADOS, 'robo', hoje, 'perdidas.md')) ? fs.readFileSync(path.join(DADOS, 'robo', hoje, 'perdidas.md'), 'utf8') : ''
    if (hoje && md) fs.copyFileSync(path.join(DADOS, 'robo', hoje, 'perdidas.md'), path.join(PASTA, 'perdidas.md'))
    if (!md) return { ...base, codigo: r.status, segundos: Math.round((Date.now() - t0) / 1000), observacao: 'NÃO RODOU: o robô de perdidas não gerou o relatório (ver perdidas.log)' }
    return { ...base, rodou: true, codigo: r.status, segundos: Math.round((Date.now() - t0) / 1000), falhas: lerPerdidas(md), observacao: `dumps ${dv} e ${de}` }
  } finally {
    docker(['rm', '-f', '-v', NOME]) // o container descartável some, com os dois dumps restaurados dentro
  }
}

/** Outro robô (de outra sessão) usando a cópia do ERP agora? Olha os processos `e2e/robo/` cujo diretório de trabalho é a pasta do ERP. */
function erpEmUso(): string | null {
  const pids = (spawnSync('pgrep', ['-f', 'e2e/robo/'], { encoding: 'utf8' }).stdout ?? '').split('\n').filter(Boolean)
  for (const pid of pids) {
    const cwd = (spawnSync('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn'], { encoding: 'utf8' }).stdout ?? '').split('\n').find((l) => l.startsWith('n')) ?? ''
    if (cwd.includes('erp-robo')) return `pid ${pid} em ${cwd.slice(1)}`
  }
  return null
}

// ---------- foto do banco do ERP (só contagens) ----------
async function fotoErp(): Promise<string | null> {
  try {
    const env = fs.readFileSync(path.join(RAIZ_ERP, '.local-data', 'env'), 'utf8').match(/^POSTGRES_PASSWORD=(.*)$/m)?.[1]?.trim()
    if (!env) return null
    const pg = (await import('pg')).default
    const db = new pg.Pool({ host: '127.0.0.1', port: 54420, user: 'supabase_admin', password: env, database: 'postgres', max: 1 })
    try {
      const partes: string[] = []
      for (const t of ['lojas', 'estoque_movimentos', 'ordens_producao_proprio', 'vendas_proprio']) {
        try { partes.push(`${t}=${(await db.query(`select count(*)::text c from public.${t}`)).rows[0].c}`) } catch { partes.push(`${t}=n/d`) }
      }
      return partes.join(' ')
    } finally { await db.end().catch(() => {}) }
  } catch { return null }
}

// ---------- execução ----------
async function main() {
  log(`robo:tudo ${ID} (${SO.size ? [...SO].join(',') : 'suíte inteira'})`)
  if (spawnSync('docker', ['info'], { encoding: 'utf8' }).status !== 0) sair('Docker parado: rode "colima start --cpu 4 --memory 8 --disk 60"')
  // Sempre reinicia o Vendas como o `local.sh dev` (um servidor deixado por outra rodada pode ter variáveis do simulador ou jobs de reenvio ligados).
  log('subindo o Vendas local como o local.sh dev (sem simulador, sem jobs de reenvio)')
  await subirVendasPadrao()
  const conf = localSh('conferir')
  fs.writeFileSync(path.join(PASTA, 'conferir-isolamento.txt'), (conf.stdout + conf.stderr).replace(/(senha|password|key)=\S+/gi, '$1=***'))
  if (conf.status !== 0) sair('local.sh conferir (isolamento da cópia) reprovou; veja conferir-isolamento.txt')

  const fotoErpAntes = await fotoErp()
  if (!(await resetarEConferir('baseline inicial'))) sair('não consegui deixar a cópia no estado inicial; veja o relatório')

  let rodouErp = false
  for (const fase of FASES) {
    if (!querFase(fase.robo)) continue
    if (fase.robo === 'erp') {
      // A fase do ERP derruba e reinicia a cópia do ERP e escreve nela: precisa dela sozinha.
      let uso = erpEmUso()
      for (let i = 0; uso && i < 120; i++) { if (i === 0) log(`cópia do ERP em uso por outro robô (${uso}); esperando até 2 h`); await dormir(60_000); uso = erpEmUso() }
      if (uso) { resultados.push({ robo: 'erp', rodou: false, codigo: null, segundos: 0, falhas: [], rodada: '', observacao: `NÃO RODOU: a cópia do ERP continuou em uso por outro robô (${uso})` }); continue }
    }
    if (fase.grava || fase.robo === 'passeio') await resetarEConferir(`antes de ${fase.robo}`)
    log(`==> ${fase.robo}`)
    let falhas: FalhaLida[] = []
    let terminou = true, codigoFinal: number | null = 0, segundos = 0
    const rodadas: string[] = []
    const partes = fase.porLoja ?? ['']
    for (const [i, loja] of partes.entries()) {
      if (i > 0) await resetarEConferir(`antes de ${fase.robo} ${loja}`)
      const r = await rodarFilho(fase, loja || undefined)
      segundos += r.segundos; rodadas.push(r.rodada)
      const arq = path.join(DADOS, 'robo', r.rodada, fase.relatorio)
      const existe = fs.existsSync(arq)
      if (existe) falhas = falhas.concat(fase.ler(fs.readFileSync(arq, 'utf8')))
      // código 0 = sem falhas, 1 = com falhas (convenção dos robôs); outro código, ou sem relatório, = o robô NÃO terminou
      if (!(existe && (r.codigo === 0 || r.codigo === 1))) { terminou = false; codigoFinal = r.codigo }
    }
    if (fase.robo === 'erp') rodouErp = true
    const r = { codigo: codigoFinal, segundos, rodada: rodadas.join('+') }
    resultados.push({ robo: fase.robo, rodou: terminou, codigo: r.codigo, segundos: r.segundos, falhas, rodada: r.rodada, observacao: terminou ? '' : `NÃO TERMINOU (código ${r.codigo}; ver ${fase.robo}*.log)` })
    log(`    ${fase.robo}: ${terminou ? `${falhas.length} falha(s)` : 'NÃO TERMINOU'} em ${Math.round(r.segundos / 60)} min`)
  }

  if (querFase('perdidas')) {
    log('==> perdidas (Vendas x ERP sobre os dumps)')
    const r = await faseperdidas()
    resultados.push(r)
    log(`    perdidas: ${r.rodou ? `${r.falhas.length} linha(s)` : r.observacao}`)
  }

  // ---------- volta ao estado inicial ----------
  const resetOk = await resetarEConferir('final')
  if (rodouErp) {
    log('robo:erp deixou o Vendas com variáveis do simulador: subindo de novo como o local.sh dev')
    await subirVendasPadrao()
    log('resetando a cópia do ERP')
    const re = spawnSync('bash', [path.join(RAIZ_ERP, 'scripts/local/local.sh'), 'resetar'], { cwd: RAIZ_ERP, encoding: 'utf8', maxBuffer: 20_000_000 })
    if (re.status !== 0) problemasDeAmbiente.push(`resetar do ERP falhou: ${(re.stderr || re.stdout).slice(-200)}`)
  }
  const fotoErpDepois = await fotoErp()
  const erpIgual = fotoErpAntes === null || fotoErpDepois === null ? null : fotoErpAntes === fotoErpDepois
  if (rodouErp && erpIgual === false) problemasDeAmbiente.push(`foto do ERP depois (${fotoErpDepois}) diferente da de antes (${fotoErpAntes})`)

  // ---------- lista, comparação, resumo ----------
  const assinaturas = resultados.flatMap((r) => r.falhas.map((f) => assinatura(r.robo, f))).sort()
  fs.writeFileSync(path.join(PASTA, 'lista.json'), JSON.stringify({ id: ID, fases: resultados.map((r) => ({ robo: r.robo, rodou: r.rodou, falhas: r.falhas.length, rodada: r.rodada })), assinaturas }, null, 1))
  let comparacao = ''
  let determinismo: boolean | null = null
  if (ANTERIOR) {
    const arq = path.join(DADOS, 'robo', `tudo-${ANTERIOR}`, 'lista.json')
    if (!fs.existsSync(arq)) comparacao = `Comparação pedida com a rodada ${ANTERIOR}, mas ${arq} não existe.`
    else {
      const ant = JSON.parse(fs.readFileSync(arq, 'utf8')) as { assinaturas: string[] }
      const c = compararListas(ant.assinaturas.map(normalizar), assinaturas.map(normalizar))
      determinismo = c.iguais
      comparacao = `Comparação com a rodada ${ANTERIOR}: ${c.iguais ? 'MESMA LISTA' : 'LISTAS DIFERENTES'} (${c.total[0]} contra ${c.total[1]} falhas).` +
        (c.iguais ? '' : `\n\nSó na rodada anterior (${c.soNaPrimeira.length}):\n${c.soNaPrimeira.slice(0, 40).map((s) => `- ${s}`).join('\n')}\n\nSó nesta (${c.soNaSegunda.length}):\n${c.soNaSegunda.slice(0, 40).map((s) => `- ${s}`).join('\n')}`)
    }
  }
  const porGrav = (g: number) => resultados.reduce((s, r) => s + r.falhas.filter((f) => f.gravidade === g).length, 0)
  const naoTerminaram = resultados.filter((r) => !r.rodou)
  const md = [
    `# robo:tudo ${ID}`, '',
    `Fases: ${resultados.map((r) => `${r.robo} ${r.rodou ? `${r.falhas.length}` : 'NÃO TERMINOU'}`).join(' | ')}`,
    `Falhas: gravidade 1 = ${porGrav(1)}, gravidade 2 = ${porGrav(2)}, gravidade 3 = ${porGrav(3)} (total ${assinaturas.length}).`,
    `Cópia do Vendas no estado inicial no fim: ${resetOk ? 'SIM (foto igual à inicial)' : 'NÃO PROVADO'}.`,
    `Cópia do ERP: ${rodouErp ? (erpIgual === true ? 'resetada, foto igual à de antes' : erpIgual === false ? 'resetada, foto DIFERENTE' : 'resetada, foto não disponível') : 'não usada nesta rodada'}.`,
    naoTerminaram.length ? `Fases que não terminaram: ${naoTerminaram.map((r) => `${r.robo} (${r.observacao})`).join('; ')}` : 'Todas as fases terminaram.',
    problemasDeAmbiente.length ? `Problemas de ambiente:\n${problemasDeAmbiente.map((p) => `- ${p}`).join('\n')}` : 'Sem problemas de ambiente.',
    '', comparacao, '', '## Relatórios por fase', ...resultados.map((r) => `- ${r.robo}: ${r.rodada} (${Math.round(r.segundos / 60)} min)`), '',
  ].join('\n')
  fs.writeFileSync(path.join(PASTA, 'resumo.md'), md)
  console.log('\n' + md)
  console.log(`\nResumo: ${path.relative(RAIZ, path.join(PASTA, 'resumo.md'))}`)
  // 0 = suíte completa e cópia no estado inicial (as falhas do APP não derrubam o comando: são o produto); 1 = faltou fase, reset não provado ou lista diferente da anterior.
  const ruim = naoTerminaram.length > 0 || !resetOk || problemasDeAmbiente.length > 0 || determinismo === false
  process.exit(ruim ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
