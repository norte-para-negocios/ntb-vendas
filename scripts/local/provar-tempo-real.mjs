// Prova o Realtime da cópia local: um cliente (chave anon, como o app) escuta order_change_pings da loja ODARA (o app só escuta os "pings", porque a RLS esconde orders do anon); outro cliente (service role, via PostgREST)
// grava um pedido de teste; o evento tem que chegar no primeiro SEM nenhuma releitura. Apaga o pedido no fim.
// Só fala com 127.0.0.1:54431. Uso: node scripts/local/provar-tempo-real.mjs
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@supabase/supabase-js'

const raiz = path.resolve(import.meta.dirname, '..', '..')
const env = Object.fromEntries(fs.readFileSync(path.join(raiz, '.env.local'), 'utf8').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
const URL = env.NEXT_PUBLIC_SUPABASE_URL
if (URL !== 'http://127.0.0.1:54431') { console.error('RECUSADO: .env.local não aponta para a cópia local.'); process.exit(2) }
const ouvinte = createClient(URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
const gravador = createClient(URL, env.SUPABASE_SERVICE_ROLE_KEY)

const { data: loja } = await gravador.from('stores').select('id').eq('slug', 'odara-beach').single()
let recebido = null
const canal = ouvinte.channel('prova-tempo-real').on('postgres_changes', { event: '*', schema: 'public', table: 'order_change_pings', filter: `store_id=eq.${loja.id}` }, (p) => { if (p.new?.order_id) recebido = p.new })
await new Promise((ok, no) => { canal.subscribe((st) => { if (st === 'SUBSCRIBED') ok(); if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT') no(new Error(st)) }) })
console.log('canal inscrito (SUBSCRIBED)')
await new Promise((r) => setTimeout(r, 1500))
const t0 = Date.now()
const { data: ped, error } = await gravador.from('orders').insert({ store_id: loja.id, order_type: 'counter', status: 'pending', total: 1 }).select('id').single()
if (error) { console.error('falha ao gravar o pedido de teste:', error.message); process.exit(1) }
for (let i = 0; i < 40 && !recebido; i++) await new Promise((r) => setTimeout(r, 100))
await gravador.from('orders').delete().eq('id', ped.id)
await ouvinte.removeChannel(canal)
if (recebido?.order_id === ped.id) { console.log(`OK: evento de tempo real recebido em ${Date.now() - t0} ms (pedido ${ped.id.slice(0, 8)}…, apagado em seguida)`); process.exit(0) }
console.log('FALHOU: o evento não chegou em 4 s'); process.exit(1)
