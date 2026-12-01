'use client';

import { useEffect } from 'react';
import { registerPlugin, CapacitorHttp } from '@capacitor/core';
import { criarLanCelular } from '@/lib/offline/lanCelular';
import { iniciarMotorDoAparelho, pararMotorDoAparelho } from '@/lib/impressaoDireta/aparelho';
import { procurarAtualizacaoAgora } from './NtbUpdateBanner';

// Assinatura do plugin nativo Kotlin (Task 4,
// mobile/android/.../printer/NtbPrinterPlugin.kt). `getStatus` diz qual
// driver o app escolheu pro aparelho atual ("sunmi"/"bluetooth"/
// "unsupported") — "unsupported" é o valor CORRETO em qualquer aparelho
// que não seja Sunmi nem tenha impressora Bluetooth pareada (ex.: o
// próprio emulador, que reporta fabricante "Google").
interface NtbPrinterPlugin {
  getStatus(): Promise<{ driver: string; manufacturer: string; available: boolean }>;
  printText(opts: { text: string }): Promise<{ success: boolean; message?: string }>;
  printDialog(opts: { title: string; html: string }): Promise<{ success: boolean }>;
  sendTcp(opts: { ip: string; port: number; base64: string; timeoutMs: number }): Promise<{ ok: boolean; enviou: boolean; conectou?: boolean; erro?: string }>;
}

const NtbPrinter = registerPlugin<NtbPrinterPlugin>('NtbPrinter');

// Mesmo truque do preload.js do app desktop (Electron): `lib/api.ts` já lê
// `window.electronApp?.isElectron`/`apiBaseUrl` pra resolver rota de API e
// mostrar a versão na sidebar — reaproveitar esse MESMO shape aqui evita
// qualquer mudança em lib/api.ts. `isElectron: true` é proposital (não
// criamos uma flag nova tipo `isAndroid`): o app web só faz UMA pergunta
// hoje — "estou rodando embutido numa casca nativa, ou no navegador
// solto?" — e a resposta é a mesma nos dois casos (usar apiBaseUrl
// absoluto em vez de caminho relativo).
//
// Roda num useEffect (não script inline no <head>) porque a página
// hidrata rápido o bastante aqui — diferente do preload do Electron, que
// PRECISA rodar antes de qualquer script da página (é código de outro
// processo, isolado). Aqui é tudo o mesmo processo JS.
export function NtbBridgeInit() {
  useEffect(() => {
    (window as any).electronApp = {
      isElectron: true,
      // 01/12/2026: o resto do app continua vendo "casca nativa" (isElectron), mas o banco e a impressão precisam saber
      // que é o Android, não o computador: cabeçalho x-ntb-dispositivo (lib/supabaseClient.ts) e o motor do aparelho.
      plataforma: 'android',
      // Impressão direta na impressora de rede pelo tablet/celular (lib/impressaoDireta/aparelho.ts): ligada no mesmo
      // ponto do motor do Windows (iniciarMotorImpressaoDesktop, no login). Só imprime com as chaves da loja e do aparelho.
      startPrintEngine: async (o: { storeId: string; supabaseUrl: string; supabaseAnonKey: string }) => iniciarMotorDoAparelho(o),
      stopPrintEngine: async () => { pararMotorDoAparelho(); return { ok: true }; },
      apiBaseUrl: 'https://testvendase.norteparanegocios.com.br',
      // Versão do app (não do bundle web) — lida do <meta> injetado no
      // build (ver Task 9, Step 3). Sem o <meta>, cai num valor visível
      // de "não configurado" em vez de undefined silencioso.
      version: document.querySelector('meta[name="ntb-app-version"]')?.getAttribute('content') || '0.0.0-dev',
      // Rodapé do menu mostra a versão e "procurar atualização" quando existe checkForUpdate (antes só no Windows).
      checkForUpdate: procurarAtualizacaoAgora,
      // Rede local com os computadores da loja (13/10/2026): sem servidor, o celular troca a fila e o caixa com eles pelo
      // Wi-Fi e manda o pedido para o computador imprimir. HTTP nativo (CapacitorHttp): sem CORS e sem bloqueio de http.
      lan: criarLanCelular((o) => CapacitorHttp.request({
        url: o.url, method: o.method, headers: o.headers, data: o.data,
        connectTimeout: o.connectTimeout, readTimeout: o.readTimeout,
      }).then((r) => ({ status: r.status, data: r.data }))),
    };

    // Ponte de impressão nativa de verdade (Task 4) — substitui o
    // placeholder `{}` que existia aqui antes. `registerPlugin` do
    // Capacitor já resolve pro plugin nativo real dentro do app Android; no
    // navegador solto (sem casca nativa) cai no proxy web padrão do
    // Capacitor, que rejeita a chamada — mesma resiliência que
    // `window.electronApp` já tem.
    (window as any).ntbPrinter = NtbPrinter;
  }, []);

  return null;
}
