'use client';

// Painel de versões por loja (ticket 08 do portão de compatibilidade). SÓ LEITURA: não grava nada.
// Mostrado dentro do Master Admin (/painel), que só abre para login da Norte/dev.
import React, { useCallback, useEffect, useState } from 'react';
import { fetchAllStores, fetchAppInstances } from '@/lib/api';
import { montarPainelVersoes, rotuloQuemSegura, type PainelVersoes, type Situacao } from '@/lib/versoesPorLoja';
import { Badge, Card } from '@/components/ui';
import { formatDistanceToNowStrict, parseISO } from 'date-fns';
import { ptBR } from 'date-fns/locale';

const ROTULO: Record<Situacao | 'a_confirmar' | 'informado', string> = { atual: 'Em dia', atrasado: 'Atrasado', desconhecida: 'Versão ilegível', a_confirmar: 'A confirmar', informado: '' };
const COR: Record<Situacao | 'a_confirmar' | 'informado', string> = { atual: 'text-emerald-600', atrasado: 'text-red-600 font-semibold', desconhecida: 'text-amber-600', a_confirmar: 'text-amber-600', informado: '' };

const visto = (iso: string) => { try { return `há ${formatDistanceToNowStrict(parseISO(iso), { locale: ptBR })}`; } catch { return 'data ilegível'; } };

export function VersoesPorLojaView() {
  const [painel, setPainel] = useState<PainelVersoes | null>(null);
  const [erro, setErro] = useState(false);
  const [carregando, setCarregando] = useState(true);

  const carregar = useCallback(async () => {
    setCarregando(true); setErro(false);
    const [lojas, instancias] = await Promise.all([fetchAllStores(), fetchAppInstances()]);
    if (instancias === null || lojas.length === 0) { setErro(true); setPainel(null); }
    else setPainel(montarPainelVersoes({ lojas, instancias, agora: new Date() }));
    setCarregando(false);
  }, []);
  useEffect(() => { void carregar(); }, [carregar]);

  if (carregando) return <p className="text-[var(--text-muted)]">Carregando versões...</p>;
  if (erro || !painel) return (
    <Card className="p-6">
      <p className="font-semibold text-[var(--text)]">Não consegui ler as versões agora.</p>
      <p className="text-[var(--text-muted)] mt-1">Não dá para concluir que as lojas estão em dia. Tente de novo.</p>
      <button onClick={() => void carregar()} className="mt-3 min-h-11 px-4 rounded-[10px] bg-[var(--surface-2)] font-semibold">Tentar de novo</button>
    </Card>
  );

  return (
    <div className="space-y-5">
      <Card className="p-4 flex flex-wrap gap-x-8 gap-y-2 items-center">
        <div><span className="text-[var(--text-muted)]">Windows mais novo: </span><strong>{painel.windowsMaisNova}</strong></div>
        <div><span className="text-[var(--text-muted)]">Android mais novo: </span><strong>{painel.androidMaisNova}</strong></div>
        <div className={painel.totalAtrasados ? 'text-red-600 font-semibold' : 'text-emerald-600 font-semibold'}>
          {painel.totalAtrasados
            ? `${painel.totalAtrasados} aparelho${painel.totalAtrasados > 1 ? 's' : ''} atrasado${painel.totalAtrasados > 1 ? 's' : ''} em ${painel.lojasComAtraso} loja${painel.lojasComAtraso > 1 ? 's' : ''}`
            : 'Nenhum atrasado entre os que informaram versão'}
        </div>
        <button onClick={() => void carregar()} className="ml-auto min-h-11 px-4 rounded-[10px] bg-[var(--surface-2)] font-semibold">Atualizar</button>
      </Card>
      {painel.seguram.length > 0 && (
        <Card className="p-4 border border-red-300">
          <p className="font-semibold text-red-600">Seguram a publicação (trava nova só depois que estes atualizarem):</p>
          <ul className="mt-1 list-disc pl-5 space-y-0.5">
            {painel.seguram.map((s) => (
              <li key={`${s.loja}-${s.maquina}`} className="text-[var(--text)]">{rotuloQuemSegura(s)}</li>
            ))}
          </ul>
        </Card>
      )}
      <p className="text-[13px] text-[var(--text-muted)]">
        Windows vem do que cada computador informa (&quot;visto&quot; é o último sinal do computador, não a data da atualização). Android: o aparelho com app novo informa sozinho, mas o 1.0.54 não informa: por isso, mesmo com aparelhos na lista, o aviso &quot;a confirmar&quot; fica (só os listados foram conferidos). Sem nenhum informe, vale a lista manual e, sem confirmação, aparece &quot;a confirmar&quot;.
      </p>
      {painel.lojas.map((l) => (
        <Card key={l.id} className={`p-4 ${l.ativa ? '' : 'opacity-60'}`}>
          <div className="flex items-center justify-between gap-3 mb-2">
            <h3 className="text-[17px] font-semibold text-[var(--text)]">{l.nome}{l.ativa ? '' : ' (inativa)'}</h3>
            {l.atrasados > 0 && <Badge variant="critical">{l.atrasados} atrasado{l.atrasados > 1 ? 's' : ''}</Badge>}
          </div>
          <ul className="divide-y divide-[var(--border)]">
            {l.dispositivos.map((d) => (
              <li key={d.maquina} className="py-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="font-medium min-w-40">{d.maquina} <span className="text-[var(--text-muted)] font-normal">({d.plataforma})</span></span>
                <span className="tabular-nums">{d.versao || '—'}</span>
                <span className={COR[d.situacao]}>{ROTULO[d.situacao]}</span>
                <span className="text-[13px] text-[var(--text-muted)] ml-auto">visto {visto(d.visto)}</span>
              </li>
            ))}
            {l.dispositivos.length === 0 && <li className="py-2 text-[var(--text-muted)]">Nenhum computador informou versão.</li>}
            {l.aparelhosAndroid.map((d) => (
              <li key={`a-${d.maquina}`} className="py-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="font-medium min-w-40">{d.maquina} <span className="text-[var(--text-muted)] font-normal">(Android)</span></span>
                <span className="tabular-nums">{d.versao || '—'}</span>
                <span className={COR[d.situacao]}>{ROTULO[d.situacao]}</span>
                <span className="text-[13px] text-[var(--text-muted)] ml-auto">visto {visto(d.visto)}</span>
              </li>
            ))}
            {l.android.situacao === 'informado' && l.android.aviso && (
              <li className="py-2 text-[13px] text-amber-600" data-testid="android-aviso-parcial">
                {l.android.aviso.charAt(0).toUpperCase() + l.android.aviso.slice(1)}.
              </li>
            )}
            {l.android.situacao !== 'informado' && (
              <li className="py-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="font-medium min-w-40">Tablets/celulares <span className="text-[var(--text-muted)] font-normal">(Android, manual)</span></span>
                <span className="tabular-nums">{l.android.versao ?? '—'}</span>
                <span className={COR[l.android.situacao]}>{ROTULO[l.android.situacao]}</span>
                {l.android.confirmadoEm && <span className="text-[13px] text-[var(--text-muted)] ml-auto">confirmado em {l.android.confirmadoEm}</span>}
              </li>
            )}
          </ul>
        </Card>
      ))}
    </div>
  );
}
