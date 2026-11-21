// Lança um pedido de teste numa mesa da cópia local (mesma RPC que o garçom usa), para ver o tempo real na tela de outro navegador.
// Uso: node scripts/local/lancar-pedido-teste.mjs <slug-da-loja> <numero-da-mesa>
import fs from 'node:fs'
import path from 'node:path'
import { createClient } from '@supabase/supabase-js'
const raiz = path.resolve(import.meta.dirname, '..', '..')
const env = Object.fromEntries(fs.readFileSync(path.join(raiz, '.env.local'), 'utf8').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
if (env.NEXT_PUBLIC_SUPABASE_URL !== 'http://127.0.0.1:54431') { console.error('RECUSADO: .env.local não aponta para a cópia local.'); process.exit(2) }
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY)
const [slug, numero] = process.argv.slice(2)
const { data: loja } = await sb.from('stores').select('id').eq('slug', slug).single()
const { data: mesa } = await sb.from('tables').select('id').eq('store_id', loja.id).eq('number', Number(numero)).single()
const { data: prod } = await sb.from('products').select('id,price').eq('store_id', loja.id).eq('available', true).gt('price', 0).limit(1).single()
const { data, error } = await sb.rpc('create_order_secure', { p_table_id: mesa.id, p_store_id: loja.id, p_order_type: 'table', p_customer_name: 'Teste tempo real', p_items: [{ product_id: prod.id, quantity: 1, price_at_time: prod.price, notes: '' }], p_added_by_role: 'garcom', p_added_by_name: 'Teste' })
console.log(error ? 'erro: ' + error.message : 'pedido lançado: ' + JSON.stringify(data).slice(0, 200))
