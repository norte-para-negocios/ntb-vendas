// Liga o simulador local de SEFAZ (ticket 21) em 127.0.0.1:3109 e fica de pé até Ctrl+C. Só roda com a trava do ticket 14 (as duas travas no .env.local).
// Uso: npm run robo:sefaz    (o Vendas só o usa com NTB_SEFAZ_SIMULADO=http://127.0.0.1:3109 no .env.local; sem isso a NFC-e segue bloqueada)
import path from 'node:path'
import { verificarTravaLocal } from './trava.ts'
import { iniciarSefazSimulada } from './sefaz-simulada.ts'

const RAIZ = path.resolve(import.meta.dirname, '..', '..')
const t = verificarTravaLocal(RAIZ)
if (!t.ok) { console.error(`SIMULADOR RECUSOU LIGAR: ${t.motivo}`); process.exit(2) }
const s = await iniciarSefazSimulada()
console.log(`Simulador de SEFAZ no ar em http://127.0.0.1:${s.porta} (só local; Ctrl+C desliga; o estado some ao desligar).`)
process.on('SIGINT', async () => { await s.parar(); process.exit(0) })
process.on('SIGTERM', async () => { await s.parar(); process.exit(0) })
