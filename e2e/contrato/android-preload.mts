// Faz o navegador dos robôs ficar com a "casca" do tablet (só com NTB_ANDROID=1): user-agent de WebView do Android, toque e o plugin nativo de impressão
// simulado. Uso: npx tsx --import ./e2e/contrato/android-preload.mts <robô>   (ou NODE_OPTIONS). Nada é alterado no app: só o navegador em volta dele.
//  - window.ntbPrinter fica TRAVADO no plugin simulado (o NtbBridgeInit tenta pôr o proxy web do Capacitor no lugar; a troca é ignorada);
//  - sendTcp conecta de verdade, mas SÓ em 127.0.0.1 (impressora falsa do teste); qualquer outro IP responde "não conectou" sem abrir conexão;
//  - o que o app mandaria ao papel (texto, diálogo, bytes TCP) vai para window.__ntbNativo (lista) e para o arquivo de NTB_ANDROID_BYTES, se definido.
import net from 'node:net'
import fs from 'node:fs'
import { chromium } from 'playwright'
import { opcoesDoContextoAndroid, tcpPermitido } from './android.ts'

if (process.env.NTB_ANDROID === '1') {
  const lancar = chromium.launch.bind(chromium)
  ;(chromium as any).launch = async (...a: any[]) => {
    const browser = await lancar(...a)
    const nova = browser.newContext.bind(browser)
    ;(browser as any).newContext = async (o: any = {}) => {
      const ctx = await nova(opcoesDoContextoAndroid(o))
      await ctx.exposeBinding('__ntbTcp', (_s, o: { ip: string; port: number; base64: string; timeoutMs: number }) => new Promise((ok) => {
        if (!tcpPermitido(o.ip)) return ok({ ok: false, enviou: false, conectou: false, erro: `recusado pelo teste: ${o.ip} não é 127.0.0.1` })
        const s = net.connect({ host: '127.0.0.1', port: o.port })
        let conectou = false
        const fim = (r: any) => { s.destroy(); ok(r) }
        s.setTimeout(o.timeoutMs, () => fim({ ok: false, enviou: false, conectou, erro: 'tempo esgotado' }))
        s.on('error', (e) => fim({ ok: false, enviou: false, conectou, erro: e.message }))
        s.on('connect', () => { conectou = true; s.end(Buffer.from(o.base64, 'base64'), () => fim({ ok: true, enviou: true, conectou: true })) })
      }))
      await ctx.addInitScript(`(() => {
        window.__ntbTcpEnvios = [];
        const plugin = {
          getStatus: async () => ({ driver: 'unsupported', manufacturer: 'Lenovo', available: false }),
          printText: async ({ text }) => { window.__ntbDoc && window.__ntbDoc(JSON.stringify({ kind: 'nativo', texto: String(text || '').slice(0, 20000) })); return { success: true }; },
          printDialog: async ({ title, html }) => { window.__ntbDoc && window.__ntbDoc(JSON.stringify({ kind: 'dialogo', titulo: String(title || ''), texto: String(html || '').slice(0, 20000) })); return { success: true }; },
          sendTcp: async (o) => { const r = await window.__ntbTcp(o); window.__ntbTcpEnvios.push({ ip: o.ip, port: o.port, bytes: o.base64.length, ok: r.ok }); return r; },
        };
        Object.defineProperty(window, 'ntbPrinter', { configurable: false, get: () => plugin, set: () => {} });
      })();`)
      return ctx
    }
    return browser
  }
}
