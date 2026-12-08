// lib/versoesPorLoja.ts — painel de versões por loja como dado puro (sem React, sem I/O, só leitura).
import { ANDROID_MAIS_NOVA, ANDROID_MANUAL, WINDOWS_PISO_CONHECIDO, type AndroidManual } from './versoes-android-manual';

export interface LojaVersao { id: string; name: string; slug?: string; is_active?: boolean }
export interface InstanciaApp { store_id: string; machine: string; platform: string; app_version: string; last_seen_at: string }

export type Situacao = 'atual' | 'atrasado' | 'desconhecida';
export interface DispositivoVersao { maquina: string; plataforma: string; versao: string; visto: string; vistoHaMin: number | null; situacao: Situacao }
// 'informado' = a loja tem aparelho Android que avisou a versão sozinho (ver aparelhosAndroid); senão vale a lista manual.
// `aviso` (só quando situacao = 'informado'): o app Android 1.0.54 NÃO informa a versão, então uma loja em que só alguns tablets informaram
// continua "a confirmar" quanto aos demais. A tela mostra o aviso ao lado da lista de aparelhos.
export interface AndroidLoja { versao: string | null; confirmadoEm: string | null; situacao: Situacao | 'a_confirmar' | 'informado'; aviso: string | null }
export const AVISO_ANDROID_PARCIAL = 'a confirmar: só os aparelhos listados foram conferidos; o 1.0.54 não informa';
export interface LojaPainel { id: string; nome: string; ativa: boolean; dispositivos: DispositivoVersao[]; aparelhosAndroid: DispositivoVersao[]; android: AndroidLoja; atrasados: number }
export interface PainelVersoes { windowsMaisNova: string; androidMaisNova: string; lojas: LojaPainel[]; totalAtrasados: number; lojasComAtraso: number }

const partes = (v: string): number[] | null => {
  const m = /^v?(\d+(?:\.\d+)*)$/.exec((v || '').trim());
  return m ? m[1].split('.').map(Number) : null;
};

// Compara por número (1.2.121 > 1.2.99). Versão ilegível conta como menor (nunca como "mais nova").
export function compararVersoes(a: string, b: string): number {
  const pa = partes(a), pb = partes(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0, y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

const situacaoDe = (versao: string, maisNova: string): Situacao =>
  !partes(versao) ? 'desconhecida' : compararVersoes(versao, maisNova) < 0 ? 'atrasado' : 'atual';

export function montarPainelVersoes(args: {
  lojas: LojaVersao[];
  instancias: InstanciaApp[];
  agora: Date;
  androidManual?: Record<string, AndroidManual>;
  androidMaisNova?: string;
}): PainelVersoes {
  const { lojas, instancias, agora } = args;
  const manual = args.androidManual ?? ANDROID_MANUAL;
  const ids = new Set(lojas.map((l) => l.id));
  const validas = instancias.filter((i) => ids.has(i.store_id));
  const ehAndroid = (i: InstanciaApp) => (i.platform || '').toLowerCase() === 'android';
  const doWindows = validas.filter((i) => !ehAndroid(i));
  const doAndroid = validas.filter(ehAndroid);

  const maisNovaEntre = (piso: string, lista: InstanciaApp[]) => {
    let m = piso;
    for (const i of lista) if (partes(i.app_version) && compararVersoes(i.app_version, m) > 0) m = i.app_version.replace(/^v/, '');
    return m;
  };
  const windowsMaisNova = maisNovaEntre(WINDOWS_PISO_CONHECIDO, doWindows);
  const androidMaisNova = maisNovaEntre(args.androidMaisNova ?? ANDROID_MAIS_NOVA, doAndroid);

  const ordemSit: Record<Situacao, number> = { atrasado: 0, desconhecida: 1, atual: 2 };
  const painel: LojaPainel[] = lojas.map((l) => {
    const montar = (lista: InstanciaApp[], maisNova: string): DispositivoVersao[] => lista.filter((i) => i.store_id === l.id).map((i) => {
      const t = Date.parse(i.last_seen_at);
      return {
        maquina: i.machine, plataforma: i.platform, versao: i.app_version, visto: i.last_seen_at,
        vistoHaMin: Number.isFinite(t) ? Math.max(0, Math.floor((agora.getTime() - t) / 60000)) : null,
        situacao: situacaoDe(i.app_version, maisNova),
      };
    }).sort((a, b) => ordemSit[a.situacao] - ordemSit[b.situacao] || a.maquina.localeCompare(b.maquina));
    const dispositivos = montar(doWindows, windowsMaisNova);
    const aparelhosAndroid = montar(doAndroid, androidMaisNova);
    // Android que avisou a versão sozinho vale mais que a lista manual; a manual só entra quando nenhum aparelho da loja avisou.
    const m = l.slug ? manual[l.slug] : undefined;
    const android: AndroidLoja = aparelhosAndroid.length
      ? { versao: null, confirmadoEm: null, situacao: 'informado', aviso: AVISO_ANDROID_PARCIAL }
      : m
        ? { versao: m.versao, confirmadoEm: m.confirmadoEm, situacao: situacaoDe(m.versao, androidMaisNova), aviso: null }
        : { versao: null, confirmadoEm: null, situacao: 'a_confirmar', aviso: null };
    const atrasados = dispositivos.filter((d) => d.situacao === 'atrasado').length
      + aparelhosAndroid.filter((d) => d.situacao === 'atrasado').length + (android.situacao === 'atrasado' ? 1 : 0);
    return { id: l.id, nome: l.name, ativa: l.is_active !== false, dispositivos, aparelhosAndroid, android, atrasados };
  }).sort((a, b) => Number(b.ativa) - Number(a.ativa) || b.atrasados - a.atrasados || a.nome.localeCompare(b.nome));

  return {
    windowsMaisNova, androidMaisNova, lojas: painel,
    totalAtrasados: painel.reduce((s, l) => s + l.atrasados, 0),
    lojasComAtraso: painel.filter((l) => l.atrasados > 0).length,
  };
}
