// Padrões mecânicos que já deram erro em robôs (ver docs/robos/regras.md). Falha = o robô novo repete um erro conhecido.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.join(import.meta.dirname, '..', '..', 'e2e', 'robo')
const arqs = fs.readdirSync(DIR).filter((f) => /\.(ts|mts)$/.test(f) && !f.endsWith('.test.ts') && !f.endsWith('.d.ts'))
const le = (f: string) => fs.readFileSync(path.join(DIR, f), 'utf8')
// Executáveis que não são robôs de conferência (não têm "falhas").
const NAO_ROBO = new Set(['escrever-matriz.mts', 'sefaz-sim.mts'])
const executaveis = arqs.filter((f) => f.endsWith('.mts') && !NAO_ROBO.has(f))

test('todo robô sai com código ≠ 0 quando há falha (exit condicional ou exitCode)', () => {
  const ternario = /process\.(exit\(|exitCode\s*=)[^;\n]*\?\s*(1\s*:\s*0|0\s*:\s*1)/
  const ruins = executaveis.filter((f) => !ternario.test(le(f)))
  assert.deepEqual(ruins, [], `sem saída diferente de zero em falha: ${ruins.join(', ')}`)
})

test('nenhum robô sai com process.exit(0) incondicional', () => {
  const ruins = arqs.filter((f) => /process\.exit\(0\)/.test(le(f)) && !NAO_ROBO.has(f))
  assert.deepEqual(ruins, [])
})

test('robô não grava em .env.local', () => {
  const ruins = arqs.filter((f) => /(writeFileSync|appendFileSync|writeFile)\([^)]*env\.local/.test(le(f)))
  assert.deepEqual(ruins, [])
})

test('sem deslocamento de fuso fixo (-3h) em código de robô', () => {
  const ruins = arqs.filter((f) => /Date\.now\(\)\s*-\s*3\s*\*\s*(3600|60)|-\s*3\s*\*\s*60\s*\*\s*60\s*\*\s*1000|getTimezoneOffset\(\)\s*[-+]\s*180/.test(le(f)))
  assert.deepEqual(ruins, [])
})

test('gabarito não importa o código do app (lib/)', () => {
  const ruins = arqs.filter((f) => f.includes('-gabarito') && /from\s+['"](\.\.\/)+lib\/|from\s+['"]@\/lib\//.test(le(f)))
  assert.deepEqual(ruins, [])
})

test('catch vazio só em limpeza de processo (.kill) ou com comentário dizendo por quê', () => {
  const ruins: string[] = []
  for (const f of arqs) for (const l of le(f).split('\n')) {
    if (/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(l) && !/\.kill\(|`/.test(l)) ruins.push(`${f}: ${l.trim().slice(0, 80)}`)
  }
  assert.deepEqual(ruins, [])
})
