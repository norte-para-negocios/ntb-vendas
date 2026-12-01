'use client';
// Tablet e celular imprimindo direto na impressora de rede (01/12/2026, Joy Sushi Bar). Duas chaves:
//  - da loja (todos veem): "Celulares e tablets podem imprimir direto" — stores.config.aparelhos_imprimem_direto;
//  - deste aparelho (só aparece no app do Android): "Este aparelho imprime".
// O computador continua com prioridade: com ele ligado, o aparelho só imprime o que o computador não imprimiu em 15 s.
import React, { useEffect, useState } from 'react';
import { Loader2, Smartphone } from 'lucide-react';
import { Button, Card } from '@/components/ui';
import { toast } from '@/components/Toast';
import { fetchStoreById, updateStoreConfig } from '@/lib/api';
import {
  CHAVE_LOJA, ehAppAndroid, esteAparelhoImprime, definirEsteAparelhoImprime, estadoDoMotorDoAparelho,
  guardarChaveDaLoja, lojaPermiteAparelhos,
} from '@/lib/impressaoDireta/aparelho';
import type { EstadoMotor } from '@/lib/impressaoDireta/motorAparelho';
import type { Store } from '@/types';

const hora = (ms: number) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

export const AparelhosImprimemCard: React.FC<{ store: Store }> = ({ store }) => {
  const [loja, setLoja] = useState(false);
  const [trocando, setTrocando] = useState(false);
  const [android, setAndroid] = useState(false);
  const [aparelho, setAparelho] = useState(false);
  const [estado, setEstado] = useState<EstadoMotor | null>(null);

  useEffect(() => {
    setAndroid(ehAppAndroid());
    setAparelho(esteAparelhoImprime(store.id));
    fetchStoreById(store.id).then((s) => { setLoja(lojaPermiteAparelhos(s?.config)); if (s) guardarChaveDaLoja(store.id, s.config); }).catch(() => {});
  }, [store.id]);
  useEffect(() => {
    if (!android) return;
    const t = setInterval(() => setEstado(estadoDoMotorDoAparelho() ? { ...estadoDoMotorDoAparelho()! } : null), 3000);
    return () => clearInterval(t);
  }, [android]);

  const alternarLoja = async () => {
    setTrocando(true);
    try {
      const atual = await fetchStoreById(store.id);
      const config = { ...(atual?.config || store.config || {}) } as Record<string, unknown>;
      if (loja) delete config[CHAVE_LOJA]; else config[CHAVE_LOJA] = true;
      await updateStoreConfig(store.id, config);
      guardarChaveDaLoja(store.id, config);
      setLoja(!loja);
      toast.success(!loja ? 'Celulares e tablets marcados agora podem imprimir direto.' : 'Celulares e tablets não imprimem mais direto.');
    } catch {
      toast.error('Não foi possível mudar agora. Tente de novo.');
    } finally {
      setTrocando(false);
    }
  };
  const alternarAparelho = () => {
    definirEsteAparelhoImprime(store.id, !aparelho);
    setAparelho(!aparelho);
    toast.success(!aparelho ? 'Este aparelho vai imprimir direto nas impressoras de rede.' : 'Este aparelho não imprime mais direto.');
  };

  return (
    <Card className="p-4 space-y-3">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-semibold text-[var(--text)] flex items-center gap-2">
            <Smartphone size={16} className="shrink-0" />
            {loja ? 'Celulares e tablets podem imprimir direto' : 'Celulares e tablets não imprimem direto'}
          </p>
          <p className="text-[13px] text-[var(--text-muted)] mt-0.5">
            {loja
              ? 'O app do Android imprime nas impressoras de rede (IP) sem depender do computador, nos aparelhos marcados com "Este aparelho imprime". O computador continua com prioridade: ligado, ele imprime e o aparelho só entra se o papel não sair em 15 segundos. O mesmo papel nunca sai duas vezes.'
              : 'Só o computador da loja imprime nas impressoras de rede. Ligue para o tablet ou o celular imprimirem quando o computador estiver desligado.'}
          </p>
        </div>
        <Button size="sm" variant={loja ? 'secondary' : 'primary'} onClick={alternarLoja} disabled={trocando}>
          {trocando ? <Loader2 size={14} className="animate-spin" /> : null}
          {loja ? 'Desligar' : 'Ligar'}
        </Button>
      </div>
      {android && (
        <div className="border-t border-[var(--border)] pt-3 space-y-2">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-semibold text-[var(--text)]">{aparelho ? 'Este aparelho imprime' : 'Este aparelho não imprime'}</p>
              <p className="text-[13px] text-[var(--text-muted)] mt-0.5">
                O aparelho precisa estar no mesmo Wi-Fi das impressoras.{!loja && aparelho ? ' Falta ligar a chave da loja acima.' : ''}
              </p>
            </div>
            <Button size="sm" variant={aparelho ? 'secondary' : 'primary'} onClick={alternarAparelho}>
              {aparelho ? 'Parar de imprimir aqui' : 'Imprimir por este aparelho'}
            </Button>
          </div>
          {aparelho && loja && estado && (
            <ul className="text-[13px] text-[var(--text-muted)] space-y-0.5">
              <li>Impressoras de rede: {estado.impressorasDeRede}. Computador {estado.pcComSinal ? 'ligado (ele imprime primeiro)' : 'sem sinal (este aparelho imprime na hora)'}.</li>
              {estado.ultimoImpresso && <li>Último papel: {estado.ultimoImpresso.titulo || 'sem título'} em {estado.ultimoImpresso.impressora}, às {hora(estado.ultimoImpresso.em)}.</li>}
              {estado.ultimoErro && (!estado.ultimoImpresso || estado.ultimoErro.em > estado.ultimoImpresso.em) && (
                <li className="text-[var(--err)]">Não alcançou {estado.ultimoErro.impressora} às {hora(estado.ultimoErro.em)} ({estado.ultimoErro.erro}). Confira se o aparelho está no Wi-Fi das impressoras.</li>
              )}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
};
