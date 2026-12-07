// Serve o bundle do app do Android (mobile/webapp/out, construído do código EXATO da versão) em 127.0.0.1:3108, que é onde os robôs esperam o Vendas.
// - Única alteração no bundle: o endereço do servidor de produção (apiBaseUrl) vira o local (ver android.ts). O resto sai byte a byte.
// - /api/* vai para o Vendas da mesma versão rodando em 127.0.0.1:3109 (next dev); sem ele, /api responde 502 e o robô avisa.
// Receita completa (contrato do Android de uma versão; exemplo 1.0.54 = commit 104871d):
//  1. worktree no commit exato da versão, com .env.local da cópia local também em mobile/webapp/.env.local e node_modules COPIADO (Turbopack recusa symlink);
//     `cd mobile && npm ci --ignore-scripts` (traz @capacitor) e, na raiz, `npx next build mobile/webapp`;
//  2. nessa worktree, `npx next dev -p 3109 -H 127.0.0.1` (o /api da versão) e, aqui, este servidor na 3108;
//  3. pilha própria (e2e/contrato/pilha.sh criar) e as variáveis NTB_PILHA/NTB_PORTA_PG/NTB_PORTA_API que ela imprime;
//  4. com NTB_ANDROID=1 e NODE_OPTIONS=--import=./e2e/contrato/android-preload.mts: gravar.sh <rotulo> contrato/android.mts e gravar.sh <rotulo> conta.mts ROBO_TAMANHO=pc|celular;
//  5. montar.mts --plataforma=android ... e repetir.mts contratos/android-<versão>.json --passadas=2 (sem NTB_ANDROID).
// Uso: npx tsx e2e/contrato/android-servidor.mts <pasta out> [--api=http://127.0.0.1:3109]
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { arquivoDoEndereco, trocarHostProducao, HOST_PRODUCAO } from './android.ts'

const pasta = path.resolve(process.argv[2] ?? (console.error('uso: android-servidor.mts <pasta out>'), process.exit(2)))
const API = new URL(process.argv.find((a) => a.startsWith('--api='))?.slice(6) ?? 'http://127.0.0.1:3109')
if (API.hostname !== '127.0.0.1') { console.error('RECUSADO: o /api só pode ir para 127.0.0.1'); process.exit(2) }
const ORIGEM = 'http://127.0.0.1:3108'
const TIPOS: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.map': 'application/json' }
const dePagina = new Set(['.html', '.js', '.txt', '.json'])

const servidor = http.createServer((req, res) => {
  const url = req.url ?? '/'
  if (url.startsWith('/api/')) {
    const p = http.request({ host: API.hostname, port: API.port, path: url, method: req.method, headers: { ...req.headers, host: API.host } }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res) })
    p.on('error', () => { res.writeHead(502); res.end('Vendas local (3109) fora do ar') })
    req.pipe(p); return
  }
  const rel = arquivoDoEndereco(url)
  const arq = rel && path.join(pasta, rel)
  if (!arq || !arq.startsWith(pasta + path.sep) || !fs.existsSync(arq) || !fs.statSync(arq).isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('não encontrado'); return }
  const ext = path.extname(arq)
  res.setHeader('content-type', TIPOS[ext] ?? 'application/octet-stream')
  if (dePagina.has(ext)) { res.end(trocarHostProducao(fs.readFileSync(arq, 'utf8'), ORIGEM)); return }
  fs.createReadStream(arq).pipe(res)
})
servidor.listen(3108, '127.0.0.1', () => console.log(`bundle do Android em ${ORIGEM} (${pasta}); /api -> ${API.origin}; troca só de ${HOST_PRODUCAO}`))
