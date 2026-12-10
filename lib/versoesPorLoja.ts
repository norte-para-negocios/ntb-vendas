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
// Quem segura a publicação: aparelho de loja ATIVA com versão atrás da mais nova (ou Android da lista manual atrasado).
export interface QuemSegura { loja: string; maquina: string; plataforma: string; versao: string; visto: string; origem: 'informado' | 'lista_manual'; maisNova: string }
export interface PainelVersoes { windowsMaisNova: string; androidMaisNova: string; lojas: LojaPainel[]; totalAtrasados: number; lojasComAtraso: number; seguram: QuemSegura[] }

// dd/MM no horário de São Paulo (UTC-3, sem horário de verão desde 2019)
const diaMes = (iso: string): string => {
  const so = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso); // data sem hora (lista manual): vale como está
  if (so) return `${so[3]}/${so[2]}`;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 'data ilegível';
  const d = new Date(t - 3 * 3600 * 1000);
  return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
export function rotuloQuemSegura(s: QuemSegura): string {
  if (s.origem === 'lista_manual') return `${s.loja} (tablets/celulares, lista manual): ${s.versao} confirmado em ${diaMes(s.visto)}, atrás da ${s.maisNova}`;
  return `${s.loja} (${s.maquina}): ${s.versao || 'sem versão'} visto em ${diaMes(s.visto)}, atrás da ${s.maisNova}`;
}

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

  const seguram: QuemSegura[] = [];
  for (const l of painel) {
    if (!l.ativa) continue;
    for (const d of l.dispositivos) if (d.situacao === 'atrasado') seguram.push({ loja: l.nome, maquina: d.maquina, plataforma: d.plataforma, versao: d.versao, visto: d.visto, origem: 'informado', maisNova: windowsMaisNova });
    for (const d of l.aparelhosAndroid) if (d.situacao === 'atrasado') seguram.push({ loja: l.nome, maquina: d.maquina, plataforma: d.plataforma, versao: d.versao, visto: d.visto, origem: 'informado', maisNova: androidMaisNova });
    if (l.android.situacao === 'atrasado' && l.android.versao) seguram.push({ loja: l.nome, maquina: 'tablets/celulares', plataforma: 'android', versao: l.android.versao, visto: l.android.confirmadoEm ?? '', origem: 'lista_manual', maisNova: androidMaisNova });
  }
  seguram.sort((a, b) => a.loja.localeCompare(b.loja) || a.maquina.localeCompare(b.maquina));

  return {
    windowsMaisNova, androidMaisNova, lojas: painel, seguram,
    totalAtrasados: painel.reduce((s, l) => s + l.atrasados, 0),
    lojasComAtraso: painel.filter((l) => l.atrasados > 0).length,
  };
}
