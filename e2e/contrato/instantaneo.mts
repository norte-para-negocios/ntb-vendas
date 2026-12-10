// Confere o registro do banco de prova (instantâneo do backup noturno da produção): vale só se for da produção e de no máximo 24 h.
//   npx tsx e2e/contrato/instantaneo.mts            lê o registro do banco local (banco.sh instantaneo)
//   ... | npx tsx e2e/contrato/instantaneo.mts --stdin   lê o JSON da entrada (usado pelo scripts/publicar-migration.sh)
// Sai 0 = vale (imprime uma linha com o backup), 1 = não vale (imprime os motivos), 2 = não conseguiu ler.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { validarInstantaneo, descreverInstantaneo, type Instantaneo } from './portao.ts'

let bruto = ''
try {
  bruto = process.argv.includes('--stdin') ? fs.readFileSync(0, 'utf8') : execFileSync(path.join(import.meta.dirname, 'banco.sh'), ['instantaneo'], { encoding: 'utf8' })
} catch (e: any) { console.error(`  banco de prova: não consegui ler o registro: ${String(e.stdout ?? '').trim() || e.message}`); process.exit(2) }
let j: Instantaneo | null = null
try { j = bruto.trim() ? JSON.parse(bruto) : null } catch { /* ilegível = sem registro */ }
const problemas = validarInstantaneo(j)
if (problemas.length) { for (const p of problemas) console.error(`  banco de prova: ${p}`); process.exit(1) }
console.log(`  banco de prova: ok (${descreverInstantaneo(j as Instantaneo)})`)
