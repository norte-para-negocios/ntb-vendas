// Prova (leitura) de que o Vendas local NUNCA fala com a produção. Uso: node scripts/local/conferir-isolamento.mjs [http://127.0.0.1:3108]
// O risco: lib/supabaseClient.ts tem um fallback fixo (`process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://testvendase...'`) que é o banco
// de PRODUÇÃO. Se o .env.local faltar, o app grava em loja real. Aqui baixamos as páginas e todos os .js servidos e exigimos:
//   1. a URL local (127.0.0.1:54431) aparece como valor embutido da variável, e a chave anon embutida é a local;
//   2. toda ocorrência de `testvendase` no código (fora de comentário) vem DEPOIS desse valor local, como reserva do `||` (nunca usada);
//   3. nenhuma ocorrência solta do servidor de produção (HTML, payload do React, JS) e nenhuma do Supabase Cloud antigo.
// Sai com código 1 se qualquer item falhar.
import fs from 'node:fs'
import path from 'node:path'

const base = (process.argv[2] || 'http://127.0.0.1:3108').replace(/\/$/, '')
const raiz = path.resolve(import.meta.dirname, '..', '..')
const envLocal = fs.readFileSync(path.join(raiz, '.env.local'), 'utf8')
const anonLocal = envLocal.match(/^NEXT_PUBLIC_SUPABASE_ANON_KEY=(.+)$/m)?.[1]
const URL_LOCAL = 'http://127.0.0.1:54431'
const ROTAS = ['/', '/loja', '/painel', '/acesso', '/c/sertao-vai-virar-mar', '/c/odara-beach', '/c/zz-norte-erp-lab-nao-e-cliente', '/relatorio']
const falhas = []
const falha = (m) => { falhas.push(m); console.log('FALHOU:', m) }

const get = async (u) => { const r = await fetch(u, { redirect: 'manual' }); return r.status < 400 || r.status === 404 ? await r.text() : '' }
const jsUrls = new Set()
const paginas = []
for (const rota of ROTAS) {
  const html = await get(base + rota)
  paginas.push([rota, html])
  for (const m of html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+\.js)"/g)) jsUrls.add(m[1])
  for (const m of html.matchAll(/["'](\/_next\/static\/[^"'\\]+\.js)["']/g)) jsUrls.add(m[1])
}
const textos = []
for (const u of jsUrls) textos.push([u, await get(base + u)])
console.log(`${paginas.length} páginas e ${textos.length} arquivos .js conferidos em ${base}`)

let achouLocal = false, achouAnon = false, ocorrencias = 0
for (const [nome, t] of [...paginas.map(([r, h]) => ['página ' + r, h]), ...textos]) {
  // `hostname` = lista de hosts de imagem do next.config (só permite carregar foto, não conecta o app a nada).
  if (t.split('\n').some((l) => l.includes('giiwtnddasminjxweohr') && !l.includes('hostname'))) falha(`${nome}: cita o Supabase Cloud antigo`)
  if (t.includes(URL_LOCAL) && /compile-time value", "http:\/\/127\.0\.0\.1:54431"\)/.test(t)) achouLocal = true
  if (anonLocal && t.includes(`compile-time value", "${anonLocal}"`)) achouAnon = true
  for (const linha of t.split('\n')) {
    if (!linha.includes('testvendase')) continue
    if (/^\s*(\/\/|\*|\/\*)/.test(linha)) continue // comentário
    ocorrencias++
    // Única forma aceita: o valor embutido da variável vem antes, o servidor de produção é só a reserva do `||`.
    if (!/"http:\/\/127\.0\.0\.1:54431"\)\s*\|\|\s*['"]https:\/\/testvendase/.test(linha)) falha(`${nome}: 'testvendase' fora do padrão de reserva: ${linha.trim().slice(0, 160)}`)
  }
}
if (!achouLocal) falha('a URL local embutida (127.0.0.1:54431) não apareceu em nenhum .js: o app não está lendo o .env.local')
if (!achouAnon) falha('a chave anon local embutida não apareceu: o app não está usando a chave da cópia')
console.log(`ocorrências de 'testvendase' no código servido: ${ocorrencias} (todas como reserva do ||, depois do valor local)`)
if (falhas.length) { console.log(`\nREPROVADO (${falhas.length} falha[s]). NÃO use o app.`); process.exit(1) }
console.log('\nOK: o bundle servido usa só o banco local; o fallback de produção existe no código mas nunca é escolhido.')
