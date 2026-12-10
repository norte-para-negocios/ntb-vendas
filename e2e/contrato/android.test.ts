// Seams do contrato do Android: o que o servidor do bundle devolve para cada endereço, a troca do endereço de produção e a trava da impressora de rede.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { arquivoDoEndereco, trocarHostProducao, tcpPermitido, opcoesDoContextoAndroid, HOST_PRODUCAO } from './android.ts'

test('arquivoDoEndereco: pasta vira index.html, sem barra final também, query some, ../ é recusado', () => {
  assert.equal(arquivoDoEndereco('/'), 'index.html')
  assert.equal(arquivoDoEndereco('/loja'), 'loja/index.html')
  assert.equal(arquivoDoEndereco('/loja/?x=1'), 'loja/index.html')
  assert.equal(arquivoDoEndereco('/_next/static/chunks/a.js'), '_next/static/chunks/a.js')
  assert.equal(arquivoDoEndereco('/loja/__next.loja.txt'), 'loja/__next.loja.txt')
  assert.equal(arquivoDoEndereco('/../../etc/passwd'), null)
  assert.equal(arquivoDoEndereco('/%2e%2e/segredo'), null)
})

test('trocarHostProducao: só o endereço do servidor de produção vira o local; o resto fica igual', () => {
  const orig = `a:"${HOST_PRODUCAO}",b:"https://updates.norteparanegocios.com.br/x",c:"${HOST_PRODUCAO}/api/y"`
  const r = trocarHostProducao(orig, 'http://127.0.0.1:3108')
  assert.equal(r, 'a:"http://127.0.0.1:3108",b:"https://updates.norteparanegocios.com.br/x",c:"http://127.0.0.1:3108/api/y"')
  assert.ok(!r.includes(HOST_PRODUCAO))
})

test('tcpPermitido: só loopback; IP de impressora real nunca', () => {
  assert.equal(tcpPermitido('127.0.0.1'), true)
  assert.equal(tcpPermitido('192.168.0.50'), false)
  assert.equal(tcpPermitido('192.0.2.11'), false)
  assert.equal(tcpPermitido('localhost'), false)
  assert.equal(tcpPermitido('127.0.0.1.evil.com'), false)
})

test('opcoesDoContextoAndroid: user-agent de Android com WebView, toque ligado, viewport preservado', () => {
  const o = opcoesDoContextoAndroid({ viewport: { width: 1280, height: 800 }, locale: 'pt-BR' })
  assert.match(o.userAgent, /Android .*; wv\).*Chrome\//)
  assert.equal(o.hasTouch, true)
  assert.deepEqual(o.viewport, { width: 1280, height: 800 })
  assert.equal(o.locale, 'pt-BR')
})
