// Ticket 07 do portão: release recusa sem contrato da versão e cria a tag de versão. Tudo em repositório git descartável, sem rede.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const RAIZ = path.resolve(import.meta.dirname, '../..')

function repo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-contrato-'))
  const sh = (c: string) => spawnSync('bash', ['-c', c], { cwd: d, encoding: 'utf8' })
  fs.mkdirSync(path.join(d, 'scripts'))
  for (const f of ['release-apps.sh', 'release-contrato.sh']) fs.copyFileSync(path.join(RAIZ, 'scripts', f), path.join(d, 'scripts', f))
  for (const [p, v] of [['desktop', '9.9.9'], ['mobile', '8.8.8']]) {
    fs.mkdirSync(path.join(d, p)); fs.writeFileSync(path.join(d, p, 'package.json'), JSON.stringify({ version: v }))
  }
  fs.mkdirSync(path.join(d, 'contratos'))
  sh('git init -q -b main && git config user.email t@t && git config user.name t && git add -A && git commit -qm base')
  const sha = sh('git rev-parse HEAD').stdout.trim()
  const contrato = (arq: string, plataforma: string, appVersao: string, commit = sha) =>
    fs.writeFileSync(path.join(d, 'contratos', arq), JSON.stringify({ versao: 1, plataforma, appVersao, commit }))
  return { d, sh, sha, contrato, tags: () => sh('git tag').stdout.split('\n').filter(Boolean) }
}

const ensaio = (r: ReturnType<typeof repo>, ...args: string[]) =>
  spawnSync('bash', ['scripts/release-apps.sh', '--ensaio', ...args], { cwd: r.d, encoding: 'utf8' })

test('ensaio sem contrato é recusado e não cria tag', () => {
  const r = repo()
  const o = ensaio(r)
  assert.notEqual(o.status, 0)
  assert.match(o.stdout, /contrato/i)
  assert.deepEqual(r.tags(), [])
})

test('recusa se só um dos dois contratos existe (windows ok, android faltando)', () => {
  const r = repo(); r.contrato('vendas-9.9.9.json', 'windows', '9.9.9')
  const o = ensaio(r)
  assert.notEqual(o.status, 0)
  assert.match(o.stdout, /android-8\.8\.8\.json/)
  assert.deepEqual(r.tags(), [])
})

test('recusa contrato de outra versão dentro do arquivo ou commit fora do histórico', () => {
  const r = repo()
  r.contrato('vendas-9.9.9.json', 'windows', '1.0.0'); r.contrato('android-8.8.8.json', 'android', '8.8.8')
  assert.notEqual(ensaio(r).status, 0)
  r.contrato('vendas-9.9.9.json', 'windows', '9.9.9', 'f'.repeat(40))
  assert.notEqual(ensaio(r).status, 0)
  assert.deepEqual(r.tags(), [])
})

test('ensaio com os dois contratos cria as tags (com prefixo ensaio/) e não toca remoto', () => {
  const r = repo(); r.contrato('vendas-9.9.9.json', 'windows', '9.9.9'); r.contrato('android-8.8.8.json', 'android', '8.8.8')
  const o = ensaio(r)
  assert.equal(o.status, 0, o.stdout + o.stderr)
  assert.deepEqual(r.tags(), ['ensaio/android-8.8.8', 'ensaio/app-9.9.9'])
  assert.match(o.stdout, /git push origin app-9\.9\.9/) // comando documentado, nunca executado
  assert.equal(r.sh('git remote').stdout.trim(), '')
})

test('--so-windows exige e cria só a tag do Windows', () => {
  const r = repo(); r.contrato('vendas-9.9.9.json', 'windows', '9.9.9')
  assert.equal(ensaio(r, '--so-windows').status, 0)
  assert.deepEqual(r.tags(), ['ensaio/app-9.9.9'])
})

test('ensaio --gravar chama o gravador informado quando falta o contrato, e depois confere', () => {
  const r = repo()
  // gravador falso: escreve o contrato no destino que recebe (o real é e2e/contrato/gravar.sh, que precisa de app e banco locais)
  fs.writeFileSync(path.join(r.d, 'grava.sh'), `#!/usr/bin/env bash\nprintf '{"plataforma":"%s","appVersao":"%s","commit":"%s"}' "$1" "$2" "$(git rev-parse HEAD)" > "$3"\n`, { mode: 0o755 })
  const o = spawnSync('bash', ['scripts/release-apps.sh', '--ensaio', '--gravar'], { cwd: r.d, encoding: 'utf8', env: { ...process.env, RELEASE_GRAVADOR_CMD: './grava.sh' } })
  assert.equal(o.status, 0, o.stdout + o.stderr)
  assert.ok(fs.existsSync(path.join(r.d, 'contratos/vendas-9.9.9.json')))
  assert.ok(fs.existsSync(path.join(r.d, 'contratos/android-8.8.8.json')))
  assert.deepEqual(r.tags(), ['ensaio/android-8.8.8', 'ensaio/app-9.9.9'])
})

test('release-contrato tag: nome real, idempotente no mesmo commit, recusa tag em outro commit', () => {
  const r = repo()
  const t = (...a: string[]) => spawnSync('bash', ['scripts/release-contrato.sh', 'tag', ...a], { cwd: r.d, encoding: 'utf8' })
  assert.equal(t('windows', '9.9.9').status, 0)
  assert.equal(t('windows', '9.9.9').status, 0)
  assert.equal(t('android', '8.8.8').status, 0)
  assert.deepEqual(r.tags(), ['android-8.8.8', 'app-9.9.9'])
  r.sh('git commit -q --allow-empty -m outro')
  const o = t('windows', '9.9.9')
  assert.notEqual(o.status, 0)
  assert.match(o.stdout, /já existe/)
})

test('tag em commit explícito (versões já no ar)', () => {
  const r = repo()
  r.sh('git commit -q --allow-empty -m x')
  const o = spawnSync('bash', ['scripts/release-contrato.sh', 'tag', 'windows', '9.9.9', r.sha], { cwd: r.d, encoding: 'utf8' })
  assert.equal(o.status, 0, o.stdout)
  assert.equal(r.sh('git rev-parse app-9.9.9^{commit}').stdout.trim(), r.sha)
})

test('release real (sem --ensaio) em repo sem contrato recusa antes de qualquer rede/build', () => {
  const r = repo()
  const o = spawnSync('bash', ['scripts/release-apps.sh', '--dry-run'], { cwd: r.d, encoding: 'utf8', timeout: 20000 })
  assert.notEqual(o.status, 0)
  assert.match(o.stdout, /contrato/i)
  assert.doesNotMatch(o.stdout, /== 3\. Versões/) // nem chegou na parte que consulta o feed
})

test('achado L7: RELEASE_GRAVADOR_CMD só vale com --ensaio (release de verdade recusa antes de rodar qualquer comando)', () => {
  const r = repo()
  fs.writeFileSync(path.join(r.d, 'grava.sh'), '#!/usr/bin/env bash\ntouch rodou.txt\n', { mode: 0o755 })
  const o = spawnSync('bash', ['scripts/release-apps.sh', '--gravar'], { cwd: r.d, encoding: 'utf8', env: { ...process.env, RELEASE_GRAVADOR_CMD: './grava.sh' } })
  assert.notEqual(o.status, 0)
  assert.match(o.stdout, /só vale com --ensaio/)
  assert.ok(!fs.existsSync(path.join(r.d, 'rodou.txt')), 'o comando não pode ter rodado')
})

test('achado L6: o caminho do contrato entra por argv, nunca interpolado em código JS (nome com aspas e parênteses)', () => {
  const r = repo()
  const ver = '9.9.9");process.exit(7);("'
  const arq = `vendas-${ver}.json`
  fs.writeFileSync(path.join(r.d, 'contratos', arq), JSON.stringify({ versao: 1, plataforma: 'windows', appVersao: ver, commit: r.sha }))
  const o = spawnSync('bash', ['scripts/release-contrato.sh', 'conferir', 'windows', ver], { cwd: r.d, encoding: 'utf8' })
  assert.equal(o.status, 0, o.stdout + o.stderr)
  assert.match(o.stdout, /PASSOU/)
})
