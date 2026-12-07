// Impressão direta pelo APARELHO (app do Android), 01/12/2026. Duas chaves, as duas precisam estar ligadas:
//  - da LOJA: `stores.config.aparelhos_imprimem_direto` (Configurações > Impressão, desligada por padrão);
//  - do APARELHO: "Este aparelho imprime" (guardado no próprio aparelho, `ntb-aparelho-imprime:<loja>`).
// O motor (motorAparelho.ts) é ligado pelo mesmo ponto que liga o motor do Windows (`electronApp.startPrintEngine`,
// chamado no login por iniciarMotorImpressaoDesktop): no Android, NtbBridgeInit.tsx aponta esse ponto para cá.
import { criarMotorAparelho, type EstadoMotor } from './motorAparelho';
import { paraBase64 } from './escpos';
import { iniciarInformeDeVersao } from '../informeVersaoAparelho';

export const CHAVE_LOJA = 'aparelhos_imprimem_direto';
const chaveAparelho = (storeId: string) => `ntb-aparelho-imprime:${storeId}`;
const chaveLojaCache = (storeId: string) => `ntb-aparelhos-imprimem-loja:${storeId}`;

type Plugin = { sendTcp?: (o: { ip: string; port: number; base64: string; timeoutMs: number }) => Promise<{ ok: boolean; enviou: boolean; conectou?: boolean; erro?: string }> };

export function ehAppAndroid(): boolean {
  return typeof window !== 'undefined' && (window as { electronApp?: { plataforma?: string } }).electronApp?.plataforma === 'android';
}

const ler = (k: string) => { try { return typeof window === 'undefined' ? null : window.localStorage.getItem(k); } catch { return null; } };
const gravar = (k: string, v: string | null) => { try { if (v === null) window.localStorage.removeItem(k); else window.localStorage.setItem(k, v); } catch { /* sem armazenamento */ } };

export const lojaPermiteAparelhos = (config: unknown): boolean => Boolean((config as Record<string, unknown> | null)?.[CHAVE_LOJA]);
export const esteAparelhoImprime = (storeId: string): boolean => ler(chaveAparelho(storeId)) === '1';
export const definirEsteAparelhoImprime = (storeId: string, sim: boolean) => gravar(chaveAparelho(storeId), sim ? '1' : null);
/** Última leitura da chave da loja guardada no aparelho (vale sem internet). */
export const lojaPermiteAparelhosCache = (storeId: string): boolean => ler(chaveLojaCache(storeId)) === '1';
export const guardarChaveDaLoja = (storeId: string, config: unknown) => gravar(chaveLojaCache(storeId), lojaPermiteAparelhos(config) ? '1' : null);

/** Este aparelho imprime direto agora? (Android + loja permite + aparelho ligado). */
export const aparelhoImprimeDireto = (storeId: string): boolean => ehAppAndroid() && lojaPermiteAparelhosCache(storeId) && esteAparelhoImprime(storeId);

/** Manda bytes para a impressora pelo plugin nativo (uma conexão). */
export async function enviarTcpNativo(o: { ip: string; port: number; bytes: Uint8Array; timeoutMs: number }) {
  const p = (typeof window !== 'undefined' ? (window as { ntbPrinter?: Plugin }).ntbPrinter : undefined);
  if (!p?.sendTcp) return { ok: false, enviou: false, conectou: false, erro: 'App sem impressão de rede (atualize o app).' };
  return p.sendTcp({ ip: o.ip, port: o.port, base64: paraBase64(o.bytes), timeoutMs: o.timeoutMs });
}

// ------------------------------------------------------------------------------------------- motor ligado no aparelho
let ativo: { storeId: string; timers: ReturnType<typeof setInterval>[]; estado: EstadoMotor; pararInforme: () => void } | null = null;

const versaoDoApp = (): string | undefined => (typeof window === 'undefined' ? undefined : (window as { electronApp?: { version?: string } }).electronApp?.version);
const armazenamento = () => { try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; } };

export function estadoDoMotorDoAparelho(): EstadoMotor | null { return ativo?.estado ?? null; }

export function pararMotorDoAparelho() {
  if (!ativo) return;
  ativo.timers.forEach(clearInterval);
  ativo.pararInforme();
  ativo = null;
}

export function iniciarMotorDoAparelho(p: { storeId: string; supabaseUrl: string; supabaseAnonKey: string }): { ok: boolean } {
  if (ativo?.storeId === p.storeId) return { ok: true };
  pararMotorDoAparelho();
  const { storeId } = p;
  const rest = async (caminho: string, init: { method?: string; body?: unknown; prefer?: string } = {}) => {
    const r = await fetch(`${p.supabaseUrl}/rest/v1/${caminho}`, {
      method: init.method || 'GET',
      signal: AbortSignal.timeout(10_000),
      headers: {
        apikey: p.supabaseAnonKey, Authorization: `Bearer ${p.supabaseAnonKey}`, 'Content-Type': 'application/json',
        'x-ntb-dispositivo': 'android', ...(init.prefer ? { Prefer: init.prefer } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} em ${caminho.split('?')[0]}`);
    const t = await r.text();
    return t ? JSON.parse(t) : null;
  };
  // Ticket 09: avisa a versão deste app em app_instances (como o Windows). Independe de "este aparelho imprime" e de a
  // loja liberar impressão pelo aparelho; é melhor esforço, nunca espera resposta e nunca atrapalha a operação.
  const pararInforme = iniciarInformeDeVersao({ storeId, versao: versaoDoApp(), rest, storage: armazenamento() });
  const motor = criarMotorAparelho(storeId, {
    rest,
    enviarTcp: enviarTcpNativo,
    ligado: () => lojaPermiteAparelhosCache(storeId) && esteAparelhoImprime(storeId),
    log: (m) => { try { console.log(`[impressao-aparelho] ${m}`); } catch { /* */ } },
  });
  const lerChaveDaLoja = async () => {
    try {
      const s = await rest(`stores?select=config&id=eq.${storeId}`) as { config?: unknown }[];
      if (Array.isArray(s) && s[0]) guardarChaveDaLoja(storeId, s[0].config);
    } catch { /* sem internet: fica a última leitura */ }
  };
  const atualizar = async () => { await lerChaveDaLoja(); if (esteAparelhoImprime(storeId)) await motor.atualizar().catch(() => {}); };
  void atualizar();
  ativo = { storeId, estado: motor.estado, pararInforme, timers: [setInterval(() => { void atualizar(); }, 30_000), setInterval(() => { void motor.ciclo(); }, 3000)] };
  return { ok: true };
}
